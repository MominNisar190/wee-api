/**
 * Webhook integration tests against a real Postgres (PGlite) with all
 * migrations applied. The production webhook route and processor run
 * unmodified; only Supabase's HTTP client is swapped for a local adapter,
 * and Meta / flows / automations are mocked. No network calls.
 */
import crypto from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import {
  all,
  createFakeSupabase,
  createMigratedDb,
  one,
  seedBroadcast,
  seedUser,
  type FakeSupabase,
  type QueryHook,
} from '@/test/pglite-supabase'

const h = vi.hoisted(() => ({
  client: null as unknown as FakeSupabase,
  afterCallbacks: [] as Array<() => unknown>,
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t: string) => h.client.from(t),
    rpc: (fn: string, args?: Record<string, unknown>) => h.client.rpc(fn, args),
  }),
}))
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (cb: () => unknown) => {
    h.afterCallbacks.push(cb)
  },
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  getMediaUrl: vi.fn(async () => ({ url: 'https://example.test/media' })),
}))
vi.mock('@/lib/flows/engine', () => ({
  dispatchInboundToFlows: vi.fn(async () => ({ consumed: false })),
}))
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: vi.fn(async () => undefined),
}))

import { encrypt } from '@/lib/whatsapp/encryption'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import {
  handleStatusUpdate,
  processWebhook,
  recoverWebhookEvents,
  type WebhookPayload,
} from './webhook-processor'
import { POST } from '@/app/api/whatsapp/webhook/route'

let db: PGlite
let userId: string
let hook: QueryHook | undefined

const PNID = 'PNID-webhook'

function statusPayload(
  statuses: Array<{ id: string; status: string; ts?: number; errors?: Array<{ code?: number; title?: string }> }>,
): WebhookPayload {
  return {
    entry: [
      {
        id: 'WABA',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '1555', phone_number_id: PNID },
              statuses: statuses.map((s) => ({
                id: s.id,
                status: s.status,
                timestamp: String(s.ts ?? 1_700_000_000),
                recipient_id: '15550001111',
                ...(s.errors ? { errors: s.errors } : {}),
              })),
            },
          },
        ],
      },
    ],
  }
}

function inboundPayload(wamid: string, from: string, text: string): WebhookPayload {
  return {
    entry: [
      {
        id: 'WABA',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '1555', phone_number_id: PNID },
              contacts: [{ profile: { name: 'Cust' }, wa_id: from }],
              messages: [{ id: wamid, from, timestamp: '1700000000', type: 'text', text: { body: text } }],
            },
          },
        ],
      },
    ],
  }
}

function signedRequest(body: unknown, secret = 'test-meta-app-secret') {
  const raw = JSON.stringify(body)
  const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex')
  return new Request('http://localhost/api/whatsapp/webhook', {
    method: 'POST',
    headers: { 'x-hub-signature-256': sig, 'content-type': 'application/json' },
    body: raw,
  })
}

/** Simulates the send worker's success write for one recipient. */
async function persistWamid(recipientId: string, wamid: string) {
  const { error } = await h.client
    .from('broadcast_recipients')
    .update({ status: 'sent', sent_at: new Date().toISOString(), whatsapp_message_id: wamid })
    .eq('id', recipientId)
  expect(error).toBeNull()
}

async function recipient(id: string) {
  return one<{ status: string; delivered_at: string | null; read_at: string | null; error_message: string | null }>(
    db,
    'SELECT status, delivered_at, read_at, error_message FROM broadcast_recipients WHERE id = $1',
    [id],
  )
}

async function counts(broadcastId: string) {
  return one<{ sent_count: number; delivered_count: number; read_count: number; failed_count: number }>(
    db,
    'SELECT sent_count, delivered_count, read_count, failed_count FROM broadcasts WHERE id = $1',
    [broadcastId],
  )
}

