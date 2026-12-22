/**
 * Template module integration tests: the real /api/templates route
 * handlers, service, sync and migration 022 against Postgres (PGlite).
 * Meta's Graph API is replaced by a fetch stub — no network calls.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import {
  all,
  asAuthenticatedUser,
  createFakeSupabase,
  createMigratedDb,
  one,
  readMigration,
  seedUser,
  type FakeSupabase,
} from '@/test/pglite-supabase'

const h = vi.hoisted(() => ({
  admin: null as unknown as FakeSupabase,
  sessionUserId: null as string | null,
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t: string) => h.admin.from(t),
    rpc: (fn: string, args?: Record<string, unknown>) => h.admin.rpc(fn, args),
  }),
}))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: h.sessionUserId ? { id: h.sessionUserId } : null }, error: null }) },
  }),
}))

import { encrypt } from '@/lib/whatsapp/encryption'
import { metaTiming } from '@/lib/whatsapp/template-api'
import { libraryTemplateToDraft, findLibraryTemplate } from './library'
import { emptyDraft } from './constants'
import type { TemplateDraft } from './types'
import * as listRoute from '@/app/api/templates/route'
import * as itemRoute from '@/app/api/templates/[id]/route'
import * as submitRoute from '@/app/api/templates/[id]/submit/route'
import * as bulkRoute from '@/app/api/templates/bulk-delete/route'
import * as exportRoute from '@/app/api/templates/export/route'
import * as syncRoute from '@/app/api/whatsapp/templates/sync/route'

const TOKEN = 'EAAG-secret-test-token'
const WABA = 'WABA_111'

let db: PGlite
let userA: string
let userB: string

// ── Meta stub ───────────────────────────────────────────────────────────────

interface MetaTpl {
  id: string; name: string; language: string; status: string; category: string
  components: unknown[]; rejected_reason?: string; quality_score?: { score: string }
}
const meta = {
  templates: [] as MetaTpl[],
  pageSize: 100,
  createResponse: null as null | { status: number; body: unknown },
  failNext: [] as { status: number; body: unknown }[],
  calls: [] as { method: string; url: string; body?: unknown; auth?: string }[],
}

function jsonRes(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = (init?.method ?? 'GET').toUpperCase()
  const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization
  meta.calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: authHeader })
  if (!url.startsWith('https://graph.facebook.com/v21.0/')) throw new Error(`unexpected fetch ${url}`)
  if (meta.failNext.length) {
    const f = meta.failNext.shift()!
    return jsonRes(f.status, f.body)
  }
  const u = new URL(url)
  if (method === 'GET' && u.pathname.endsWith(`/${WABA}/message_templates`)) {
    const after = Number(u.searchParams.get('after') ?? 0)
    const page = meta.templates.slice(after, after + meta.pageSize)
    const nextAfter = after + meta.pageSize
    const body: Record<string, unknown> = { data: page }
    if (nextAfter < meta.templates.length) {
      const next = new URL(url)
      next.searchParams.set('after', String(nextAfter))
      body.paging = { next: next.toString() }
    }
    return jsonRes(200, body)
  }
  if (method === 'POST' && u.pathname.endsWith(`/${WABA}/message_templates`)) {
    if (meta.createResponse) return jsonRes(meta.createResponse.status, meta.createResponse.body)
    return jsonRes(200, { id: `MT_${meta.calls.length}`, status: 'PENDING', category: JSON.parse(String(init!.body)).category })
  }
  if (method === 'DELETE' && u.pathname.endsWith(`/${WABA}/message_templates`)) return jsonRes(200, { success: true })
  if (method === 'POST') return jsonRes(200, { success: true }) // edit /{template-id}
  return jsonRes(404, { error: { message: 'not stubbed', code: 100 } })
})

// ── Helpers ─────────────────────────────────────────────────────────────────

function req(path: string, init?: RequestInit) {
  return new Request(`http://localhost${path}`, init)
}
const post = (path: string, body: unknown) =>
  req(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
const params = (id: string) => ({ params: Promise.resolve({ id }) })

function validDraft(over: Partial<TemplateDraft> = {}): TemplateDraft {
  return {
    ...emptyDraft(),
    name: 'order_ready',
    category: 'UTILITY',
    body: { text: 'Hi {{1}}, your order {{2}} is ready for pickup today.', examples: ['Asha', '#1001'] },
    ...over,
  }
}

function metaTpl(over: Partial<MetaTpl> = {}): MetaTpl {
  return {
    id: 'MT_1', name: 'welcome_msg', language: 'en', status: 'APPROVED', category: 'MARKETING',
    components: [{ type: 'BODY', text: 'Hello {{1}}, welcome to our store today.', example: { body_text: [['Asha']] } }],
    ...over,
  }
}

async function rows(userId: string) {
  return all<Record<string, unknown>>(db, 'SELECT * FROM message_templates WHERE user_id = $1 ORDER BY created_at, name', [userId])
}

async function sync() {
  const res = await syncRoute.POST(req('/api/whatsapp/templates/sync', { method: 'POST' }))
  return { status: res.status, body: await res.json() }
}

beforeAll(async () => {
  db = await createMigratedDb()
  h.admin = createFakeSupabase(db)
  userA = await seedUser(db, encrypt(TOKEN), 'PNID-A')
  userB = await seedUser(db, encrypt('other-token'), 'PNID-B')
  await db.query(`UPDATE whatsapp_config SET waba_id = $1 WHERE user_id = $2`, [WABA, userA])
  await db.query(`UPDATE whatsapp_config SET waba_id = 'WABA_222' WHERE user_id = $1`, [userB])
  vi.stubGlobal('fetch', fetchStub)
  vi.spyOn(metaTiming, 'sleep').mockResolvedValue(undefined)
}, 60_000)

afterAll(async () => {
  vi.unstubAllGlobals()
  await db?.close()
})

beforeEach(async () => {
  h.sessionUserId = userA
  meta.templates = []
  meta.pageSize = 100
  meta.createResponse = null
  meta.failNext = []
  meta.calls = []
  await db.query('DELETE FROM message_templates')
})

// ── Tests ───────────────────────────────────────────────────────────────────

describe('migration 022', () => {
  it('adds the template columns, status values and unique Meta id index', async () => {
    const cols = (await all<{ column_name: string }>(db,
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'message_templates'`)).map((c) => c.column_name)
    for (const c of ['waba_id', 'meta_template_id', 'template_type', 'components', 'rejection_reason',
      'quality_score', 'last_synced_at', 'submission_response', 'updated_at']) expect(cols).toContain(c)
    const idx = await one<{ indexdef: string }>(db,
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_message_templates_meta_id_unique'`)
    expect(idx.indexdef).toMatch(/UNIQUE .*\(user_id, waba_id, meta_template_id\)/)
  })

  it('rejects a duplicate Meta template for the same workspace + WABA', async () => {
    const ins = `INSERT INTO message_templates (user_id, name, body_text, waba_id, meta_template_id, status)
                 VALUES ($1, 'a', 'b', $2, 'DUP1', 'Approved')`
    await db.query(ins, [userA, WABA])
    await expect(db.query(ins, [userA, WABA])).rejects.toThrow(/duplicate key/)
    // Same Meta id in another workspace is fine (isolated per user).
    await expect(db.query(ins, [userB, WABA])).resolves.toBeDefined()
  })

  it('is reversible: down then up again', async () => {
    const down = (await import('node:fs')).readFileSync(
      (await import('node:path')).resolve(process.cwd(), 'supabase/migrations/down/022_template_management.down.sql'), 'utf8')
    await db.exec(down)
    const cols = (await all<{ column_name: string }>(db,
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'message_templates'`)).map((c) => c.column_name)
    expect(cols).not.toContain('meta_template_id')
    await db.exec(readMigration('022_template_management.sql'))
    const again = (await all<{ column_name: string }>(db,
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'message_templates'`)).map((c) => c.column_name)
    expect(again).toContain('meta_template_id')
  })
})

describe('RLS and approval guard (as a signed-in user via PostgREST)', () => {
  it('a user cannot see or change another workspace\'s templates', async () => {
    await db.query(`INSERT INTO message_templates (user_id, name, body_text) VALUES ($1, 'b_private', 'x')`, [userB])
    const seen = await asAuthenticatedUser(db, userA, async (tx) =>
      (await tx.query(`SELECT name FROM message_templates`)).rows)
    expect(seen).toEqual([])
    const updated = await asAuthenticatedUser(db, userA, async (tx) =>
      (await tx.query(`UPDATE message_templates SET body_text = 'hacked' WHERE name = 'b_private'`)).affectedRows)
    expect(updated).toBe(0)
  })

  it('a user can create a Draft but cannot insert or flip a template to Approved', async () => {
    await asAuthenticatedUser(db, userA, (tx) =>
      tx.query(`INSERT INTO message_templates (user_id, name, body_text, status) VALUES ($1, 'mine', 'x', 'Draft')`, [userA]))
    await expect(asAuthenticatedUser(db, userA, (tx) =>
      tx.query(`INSERT INTO message_templates (user_id, name, body_text, status) VALUES ($1, 'fake', 'x', 'Approved')`, [userA])))
      .rejects.toThrow(/only be created as Draft/)
    await expect(asAuthenticatedUser(db, userA, (tx) =>
      tx.query(`UPDATE message_templates SET status = 'Approved' WHERE name = 'mine'`)))
      .rejects.toThrow(/managed by the server/)
    expect((await one<{ status: string }>(db, `SELECT status FROM message_templates WHERE name = 'mine'`)).status).toBe('Draft')
  })
})

describe('authentication', () => {
  it('every template route returns 401 without a session', async () => {
    h.sessionUserId = null
    const id = '00000000-0000-4000-8000-000000000000'
    const responses = await Promise.all([
      listRoute.GET(req('/api/templates')),
      listRoute.POST(post('/api/templates', { draft: validDraft() })),
      itemRoute.GET(req(`/api/templates/${id}`), params(id)),
      itemRoute.PATCH(post(`/api/templates/${id}`, { draft: validDraft() }), params(id)),
      itemRoute.DELETE(req(`/api/templates/${id}`, { method: 'DELETE' }), params(id)),
      submitRoute.POST(req(`/api/templates/${id}/submit`, { method: 'POST' }), params(id)),
      bulkRoute.POST(post('/api/templates/bulk-delete', { ids: [id] })),
      exportRoute.GET(req('/api/templates/export')),
      syncRoute.POST(req('/api/whatsapp/templates/sync', { method: 'POST' })),
    ])
    expect(responses.map((r) => r.status)).toEqual(Array(9).fill(401))
    expect(meta.calls).toEqual([])
  })
})

describe('create and submit', () => {
  it('creates a Draft without contacting Meta', async () => {
    const res = await listRoute.POST(post('/api/templates', { draft: validDraft() }))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toMatchObject({ submitted: false, row: { name: 'order_ready', status: 'Draft', category: 'Utility' } })
    expect(body.row.components[0]).toMatchObject({ type: 'BODY', example: { body_text: [['Asha', '#1001']] } })
    expect(meta.calls).toEqual([])
  })

  it('rejects an invalid draft with 422 and the list of issues', async () => {
    const res = await listRoute.POST(post('/api/templates', { draft: validDraft({ name: 'Bad Name', body: { text: '', examples: [] } }) }))
    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.issues.map((i: { field: string }) => i.field)).toEqual(expect.arrayContaining(['name', 'body.text']))
    expect(await rows(userA)).toHaveLength(0)
  })

  it('submits to Meta: correct payload, token only in the header, status from Meta', async () => {
    const res = await listRoute.POST(post('/api/templates', { draft: validDraft(), submit: true }))
    expect(res.status).toBe(201)
    const body = await res.json()
    const call = meta.calls.find((c) => c.method === 'POST')!
    expect(call.url).toBe(`https://graph.facebook.com/v21.0/${WABA}/message_templates`)
    expect(call.auth).toBe(`Bearer ${TOKEN}`)
    expect(call.body).toEqual({
      name: 'order_ready', language: 'en', category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Hi {{1}}, your order {{2}} is ready for pickup today.', example: { body_text: [['Asha', '#1001']] } }],
    })
    expect(body.row).toMatchObject({ status: 'Pending', meta_status: 'PENDING', waba_id: WABA, meta_template_id: expect.stringMatching(/^MT_/) })
    expect(body.row.submission_response.ok).toBe(true)
    expect(JSON.stringify(body)).not.toContain(TOKEN)
  })

  it('a failed Meta submission keeps the Draft, stores the error and returns it', async () => {
    meta.createResponse = {
      status: 400,
      body: { error: { message: 'Invalid parameter', code: 100, error_subcode: 2388023,
        error_user_title: 'Language already exists', error_user_msg: 'Content in this language already exists.' } },
    }
    const res = await listRoute.POST(post('/api/templates', { draft: validDraft(), submit: true }))
    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.error).toMatch(/Content in this language already exists/)
    const [row] = await rows(userA)
    expect(row).toMatchObject({ status: 'Draft', meta_template_id: null })
    expect(body.templateId).toBe(row.id) // client reuses this draft on retry
    expect((row.submission_response as { ok: boolean; error: { code: number } })).toMatchObject({ ok: false, error: { code: 100 } })
  })

  it('reports an expired token clearly', async () => {
    meta.createResponse = { status: 401, body: { error: { message: 'Error validating access token', code: 190, error_subcode: 463 } } }
    const res = await listRoute.POST(post('/api/templates', { draft: validDraft(), submit: true }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/expired or was revoked/)
  })

  it('retries rate-limited calls and then succeeds', async () => {
    meta.failNext = [{ status: 429, body: { error: { message: 'Too many calls', code: 80008 } } }]
    const res = await listRoute.POST(post('/api/templates', { draft: validDraft(), submit: true }))
    expect(res.status).toBe(201)
    expect(meta.calls.filter((c) => c.method === 'POST')).toHaveLength(2)
  })

  it('submits a saved draft once; a second submit is refused', async () => {
    const created = await (await listRoute.POST(post('/api/templates', { draft: validDraft() }))).json()
    const id = created.row.id
    const first = await submitRoute.POST(req(`/api/templates/${id}/submit`, { method: 'POST' }), params(id))
    expect(first.status).toBe(200)
    expect((await first.json()).row.status).toBe('Pending')
    const second = await submitRoute.POST(req(`/api/templates/${id}/submit`, { method: 'POST' }), params(id))
    expect(second.status).toBe(409)
  })

  it('a library template is submitted as Pending, never Approved', async () => {
    const draft = libraryTemplateToDraft(findLibraryTemplate('payment_reminder')!)
    const res = await listRoute.POST(post('/api/templates', { draft, submit: true }))
    const body = await res.json()
    expect(res.status).toBe(201)
    expect(body.row).toMatchObject({ status: 'Pending', library_key: 'payment_reminder' })
    const call = meta.calls.find((c) => c.method === 'POST')!.body as { components: { type: string; buttons?: unknown[] }[] }
    expect(call.components.find((c) => c.type === 'BUTTONS')!.buttons).toEqual([
      { type: 'URL', text: 'Pay now', url: 'https://example.com/pay/{{1}}', example: ['https://example.com/pay/INV-2291'] },
    ])
  })

  it('refuses to submit when WhatsApp is not connected, and saves nothing', async () => {
    h.sessionUserId = await seedUser(db, encrypt('t'), 'PNID-C')
    await db.query(`UPDATE whatsapp_config SET waba_id = NULL WHERE user_id = $1`, [h.sessionUserId])
    const res = await listRoute.POST(post('/api/templates', { draft: validDraft(), submit: true }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/WABA/)
    expect(await rows(h.sessionUserId)).toHaveLength(0)
  })
})

describe('sync with WhatsApp', () => {
  it('imports every status, rejection reason, quality and paginates', async () => {
    meta.pageSize = 2
    meta.templates = [
      metaTpl({ id: 'A', name: 'a_ok', status: 'APPROVED', quality_score: { score: 'GREEN' } }),
      metaTpl({ id: 'B', name: 'b_review', status: 'PENDING' }),
      metaTpl({ id: 'C', name: 'c_rejected', status: 'REJECTED', rejected_reason: 'INVALID_FORMAT' }),
      metaTpl({ id: 'D', name: 'd_paused', status: 'PAUSED' }),
      metaTpl({ id: 'E', name: 'e_disabled', status: 'DISABLED' }),
      metaTpl({ id: 'F', name: 'f_new', status: 'BRAND_NEW_STATUS', category: 'UTILITY' }),
    ]
    const { status, body } = await sync()
    expect(status).toBe(200)
    expect(body).toMatchObject({ total: 6, inserted: 6, updated: 0, failed: 0, truncated: false })
    expect(meta.calls.filter((c) => c.method === 'GET')).toHaveLength(3)
    const byName = Object.fromEntries((await rows(userA)).map((r) => [r.name, r]))
    expect(byName.a_ok).toMatchObject({ status: 'Approved', quality_score: 'GREEN', meta_template_id: 'A', waba_id: WABA, category: 'Marketing' })
    expect(byName.b_review.status).toBe('Pending')
    expect(byName.c_rejected).toMatchObject({ status: 'Rejected', rejection_reason: 'INVALID_FORMAT' })
    expect(byName.d_paused.status).toBe('Paused')
    expect(byName.e_disabled.status).toBe('Disabled')
    expect(byName.f_new).toMatchObject({ status: 'Pending', meta_status: 'BRAND_NEW_STATUS', category: 'Utility' })
    expect(byName.a_ok.body_text).toBe('Hello {{1}}, welcome to our store today.')
    expect(byName.a_ok.last_synced_at).not.toBeNull()
  })

  it('is idempotent and updates status changes without duplicating', async () => {
    meta.templates = [metaTpl({ status: 'PENDING' })]
    await sync()
    const again = await sync()
    expect(again.body).toMatchObject({ inserted: 0, updated: 0, unchanged: 1 })
    meta.templates = [metaTpl({ status: 'APPROVED' })]
    const changed = await sync()
    expect(changed.body).toMatchObject({ inserted: 0, updated: 1 })
    const all = await rows(userA)
    expect(all).toHaveLength(1)
    expect(all[0].status).toBe('Approved')
  })

  it('adopts rows from the old sync (no Meta id) instead of duplicating them', async () => {
    await db.query(`INSERT INTO message_templates (user_id, name, language, body_text, status) VALUES ($1, 'welcome_msg', 'en', 'old', 'Approved')`, [userA])
    meta.templates = [metaTpl()]
    const { body } = await sync()
    expect(body).toMatchObject({ inserted: 0, updated: 1 })
    const all = await rows(userA)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ meta_template_id: 'MT_1', body_text: 'Hello {{1}}, welcome to our store today.' })
  })

  it('never overwrites a local draft with the same name', async () => {
    await db.query(`INSERT INTO message_templates (user_id, name, language, body_text, status) VALUES ($1, 'welcome_msg', 'en', 'my draft', 'Draft')`, [userA])
    meta.templates = [metaTpl()]
    const { body } = await sync()
    expect(body.skippedDrafts).toEqual([{ name: 'welcome_msg', language: 'en' }])
    const all = await rows(userA)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ status: 'Draft', body_text: 'my draft', meta_template_id: null })
  })

  it('marks templates deleted on Meta as Disabled', async () => {
    meta.templates = [metaTpl({ id: 'X', name: 'x' }), metaTpl({ id: 'Y', name: 'y' })]
    await sync()
    meta.templates = [metaTpl({ id: 'X', name: 'x' })]
    const { body } = await sync()
    expect(body.removed).toBe(1)
    expect((await one<{ status: string }>(db, `SELECT status FROM message_templates WHERE meta_template_id = 'Y'`)).status).toBe('Disabled')
  })

  it('keeps workspaces and WABAs isolated', async () => {
    await db.query(`INSERT INTO message_templates (user_id, name, language, body_text, status, waba_id, meta_template_id)
                    VALUES ($1, 'welcome_msg', 'en', 'B', 'Approved', 'WABA_222', 'MT_1')`, [userB])
    await db.query(`INSERT INTO message_templates (user_id, name, language, body_text, status, waba_id, meta_template_id)
                    VALUES ($1, 'old_waba_tpl', 'en', 'old', 'Approved', 'WABA_OLD', 'OLD1')`, [userA])
    meta.templates = [metaTpl()]
    await sync()
    expect((await rows(userB))[0]).toMatchObject({ body_text: 'B', status: 'Approved' })
    const a = await rows(userA)
    expect(a.find((r) => r.name === 'old_waba_tpl')).toMatchObject({ status: 'Approved' }) // other WABA untouched
    expect(a.filter((r) => r.name === 'welcome_msg')).toHaveLength(1)
    expect(meta.calls.every((c) => c.url.includes(WABA) && c.auth === `Bearer ${TOKEN}`)).toBe(true)
  })

  it('surfaces an expired token and changes nothing', async () => {
    await db.query(`INSERT INTO message_templates (user_id, name, body_text, status, waba_id, meta_template_id) VALUES ($1, 'keep', 'x', 'Approved', $2, 'K1')`, [userA, WABA])
    meta.failNext = [{ status: 400, body: { error: { message: 'Session has expired', code: 190, error_subcode: 463 } } }]
    const { status, body } = await sync()
    expect(status).toBe(400)
    expect(body.error).toMatch(/expired or was revoked/)
    expect((await rows(userA))[0].status).toBe('Approved')
  })

  it('streams progress events in stream mode', async () => {
    meta.templates = [metaTpl({ id: '1', name: 'one' }), metaTpl({ id: '2', name: 'two' })]
    const res = await syncRoute.POST(req('/api/whatsapp/templates/sync?stream=1', { method: 'POST' }))
    const lines = (await res.text()).trim().split('\n').map((l) => JSON.parse(l))
    expect(lines.some((l) => l.type === 'progress' && l.phase === 'fetch')).toBe(true)
    expect(lines.filter((l) => l.phase === 'save').map((l) => l.processed)).toEqual([1, 2])
    expect(lines.at(-1)).toMatchObject({ type: 'done', result: { inserted: 2 } })
  })
})

describe('list, edit, delete, export', () => {
  async function seedSynced() {
    meta.templates = [
      metaTpl({ id: 'A', name: 'promo_one', status: 'APPROVED' }),
      metaTpl({ id: 'B', name: 'notice_two', status: 'PENDING', category: 'UTILITY', language: 'hi' }),
      metaTpl({ id: 'C', name: 'bad_three', status: 'REJECTED', rejected_reason: 'SCAM' }),
    ]
    await sync()
    await listRoute.POST(post('/api/templates', { draft: validDraft({ name: 'my_draft' }) }))
  }

  it('lists with stats, tabs, filters, search and pagination', async () => {
    await seedSynced()
    const get = async (qs: string) => (await listRoute.GET(req(`/api/templates?${qs}`))).json()
    const allRes = await get('')
    expect(allRes.stats).toEqual({ total: 4, approved: 1, inReview: 1, rejected: 1 })
    expect(allRes.total).toBe(4)
    expect(allRes.facets.languages).toEqual(['en', 'hi'])
    expect((await get('tab=approved')).rows.map((r: { name: string }) => r.name)).toEqual(['promo_one'])
    expect((await get('tab=review')).rows.map((r: { name: string }) => r.name)).toEqual(['notice_two'])
    expect((await get('language=hi')).total).toBe(1)
    expect((await get('category=Utility')).total).toBe(2)
    expect((await get('search=pickup')).rows.map((r: { name: string }) => r.name)).toEqual(['my_draft'])
    const p2 = await get('pageSize=3&page=2')
    expect(p2).toMatchObject({ page: 2, pageSize: 3, total: 4 })
    expect(p2.rows).toHaveLength(1)
  })

  it('another workspace sees none of it and gets 404 for these ids', async () => {
    await seedSynced()
    const id = (await rows(userA))[0].id as string
    h.sessionUserId = userB
    expect((await (await listRoute.GET(req('/api/templates'))).json()).total).toBe(0)
    expect((await itemRoute.GET(req(`/api/templates/${id}`), params(id))).status).toBe(404)
    expect((await itemRoute.PATCH(post(`/api/templates/${id}`, { draft: validDraft() }), params(id))).status).toBe(404)
    expect((await itemRoute.DELETE(req(`/api/templates/${id}`, { method: 'DELETE' }), params(id))).status).toBe(404)
    const bulk = await (await bulkRoute.POST(post('/api/templates/bulk-delete', { ids: [id] }))).json()
    expect(bulk).toMatchObject({ deleted: [], failed: [{ id, error: 'Template not found.' }] })
    expect(await rows(userA)).toHaveLength(4)
    expect(meta.calls.filter((c) => c.method === 'DELETE')).toEqual([])
  })

  it('edits a draft locally; edits a rejected template through Meta and re-enters review', async () => {
    await seedSynced()
    const all = await rows(userA)
    const draftRow = all.find((r) => r.name === 'my_draft')!
    const res = await itemRoute.PATCH(post(`/api/templates/${draftRow.id}`, {
      draft: validDraft({ name: 'my_draft', footer: { text: 'Thanks' } }),
    }), params(draftRow.id as string))
    expect(res.status).toBe(200)
    expect((await res.json()).row).toMatchObject({ footer_text: 'Thanks', status: 'Draft' })

    const rejected = all.find((r) => r.name === 'bad_three')!
    const edit = await itemRoute.PATCH(post(`/api/templates/${rejected.id}`, {
      draft: validDraft({ name: 'bad_three', category: 'MARKETING' }),
    }), params(rejected.id as string))
    expect(edit.status).toBe(200)
    expect((await edit.json()).row).toMatchObject({ status: 'Pending', rejection_reason: null })
    expect(meta.calls.at(-1)).toMatchObject({ method: 'POST', url: 'https://graph.facebook.com/v21.0/C' })

    const pending = all.find((r) => r.name === 'notice_two')!
    const blocked = await itemRoute.PATCH(post(`/api/templates/${pending.id}`, { draft: validDraft({ name: 'notice_two' }) }), params(pending.id as string))
    expect(blocked.status).toBe(409)
  })

  it('bulk-deletes on Meta and locally', async () => {
    await seedSynced()
    const ids = (await rows(userA)).map((r) => r.id)
    const res = await bulkRoute.POST(post('/api/templates/bulk-delete', { ids }))
    expect((await res.json()).deleted).toHaveLength(4)
    const deletes = meta.calls.filter((c) => c.method === 'DELETE')
    expect(deletes).toHaveLength(3) // the local draft never reached Meta
    expect(deletes[0].url).toMatch(/message_templates\?name=.+&hsm_id=/)
    expect(await rows(userA)).toHaveLength(0)
  })

  it('exports CSV with formula injection neutralised', async () => {
    await listRoute.POST(post('/api/templates', {
      draft: validDraft({ name: 'csv_case', body: { text: '=HYPERLINK("x") Hi {{1}}, your order is ready.', examples: ['A'] } }),
    }))
    const res = await exportRoute.GET(req('/api/templates/export?format=csv'))
    expect(res.headers.get('content-type')).toMatch(/text\/csv/)
    const text = await res.text()
    expect(text).toContain('csv_case')
    expect(text).toContain(`"'=HYPERLINK(""x"")`)
  })
})
