/**
 * Fresh-database migration test.
 *
 * Applies every numbered migration (001 → latest) in order to an empty
 * Postgres (PGlite) with only the Supabase-provided objects stubbed, then
 * checks the objects the application code depends on.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { all, createMigratedDb, numberedMigrationFiles, one, readMigration } from './pglite-supabase'

let db: PGlite

beforeAll(async () => {
  db = await createMigratedDb()
}, 60_000)

afterAll(async () => {
  await db?.close()
})

describe('fresh database setup', () => {
  it('has a contiguous numbered sequence starting at 001', () => {
    const nums = numberedMigrationFiles().map((f) => Number(f.slice(0, 3)))
    expect(nums[0]).toBe(1)
    nums.forEach((n, i) => expect(n).toBe(i + 1))
    expect(nums).toContain(16)
    expect(nums).toContain(18)
    expect(nums).toContain(21)
  })

  it('re-running 013 → latest is idempotent', async () => {
    for (const file of numberedMigrationFiles().filter((f) => Number(f.slice(0, 3)) >= 13)) {
      await expect(db.exec(readMigration(file)), file).resolves.toBeDefined()
    }
  })

  it('016: partial unique index on messages(message_id)', async () => {
    const idx = await one<{ indexdef: string }>(
      db,
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_messages_message_id_unique'`,
    )
    expect(idx.indexdef).toMatch(/UNIQUE INDEX/)
    expect(idx.indexdef).toMatch(/WHERE \(message_id IS NOT NULL\)/)
  })

  it('018: messages.broadcast_recipient_id FK + non-partial unique index (needed by ON CONFLICT)', async () => {
    const col = await one<{ data_type: string }>(
      db,
      `SELECT data_type FROM information_schema.columns
        WHERE table_name = 'messages' AND column_name = 'broadcast_recipient_id'`,
    )
    expect(col.data_type).toBe('uuid')
    const idx = await one<{ indexdef: string }>(
      db,
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_messages_broadcast_recipient_id'`,
    )
    expect(idx.indexdef).toMatch(/UNIQUE INDEX/)
    expect(idx.indexdef).not.toMatch(/WHERE/)
    const fk = await one<{ confdeltype: string }>(
      db,
      `SELECT confdeltype FROM pg_constraint
        WHERE conrelid = 'messages'::regclass AND contype = 'f'
          AND conkey = ARRAY[(SELECT attnum FROM pg_attribute
                               WHERE attrelid = 'messages'::regclass
                                 AND attname = 'broadcast_recipient_id')]::smallint[]`,
    )
    expect(fk.confdeltype).toBe('n') // ON DELETE SET NULL
  })

  it('ON CONFLICT (broadcast_recipient_id) DO NOTHING works against the 018 index', async () => {
    await expect(
      db.query(`EXPLAIN INSERT INTO messages (conversation_id, sender_type, broadcast_recipient_id)
                VALUES (gen_random_uuid(), 'agent', gen_random_uuid())
                ON CONFLICT (broadcast_recipient_id) DO NOTHING`),
    ).resolves.toBeDefined()
  })

  it('019: cancelled is an allowed status on broadcasts and recipients', async () => {
    const defs = await all<{ def: string }>(
      db,
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname IN ('broadcasts_status_check', 'broadcast_recipients_status_check')`,
    )
    expect(defs).toHaveLength(2)
    for (const d of defs) expect(d.def).toContain("'cancelled'")
  })

  it('020: increment_conversation_unread exists and is service_role only', async () => {
    const rows = await all<{ grantee: string }>(
      db,
      `SELECT grantee FROM information_schema.routine_privileges
        WHERE routine_name = 'increment_conversation_unread' AND privilege_type = 'EXECUTE'`,
    )
    const grantees = rows.map((r) => r.grantee)
    expect(grantees).toContain('service_role')
    expect(grantees).not.toContain('anon')
    expect(grantees).not.toContain('authenticated')
    expect(grantees).not.toContain('PUBLIC')
  })

  it('020: realtime tables use REPLICA IDENTITY FULL', async () => {
    const rows = await all<{ relname: string; relreplident: string }>(
      db,
      `SELECT relname, relreplident FROM pg_class
        WHERE relname IN ('messages', 'conversations', 'message_reactions')`,
    )
    expect(rows).toHaveLength(3)
    for (const r of rows) expect(r.relreplident).toBe('f')
  })

  it('021: webhook tables have RLS on and functions are service_role only', async () => {
    const rls = await all<{ relname: string; relrowsecurity: boolean }>(
      db,
      `SELECT relname, relrowsecurity FROM pg_class
        WHERE relname IN ('webhook_events', 'whatsapp_status_events')`,
    )
    expect(rls).toHaveLength(2)
    for (const r of rls) expect(r.relrowsecurity).toBe(true)

    for (const fn of ['record_whatsapp_status', 'claim_webhook_events', 'prune_webhook_tables']) {
      const rows = await all<{ grantee: string }>(
        db,
        `SELECT grantee FROM information_schema.routine_privileges
          WHERE routine_name = $1 AND privilege_type = 'EXECUTE'`,
        [fn],
      )
      const grantees = rows.map((r) => r.grantee)
      expect(grantees, fn).toContain('service_role')
      expect(grantees, fn).not.toContain('anon')
      expect(grantees, fn).not.toContain('authenticated')
    }
  })

  it('every column the workers and webhook write exists', async () => {
    const expected: Record<string, string[]> = {
      messages: [
        'conversation_id', 'sender_type', 'content_type', 'content_text', 'media_url',
        'template_name', 'message_id', 'status', 'created_at', 'reply_to_message_id',
        'interactive_reply_id', 'broadcast_recipient_id',
      ],
      broadcast_recipients: [
        'broadcast_id', 'contact_id', 'status', 'sent_at', 'delivered_at', 'read_at',
        'replied_at', 'error_message', 'whatsapp_message_id', 'contact_name', 'contact_phone',
      ],
      broadcasts: [
        'status', 'scheduled_at', 'total_recipients', 'sent_count', 'delivered_count',
        'read_count', 'replied_count', 'failed_count', 'header_media_url', 'header_media_type',
        'template_variables',
      ],
      conversations: ['last_message_text', 'last_message_at', 'unread_count', 'updated_at', 'status'],
      webhook_events: ['payload', 'received_at', 'claimed_at', 'processed_at', 'attempts', 'last_error'],
    }
    for (const [table, cols] of Object.entries(expected)) {
      const rows = await all<{ column_name: string }>(
        db,
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
        [table],
      )
      const have = new Set(rows.map((r) => r.column_name))
      for (const c of cols) expect(have.has(c), `${table}.${c}`).toBe(true)
    }
  })
})