beforeAll(async () => {
  db = await createMigratedDb()
  h.client = createFakeSupabase(db, { hook: (i) => hook?.(i) })
  userId = await seedUser(db, encrypt('meta-token'), PNID)
}, 60_000)

afterAll(async () => {
  await db?.close()
})

beforeEach(() => {
  hook = undefined
  h.afterCallbacks.length = 0
})

describe('status events vs. wamid persistence (race)', () => {
  it('delivered + read arriving BEFORE the wamid is written are applied once it is written', async () => {
    const { broadcastId, recipientIds } = await seedBroadcast(db, userId, ['15550000001'], 'sending')
    const wamid = 'wamid.EARLY1'

    await processWebhook(statusPayload([{ id: wamid, status: 'delivered', ts: 1_700_000_010 }]))
    await processWebhook(statusPayload([{ id: wamid, status: 'read', ts: 1_700_000_020 }]))

    // Nothing to apply yet — but the events are stored, not dropped.
    expect((await recipient(recipientIds[0])).status).toBe('pending')
    const stored = await all(db, 'SELECT status FROM whatsapp_status_events WHERE wamid = $1', [wamid])
    expect(stored).toHaveLength(2)

    await persistWamid(recipientIds[0], wamid)

    const r = await recipient(recipientIds[0])
    expect(r.status).toBe('read')
    expect(r.delivered_at).toBe(new Date(1_700_000_010_000).toISOString())
    expect(r.read_at).toBe(new Date(1_700_000_020_000).toISOString())
    expect(await counts(broadcastId)).toMatchObject({ sent_count: 1, delivered_count: 1, read_count: 1, failed_count: 0 })
  })

  it('an early failed event is applied once the wamid is written', async () => {
    const { recipientIds } = await seedBroadcast(db, userId, ['15550000002'], 'sending')
    const wamid = 'wamid.EARLYFAIL'
    await processWebhook(
      statusPayload([{ id: wamid, status: 'failed', errors: [{ code: 131026, title: 'Message undeliverable' }] }]),
    )
    await persistWamid(recipientIds[0], wamid)
    const r = await recipient(recipientIds[0])
    expect(r.status).toBe('failed')
    expect(r.error_message).toBe('131026: Message undeliverable')
  })

  it('the inbox copy picks up early events when send-worker writes message_id', async () => {
    const { recipientIds } = await seedBroadcast(db, userId, ['15550000003'], 'sending')
    const contact = await one<{ contact_id: string }>(db, 'SELECT contact_id FROM broadcast_recipients WHERE id = $1', [recipientIds[0]])
    const conv = await one<{ id: string }>(
      db,
      'INSERT INTO conversations (user_id, contact_id) VALUES ($1, $2) RETURNING id',
      [userId, contact.contact_id],
    )
    await db.query(
      `INSERT INTO messages (conversation_id, sender_type, content_type, status, broadcast_recipient_id)
       VALUES ($1, 'agent', 'template', 'sending', $2)`,
      [conv.id, recipientIds[0]],
    )
    const wamid = 'wamid.INBOX1'
    await processWebhook(statusPayload([{ id: wamid, status: 'delivered' }]))

    // Same write the send worker's syncInboxMessage does.
    await h.client
      .from('messages')
      .update({ status: 'sent', message_id: wamid })
      .eq('broadcast_recipient_id', recipientIds[0])
      .eq('status', 'sending')

    const m = await one<{ status: string }>(db, 'SELECT status FROM messages WHERE broadcast_recipient_id = $1', [recipientIds[0]])
    expect(m.status).toBe('delivered')
  })
})

