/**
 * Test harness: a real Postgres (PGlite, in-process WASM build of
 * Postgres) with every numbered migration applied, plus a small
 * supabase-js-compatible query builder on top of it.
 *
 * Purpose: run the app's real worker / webhook code against the real
 * schema, triggers and SQL functions without any external service.
 * Nothing here talks to Supabase, Meta or Redis.
 *
 * The adapter implements only the subset of the PostgREST builder the
 * code under test uses (select/insert/update/upsert/delete, eq/neq/in/
 * ilike/is/order/limit, single/maybeSingle, count+head, rpc, and the two
 * embed forms `alias:table(*)` and `table!inner(cols)`). It connects as
 * the database owner, i.e. like the service role: RLS is not enforced.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp'

const MIGRATIONS_DIR = path.resolve(__dirname, '../../supabase/migrations')

/** Stand-ins for the objects Supabase provides before any migration runs. */
const SUPABASE_SHIM = `
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT,
  raw_user_meta_data JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS
  $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS TEXT LANGUAGE sql STABLE AS
  $$ SELECT NULLIF(current_setting('request.jwt.claim.role', true), '')::text $$;
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets (
  id TEXT PRIMARY KEY, name TEXT, public BOOLEAN,
  file_size_limit BIGINT, allowed_mime_types TEXT[]
);
CREATE TABLE IF NOT EXISTS storage.objects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id TEXT, name TEXT, owner UUID
);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION storage.foldername(name TEXT) RETURNS TEXT[] LANGUAGE sql AS
  $$ SELECT string_to_array(name, '/') $$;
CREATE PUBLICATION supabase_realtime;
`

/** Numbered migrations 001…NNN in order (excludes the legacy 000 script). */
export function numberedMigrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f) && !f.startsWith('000_'))
    .sort()
}

export function readMigration(file: string): string {
  return readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8')
}

export async function createMigratedDb(): Promise<PGlite> {
  const db = new PGlite({ extensions: { uuid_ossp } })
  await db.exec(SUPABASE_SHIM)
  for (const file of numberedMigrationFiles()) {
    try {
      await db.exec(readMigration(file))
    } catch (err) {
      throw new Error(`migration ${file} failed: ${(err as Error).message}`)
    }
  }
  return db
}

/**
 * Run `fn` as a signed-in Supabase user: role `authenticated` with
 * auth.uid() = userId, so RLS policies and auth.role()-based triggers
 * apply exactly as they would through PostgREST.
 */
export async function asAuthenticatedUser<T>(
  db: PGlite,
  userId: string,
  fn: (tx: { query: PGlite['query'] }) => Promise<T>,
): Promise<T> {
  await db.exec(`
    GRANT USAGE ON SCHEMA public TO authenticated;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;
  `)
  return db.transaction(async (tx) => {
    await tx.query(`SELECT set_config('request.jwt.claim.sub', $1, true),
                           set_config('request.jwt.claim.role', 'authenticated', true)`, [userId])
    await tx.query('SET LOCAL ROLE authenticated')
    return fn({ query: tx.query.bind(tx) as PGlite['query'] })
  })
}

// ── supabase-js compatible adapter ─────────────────────────────────────────

type Filter =
  | { kind: 'op'; col: string; op: string; value: unknown }
  | { kind: 'in'; col: string; values: unknown[] }
  | { kind: 'is'; col: string; value: null | boolean }

interface PgError {
  message: string
  code?: string
}

export type QueryHook = (info: { table: string; op: string }) => Promise<void> | void

function qi(name: string) {
  return '"' + name.replace(/"/g, '""') + '"'
}

function normalizeValue(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString()
  if (typeof v === 'bigint') return Number(v)
  if (Array.isArray(v)) return v.map(normalizeValue)
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v)) out[k] = normalizeValue(val)
    return out
  }
  return v
}

function toParam(v: unknown): unknown {
  if (v === undefined) return null
  if (v !== null && typeof v === 'object' && !(v instanceof Date)) return JSON.stringify(v)
  return v
}

/** Split a select string on top-level commas. */
function splitTopLevel(s: string): string[] {
  const parts: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of s) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      parts.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  if (cur.trim()) parts.push(cur.trim())
  return parts
}

function singular(table: string) {
  return table.endsWith('s') ? table.slice(0, -1) : table
}