describe('forward-only transitions and duplicates', () => {
  it('out-of-order: read then delivered ends at read with both timestamps', async () => {
    const { broadcastId, recipientIds } = await seedBroadcast(db, userId, ['15550000010'], 'sending')
    const wamid = 'wamid.OOO1'
    await persistWamid(recipientIds[0], wamid)

    await processWebhook(statusPayload([{ id: wamid, status: 'read', ts: 1_700_000_050 }]))
    await processWebhook(statusPayload([{ id: wamid, status: 'delivered', ts: 1_700_000_040 }]))

    const r = await recipient(recipientIds[0])
    expect(r.status).toBe('read')
    expect(r.read_at).toBe(new Date(1_700_000_050_000).toISOString())
    expect(r.delivered_at).not.toBeNull()
    expect(await counts(broadcastId)).toMatchObject({ sent_count: 1, delivered_count: 1, read_count: 1 })
  })

  it('duplicate deliveries of the same event change nothing the second time', async () => {
    const { broadcastId, recipientIds } = await seedBroadcast(db, userId, ['15550000011'], 'sending')
    const wamid = 'wamid.DUP1'
    await persistWamid(recipientIds[0], wamid)
    const payload = statusPayload([{ id: wamid, status: 'delivered' }])

    await processWebhook(payload)
    const first = await h.client.rpc('record_whatsapp_status', {
      p_wamid: wamid, p_status: 'delivered', p_at: new Date().toISOString(), p_error: null,
    })
    await processWebhook(payload)

    expect(first.data).toEqual({ duplicate: true, applied: 0 })
    const rows = await all(db, 'SELECT 1 FROM whatsapp_status_events WHERE wamid = $1', [wamid])
    expect(rows).toHaveLength(1)
    expect(await counts(broadcastId)).toMatchObject({ sent_count: 1, delivered_count: 1 })
  })

  it('a late failed event cannot regress a delivered recipient', async () => {
    const { broadcastId, recipientIds } = await seedBroadcast(db, userId, ['15550000012'], 'sending')
    const wamid = 'wamid.LATEFAIL'
    await persistWamid(recipientIds[0], wamid)
    await processWebhook(statusPayload([{ id: wamid, status: 'delivered' }]))
    await processWebhook(statusPayload([{ id: wamid, status: 'failed' }]))
    expect((await recipient(recipientIds[0])).status).toBe('delivered')
    expect((await counts(broadcastId)).failed_count).toBe(0)
  })

  it('a cancelled recipient is never moved by status events', async () => {
    const { recipientIds } = await seedBroadcast(db, userId, ['15550000013'], 'sending')
    await db.query(
      `UPDATE broadcast_recipients SET status = 'cancelled', whatsapp_message_id = 'wamid.CANC' WHERE id = $1`,
      [recipientIds[0]],
    )
    await processWebhook(statusPayload([{ id: 'wamid.CANC', status: 'delivered' }]))
    expect((await recipient(recipientIds[0])).status).toBe('cancelled')
  })

  it('a replied recipient is not moved back by a late read', async () => {
    const { recipientIds } = await seedBroadcast(db, userId, ['15550000014'], 'sending')
    await db.query(
      `UPDATE broadcast_recipients SET status = 'replied', whatsapp_message_id = 'wamid.REPL' WHERE id = $1`,
      [recipientIds[0]],
    )
    await processWebhook(statusPayload([{ id: 'wamid.REPL', status: 'read' }]))
    expect((await recipient(recipientIds[0])).status).toBe('replied')
  })

  it('status for an unknown wamid is stored and harmless', async () => {
    await expect(handleStatusUpdate({ id: 'wamid.NOBODY', status: 'delivered', timestamp: '1', recipient_id: 'x' })).resolves.toBeUndefined()
  })
})

describe('inbound messages', () => {
  it('a redelivered inbound message is stored once and dispatched once', async () => {
    const payload = inboundPayload('wamid.IN1', '15557770001', 'hello')
    await processWebhook(payload)
    await processWebhook(payload)

    const msgs = await all(db, `SELECT id FROM messages WHERE message_id = 'wamid.IN1'`)
    expect(msgs).toHaveLength(1)
    const conv = await one<{ unread_count: number }>(
      db,
      `SELECT c.unread_count FROM conversations c JOIN contacts k ON k.id = c.contact_id
        WHERE k.phone LIKE '%5557770001'`,
    )
    expect(conv.unread_count).toBe(1)
    expect(vi.mocked(dispatchInboundToFlows)).toHaveBeenCalledTimes(1)
  })

  it('a template quick-reply tap (type "button") is stored as its button text', async () => {
    const payload: WebhookPayload = {
      entry: [
        {
          id: 'WABA',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: '1555', phone_number_id: PNID },
                contacts: [{ profile: { name: 'Cust' }, wa_id: '15557770003' }],
                messages: [
                  {
                    id: 'wamid.BTN1',
                    from: '15557770003',
                    timestamp: '1700000000',
                    type: 'button',
                    button: { text: 'Yes', payload: 'Yes' },
                  },
                ],
              },
            },
          ],
        },
      ],
    }
    await processWebhook(payload)

    const msg = await one<{ content_type: string; content_text: string }>(
      db,
      `SELECT content_type, content_text FROM messages WHERE message_id = 'wamid.BTN1'`,
    )
    expect(msg.content_text).toBe('Yes')
    expect(msg.content_type).toBe('text')
  })

  it('a message without a sender profile (no contacts entry) is still stored', async () => {
    const payload: WebhookPayload = {
      entry: [{ id: 'WABA', changes: [{ field: 'messages', value: {
        messaging_product: 'whatsapp',
        metadata: { display_phone_number: '1555', phone_number_id: PNID },
        contacts: [{ wa_id: '15557770004' }],
        messages: [{ id: 'wamid.NOPROFILE', from: '15557770004', timestamp: '1700000000', type: 'text', text: { body: 'hi' } }],
      } }] }],
    }
    await processWebhook(payload)

    const noContacts: WebhookPayload = {
      entry: [{ id: 'WABA', changes: [{ field: 'messages', value: {
        messaging_product: 'whatsapp',
        metadata: { display_phone_number: '1555', phone_number_id: PNID },
        messages: [{ id: 'wamid.NOCONTACTS', from: '15557770005', timestamp: '1700000000', type: 'text', text: { body: 'yo' } }],
      } }] }],
    }
    await processWebhook(noContacts)

    const msgs = await all<{ message_id: string; content_text: string }>(
      db,
      `SELECT message_id, content_text FROM messages WHERE message_id IN ('wamid.NOPROFILE', 'wamid.NOCONTACTS') ORDER BY message_id`,
    )
    expect(msgs.map((m) => m.content_text)).toEqual(['yo', 'hi'])
  })

  it('a DB failure while processing an inbound message throws (so the event is retried)', async () => {
    hook = ({ table }) => {
      if (table === 'contacts') throw new Error('connection reset')
    }
    await expect(processWebhook(inboundPayload('wamid.IN2', '15557770002', 'hi'))).rejects.toThrow(/contact/)
  })
})