class Builder implements PromiseLike<{ data: unknown; error: PgError | null; count?: number | null }> {
  private op: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select'
  private selectStr: string | null = null
  private countMode = false
  private head = false
  private filters: Filter[] = []
  private orders: { col: string; asc: boolean }[] = []
  private limitN: number | null = null
  private mode: 'many' | 'single' | 'maybe' = 'many'
  private payload: Record<string, unknown>[] = []
  private conflict: string | null = null
  private ignoreDup = false
  private returning = false

  constructor(
    private db: PGlite,
    private table: string,
    private hook?: QueryHook,
  ) {}

  select(cols = '*', opts?: { count?: string; head?: boolean }) {
    if (this.op === 'select') this.selectStr = cols
    else this.returning = true
    if (this.op !== 'select') this.selectStr = cols
    if (opts?.count) this.countMode = true
    if (opts?.head) this.head = true
    return this
  }
  insert(rows: Record<string, unknown> | Record<string, unknown>[]) {
    this.op = 'insert'
    this.payload = Array.isArray(rows) ? rows : [rows]
    return this
  }
  upsert(
    rows: Record<string, unknown> | Record<string, unknown>[],
    opts?: { onConflict?: string; ignoreDuplicates?: boolean },
  ) {
    this.op = 'upsert'
    this.payload = Array.isArray(rows) ? rows : [rows]
    this.conflict = opts?.onConflict ?? 'id'
    this.ignoreDup = !!opts?.ignoreDuplicates
    return this
  }
  update(values: Record<string, unknown>) {
    this.op = 'update'
    this.payload = [values]
    return this
  }
  delete() {
    this.op = 'delete'
    return this
  }
  eq(col: string, value: unknown) { this.filters.push({ kind: 'op', col, op: '=', value }); return this }
  neq(col: string, value: unknown) { this.filters.push({ kind: 'op', col, op: '<>', value }); return this }
  gt(col: string, value: unknown) { this.filters.push({ kind: 'op', col, op: '>', value }); return this }
  gte(col: string, value: unknown) { this.filters.push({ kind: 'op', col, op: '>=', value }); return this }
  lt(col: string, value: unknown) { this.filters.push({ kind: 'op', col, op: '<', value }); return this }
  lte(col: string, value: unknown) { this.filters.push({ kind: 'op', col, op: '<=', value }); return this }
  ilike(col: string, value: unknown) { this.filters.push({ kind: 'op', col, op: 'ILIKE', value }); return this }
  is(col: string, value: null | boolean) { this.filters.push({ kind: 'is', col, value }); return this }
  in(col: string, values: unknown[]) { this.filters.push({ kind: 'in', col, values }); return this }
  order(col: string, opts?: { ascending?: boolean }) {
    this.orders.push({ col, asc: opts?.ascending !== false })
    return this
  }
  limit(n: number) { this.limitN = n; return this }
  single() { this.mode = 'single'; return this }
  maybeSingle() { this.mode = 'maybe'; return this }