describe('durable intake (POST route + recovery)', () => {
  it('rejects a bad signature with 401 and stores nothing', async () => {
    const before = await all(db, 'SELECT id FROM webhook_events')
    const res = await POST(signedRequest(statusPayload([{ id: 'x', status: 'sent' }]), 'wrong-secret'))
    expect(res.status).toBe(401)
    expect(await all(db, 'SELECT id FROM webhook_events')).toHaveLength(before.length)
  })

  it('stores the event before acking 200, then processes it in after()', async () => {
    const { recipientIds } = await seedBroadcast(db, userId, ['15550000020'], 'sending')
    await persistWamid(recipientIds[0], 'wamid.ROUTE1')

    const res = await POST(signedRequest(statusPayload([{ id: 'wamid.ROUTE1', status: 'delivered' }])))
    expect(res.status).toBe(200)

    const ev = await one<{ processed_at: string | null }>(
      db,
      `SELECT processed_at FROM webhook_events WHERE payload::text LIKE '%wamid.ROUTE1%'`,
    )
    expect(ev.processed_at).toBeNull() // acked but not yet processed
    expect(h.afterCallbacks).toHaveLength(1)

    await h.afterCallbacks[0]()
    const done = await one<{ processed_at: string | null }>(
      db,
      `SELECT processed_at FROM webhook_events WHERE payload::text LIKE '%wamid.ROUTE1%'`,
    )
    expect(done.processed_at).not.toBeNull()
    expect((await recipient(recipientIds[0])).status).toBe('delivered')
  })

  it('an acked event whose processing never ran (crash) is recovered by the worker', async () => {
    const { recipientIds } = await seedBroadcast(db, userId, ['15550000021'], 'sending')
    await persistWamid(recipientIds[0], 'wamid.CRASH1')

    const res = await POST(signedRequest(statusPayload([{ id: 'wamid.CRASH1', status: 'read' }])))
    expect(res.status).toBe(200)
    // Simulate the process dying: the after() callback never runs.
    h.afterCallbacks.length = 0
    expect((await recipient(recipientIds[0])).status).toBe('sent')

    // Not stale yet → the poller leaves it alone.
    expect((await recoverWebhookEvents({ staleSeconds: 3600 })).claimed).toBe(0)

    const result = await recoverWebhookEvents({ staleSeconds: 0 })
    expect(result.claimed).toBeGreaterThanOrEqual(1)
    expect((await recipient(recipientIds[0])).status).toBe('read')
    const left = await all(db, 'SELECT id FROM webhook_events WHERE processed_at IS NULL')
    expect(left).toHaveLength(0)
  })

  it('a failing event keeps last_error, stays unprocessed and stops after max attempts', async () => {
    const payload = inboundPayload('wamid.POISON', '15557770003', 'x')
    const res = await POST(signedRequest(payload))
    expect(res.status).toBe(200)

    hook = ({ table }) => {
      if (table === 'whatsapp_config') throw new Error('db unavailable')
    }
    await h.afterCallbacks[0]()
    const ev = await one<{ processed_at: string | null; last_error: string | null; attempts: number }>(
      db,
      `SELECT processed_at, last_error, attempts FROM webhook_events WHERE payload::text LIKE '%wamid.POISON%'`,
    )
    expect(ev.processed_at).toBeNull()
    expect(ev.last_error).toMatch(/db unavailable/)

    await recoverWebhookEvents({ staleSeconds: 0, maxAttempts: 3 }) // attempt 2
    await recoverWebhookEvents({ staleSeconds: 0, maxAttempts: 3 }) // attempt 3
    expect((await recoverWebhookEvents({ staleSeconds: 0, maxAttempts: 3 })).claimed).toBe(0)

    // Once the DB is back, a recovery run with a higher cap succeeds.
    hook = undefined
    await recoverWebhookEvents({ staleSeconds: 0, maxAttempts: 10 })
    expect(await all(db, `SELECT id FROM messages WHERE message_id = 'wamid.POISON'`)).toHaveLength(1)
  })

  it('when the event cannot be stored, processes inline and returns 500 on failure', async () => {
    hook = ({ table }) => {
      if (table === 'webhook_events') throw new Error('table missing')
      if (table === 'whatsapp_config') throw new Error('db unavailable')
    }
    const res = await POST(signedRequest(inboundPayload('wamid.NOSTORE', '15557770004', 'x')))
    expect(res.status).toBe(500)
  })

  it('when the event cannot be stored but inline processing succeeds, returns 200', async () => {
    const { recipientIds } = await seedBroadcast(db, userId, ['15550000022'], 'sending')
    await persistWamid(recipientIds[0], 'wamid.NOSTORE2')
    hook = ({ table }) => {
      if (table === 'webhook_events') throw new Error('table missing')
    }
    const res = await POST(signedRequest(statusPayload([{ id: 'wamid.NOSTORE2', status: 'delivered' }])))
    expect(res.status).toBe(200)
    expect((await recipient(recipientIds[0])).status).toBe('delivered')
  })
})