  then<R1 = { data: unknown; error: PgError | null; count?: number | null }, R2 = never>(
    onfulfilled?: ((v: { data: unknown; error: PgError | null; count?: number | null }) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return this.execute().then(onfulfilled, onrejected)
  }

  private colRef(col: string) {
    if (col.includes('.')) {
      const [t, c] = col.split('.')
      return `${qi(t)}.${qi(c)}`
    }
    return `t.${qi(col)}`
  }

  private where(params: unknown[]): string {
    const parts: string[] = []
    for (const f of this.filters) {
      if (f.kind === 'op') {
        params.push(toParam(f.value))
        parts.push(`${this.colRef(f.col)} ${f.op} $${params.length}`)
      } else if (f.kind === 'is') {
        parts.push(`${this.colRef(f.col)} IS ${f.value === null ? 'NULL' : f.value ? 'TRUE' : 'FALSE'}`)
      } else {
        if (f.values.length === 0) {
          parts.push('FALSE')
          continue
        }
        const ph = f.values.map((v) => {
          params.push(toParam(v))
          return `$${params.length}`
        })
        parts.push(`${this.colRef(f.col)} IN (${ph.join(', ')})`)
      }
    }
    return parts.length ? ` WHERE ${parts.join(' AND ')}` : ''
  }

  /** Build the projection + joins for a select string. */
  private projection(sel: string): { cols: string; joins: string } {
    const cols: string[] = []
    const joins: string[] = []
    for (const part of splitTopLevel(sel || '*')) {
      const inner = /^(\w+)!inner\((.*)\)$/.exec(part)
      const embed = /^(?:(\w+):)?(\w+)\((.*)\)$/.exec(part)
      if (inner) {
        const [, tbl] = inner
        joins.push(` JOIN ${qi(tbl)} ON ${qi(tbl)}.id = t.${qi(singular(tbl) + '_id')}`)
        cols.push(`to_jsonb(${qi(tbl)}) AS ${qi(tbl)}`)
      } else if (embed) {
        const [, alias, tbl] = embed
        const name = alias ?? tbl
        cols.push(
          `(SELECT to_jsonb(e) FROM ${qi(tbl)} e WHERE e.id = t.${qi(singular(name) + '_id')}) AS ${qi(name)}`,
        )
      } else if (part === '*') {
        cols.push('t.*')
      } else {
        cols.push(`t.${qi(part)}`)
      }
    }
    return { cols: cols.join(', '), joins: joins.join('') }
  }

  private async execute(): Promise<{ data: unknown; error: PgError | null; count?: number | null }> {
    try {
      await this.hook?.({ table: this.table, op: this.op })
      const params: unknown[] = []
      const tbl = `${qi(this.table)} t`
      let sql: string

      if (this.op === 'select') {
        if (this.head && this.countMode) {
          const { joins } = this.projection(this.selectStr ?? '*')
          sql = `SELECT count(*)::int AS c FROM ${tbl}${joins}${this.where(params)}`
          const res = await this.db.query<{ c: number }>(sql, params)
          return { data: null, error: null, count: Number(res.rows[0]?.c ?? 0) }
        }
        const { cols, joins } = this.projection(this.selectStr ?? '*')
        sql = `SELECT ${cols} FROM ${tbl}${joins}${this.where(params)}`
        if (this.orders.length) {
          sql += ' ORDER BY ' + this.orders.map((o) => `${this.colRef(o.col)} ${o.asc ? 'ASC' : 'DESC'}`).join(', ')
        }
        if (this.limitN != null) sql += ` LIMIT ${Number(this.limitN)}`
      } else if (this.op === 'insert' || this.op === 'upsert') {
        const keys = [...new Set(this.payload.flatMap((r) => Object.keys(r)))]
        const values = this.payload.map((row) =>
          '(' +
          keys
            .map((k) => {
              if (!(k in row)) return 'DEFAULT'
              params.push(toParam(row[k]))
              return `$${params.length}`
            })
            .join(', ') +
          ')',
        )
        sql = `INSERT INTO ${qi(this.table)} AS t (${keys.map(qi).join(', ')}) VALUES ${values.join(', ')}`
        if (this.op === 'upsert') {
          const target = this.conflict!.split(',').map((c) => qi(c.trim())).join(', ')
          if (this.ignoreDup) sql += ` ON CONFLICT (${target}) DO NOTHING`
          else
            sql += ` ON CONFLICT (${target}) DO UPDATE SET ${keys
              .map((k) => `${qi(k)} = EXCLUDED.${qi(k)}`)
              .join(', ')}`
        }
        sql += ' RETURNING *'
      } else if (this.op === 'update') {
        const set = Object.entries(this.payload[0]).map(([k, v]) => {
          params.push(toParam(v))
          return `${qi(k)} = $${params.length}`
        })
        sql = `UPDATE ${tbl} SET ${set.join(', ')}${this.where(params)} RETURNING t.*`
      } else {
        sql = `DELETE FROM ${tbl}${this.where(params)} RETURNING t.*`
      }

      const res = await this.db.query<Record<string, unknown>>(sql, params)
      let rows = res.rows.map((r) => normalizeValue(r) as Record<string, unknown>)

      // Writes without .select() return no data, like PostgREST.
      if (this.op !== 'select' && !this.returning) {
        return { data: null, error: null }
      }
      if (this.op !== 'select' && this.selectStr && this.selectStr !== '*') {
        const wanted = splitTopLevel(this.selectStr)
        rows = rows.map((r) => Object.fromEntries(wanted.map((k) => [k, r[k]])))
      }

      if (this.mode === 'single') {
        if (rows.length !== 1) {
          return { data: null, error: { message: `expected 1 row, got ${rows.length}`, code: 'PGRST116' } }
        }
        return { data: rows[0], error: null }
      }
      if (this.mode === 'maybe') {
        if (rows.length > 1) {
          return { data: null, error: { message: `expected 0 or 1 rows, got ${rows.length}`, code: 'PGRST116' } }
        }
        return { data: rows[0] ?? null, error: null }
      }
      return { data: rows, error: null }
    } catch (err) {
      const e = err as { message?: string; code?: string }
      return { data: null, error: { message: e.message ?? String(err), code: e.code } }
    }
  }
}

export interface FakeSupabase {
  from(table: string): Builder
  rpc(fn: string, args?: Record<string, unknown>): Promise<{ data: unknown; error: PgError | null }>
  auth: { getUser(): Promise<{ data: { user: { id: string } | null }; error: null }> }
}

export function createFakeSupabase(
  db: PGlite,
  opts: { hook?: QueryHook; userId?: string | null } = {},
): FakeSupabase {
  return {
    from: (table: string) => new Builder(db, table, opts.hook),
    async rpc(fn: string, args: Record<string, unknown> = {}) {
      try {
        const meta = await db.query<{ proretset: boolean }>(
          'SELECT proretset FROM pg_proc WHERE proname = $1 LIMIT 1',
          [fn],
        )
        if (meta.rows.length === 0) {
          return { data: null, error: { message: `function ${fn} not found`, code: 'PGRST202' } }
        }
        const entries = Object.entries(args)
        const params = entries.map(([, v]) => toParam(v))
        const call = `${qi(fn)}(${entries.map(([k], i) => `${qi(k)} => $${i + 1}`).join(', ')})`
        if (meta.rows[0].proretset) {
          const res = await db.query<Record<string, unknown>>(`SELECT * FROM ${call}`, params)
          return { data: res.rows.map((r) => normalizeValue(r)), error: null }
        }
        const res = await db.query<{ r: unknown }>(`SELECT ${call} AS r`, params)
        return { data: normalizeValue(res.rows[0]?.r ?? null), error: null }
      } catch (err) {
        const e = err as { message?: string; code?: string }
        return { data: null, error: { message: e.message ?? String(err), code: e.code } }
      }
    },
    auth: {
      async getUser() {
        return { data: { user: opts.userId ? { id: opts.userId } : null }, error: null }
      },
    },
  }
}

// ── Fixtures ───────────────────────────────────────────────────────────────

export async function one<T = Record<string, unknown>>(
  db: PGlite,
  sql: string,
  params: unknown[] = [],
): Promise<T> {
  const res = await db.query<T>(sql, params)
  return normalizeValue(res.rows[0]) as T
}

export async function all<T = Record<string, unknown>>(
  db: PGlite,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const res = await db.query<T>(sql, params)
  return res.rows.map((r) => normalizeValue(r) as T)
}

/** A user with a WhatsApp config. The access token is stored as given. */
export async function seedUser(db: PGlite, encryptedToken: string, phoneNumberId = 'PNID-1') {
  const user = await one<{ id: string }>(db, `INSERT INTO auth.users (email) VALUES ('t@example.test') RETURNING id`)
  await db.query(
    `INSERT INTO whatsapp_config (user_id, phone_number_id, access_token, verify_token)
     VALUES ($1, $2, $3, 'vt')`,
    [user.id, phoneNumberId, encryptedToken],
  )
  return user.id
}

/** A broadcast in `status` with one pending recipient per phone. */
export async function seedBroadcast(
  db: PGlite,
  userId: string,
  phones: string[],
  status = 'queued',
) {
  const b = await one<{ id: string }>(
    db,
    `INSERT INTO broadcasts (user_id, name, template_name, template_language, status, total_recipients)
     VALUES ($1, 'test', 'hello_world', 'en_US', $2, $3) RETURNING id`,
    [userId, status, phones.length],
  )
  const recipientIds: string[] = []
  for (const phone of phones) {
    const c = await one<{ id: string }>(
      db,
      `INSERT INTO contacts (user_id, phone, name) VALUES ($1, $2, $2) RETURNING id`,
      [userId, phone],
    )
    const r = await one<{ id: string }>(
      db,
      `INSERT INTO broadcast_recipients (broadcast_id, contact_id, status, contact_phone)
       VALUES ($1, $2, 'pending', $3) RETURNING id`,
      [b.id, c.id, phone],
    )
    recipientIds.push(r.id)
  }
  return { broadcastId: b.id, recipientIds }
}
