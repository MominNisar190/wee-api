/**
 * Campaign + send worker integration tests against a real Postgres
 * (PGlite) with all migrations, triggers and SQL functions applied.
 *
 * The production processors (processCampaign, processSend), the cancel
 * route and the webhook processor run unmodified. Swapped out:
 *   - Supabase HTTP client → local adapter over PGlite;
 *   - Meta Cloud API       → vi.fn (no message is ever sent);
 *   - BullMQ send queue    → in-memory list, deduped by jobId like BullMQ;
 *   - Redis (rate state, config cache) → in-memory map.
 * Real-Redis BullMQ semantics (retries, delays, stalled-job recovery) are
 * covered separately by bullmq.integration.test.ts (needs REDIS_TEST_URL).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Job } from 'bullmq'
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
import type { CampaignJobData, SendJobData } from './broadcast-queue'

const h = vi.hoisted(() => ({
  client: null as unknown as FakeSupabase,
  userClient: null as unknown as FakeSupabase,
  redis: new Map<string, string>(),
  queue: new Map<string, { name: string; data: unknown; opts: { jobId: string; delay?: number } }>(),
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t: string) => h.client.from(t),
    rpc: (fn: string, args?: Record<string, unknown>) => h.client.rpc(fn, args),
  }),
}))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => h.userClient,
}))
vi.mock('./redis', () => ({
  getRedis: () => ({
    get: async (k: string) => h.redis.get(k) ?? null,
    set: async (k: string, v: string) => {
      h.redis.set(k, v)
      return 'OK'
    },
  }),
  getBullMQConnection: () => ({}),
}))
vi.mock('./broadcast-queue', () => ({
  sendJobId: (id: string) => `send-${id}`,
  getSendQueue: () => ({
    addBulk: async (jobs: Array<{ name: string; data: unknown; opts: { jobId: string; delay?: number } }>) => {
      // BullMQ ignores an add whose jobId already exists.
      for (const j of jobs) if (!h.queue.has(j.opts.jobId)) h.queue.set(j.opts.jobId, j)
    },
  }),
  removeBroadcastJobs: vi.fn(async () => 0),
  enqueueCampaign: vi.fn(async () => undefined),
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTemplateMessage: vi.fn(),
  getMediaUrl: vi.fn(),
}))
vi.mock('@/lib/flows/engine', () => ({ dispatchInboundToFlows: vi.fn(async () => ({ consumed: false })) }))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: vi.fn(async () => undefined) }))

import { encrypt } from '@/lib/whatsapp/encryption'
import { sendTemplateMessage } from '@/lib/whatsapp/meta-api'
import { processCampaign } from './campaign-worker'
import { processSend } from './send-worker'
import { processWebhook } from '@/lib/whatsapp/webhook-processor'
import { POST as cancelRoute } from '@/app/api/broadcasts/[id]/cancel/route'
import { POST as launchRoute } from '@/app/api/broadcasts/[id]/launch/route'
import { POST as startRoute } from '@/app/api/broadcasts/start/route'
import { enqueueCampaign } from './broadcast-queue'

const metaSend = vi.mocked(sendTemplateMessage)

let db: PGlite
let userId: string
let hook: QueryHook | undefined
let wamidSeq = 0

function campaignJob(broadcastId: string): Job<CampaignJobData> {
  return { data: { broadcastId, userId }, opts: { attempts: 3 }, attemptsMade: 0 } as unknown as Job<CampaignJobData>
}

function sendJob(data: SendJobData, attemptsMade = 0): Job<SendJobData> {
  return { data, opts: { attempts: 3 }, attemptsMade } as unknown as Job<SendJobData>
}

function queuedFor(broadcastId: string): SendJobData[] {
  return [...h.queue.values()]
    .map((j) => j.data as SendJobData)
    .filter((d) => d.broadcastId === broadcastId)
}

/** Run every queued send job once (attempt 0), retrying up to 3 attempts like BullMQ. */
async function drain(broadcastId: string) {
  for (const data of queuedFor(broadcastId)) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await processSend(sendJob(data, attempt))
        break
      } catch {
        // retryable failure → BullMQ would reschedule
      }
    }
  }
}

function okSend() {
  metaSend.mockImplementation(async () => ({ messageId: `wamid.W${++wamidSeq}` }) as never)
}

async function broadcast(id: string) {
  return one<{ status: string; sent_count: number; delivered_count: number; failed_count: number }>(
    db,
    'SELECT status, sent_count, delivered_count, failed_count FROM broadcasts WHERE id = $1',
    [id],
  )
}

async function recipients(broadcastId: string) {
  return all<{ id: string; status: string; whatsapp_message_id: string | null; error_message: string | null }>(
    db,
    'SELECT id, status, whatsapp_message_id, error_message FROM broadcast_recipients WHERE broadcast_id = $1 ORDER BY contact_phone',
    [broadcastId],
  )
}

async function inbox(broadcastId: string) {
  return all<{ status: string; message_id: string | null }>(
    db,
    `SELECT m.status, m.message_id FROM messages m
       JOIN broadcast_recipients r ON r.id = m.broadcast_recipient_id
      WHERE r.broadcast_id = $1`,
    [broadcastId],
  )
}

/** Conversations belonging to this broadcast's contacts. */
async function conversationsFor(broadcastId: string) {
  return all<{ id: string }>(
    db,
    `SELECT c.id FROM conversations c
       JOIN broadcast_recipients r ON r.contact_id = c.contact_id
      WHERE r.broadcast_id = $1`,
    [broadcastId],
  )
}

let phoneSeq = 0
function phones(n: number) {
  return Array.from({ length: n }, () => `1555${String(++phoneSeq).padStart(7, '0')}`)
}

beforeAll(async () => {
  db = await createMigratedDb()
  h.client = createFakeSupabase(db, { hook: (i) => hook?.(i) })
  userId = await seedUser(db, encrypt('meta-token'), 'PNID-workers')
  h.userClient = createFakeSupabase(db, { userId })
  await db.query(
    `INSERT INTO message_templates (user_id, name, body_text, status) VALUES ($1, 'hello_world', 'Hi {{1}}', 'Approved')`,
    [userId],
  )
}, 60_000)

afterAll(async () => {
  await db?.close()
})

beforeEach(() => {
  hook = undefined
  h.redis.clear()
  metaSend.mockReset()
  vi.mocked(enqueueCampaign).mockClear()
})

describe('send success and inbox sync', () => {
  it('fans out, sends, links inbox rows and finalizes the broadcast', async () => {
    const { broadcastId } = await seedBroadcast(db, userId, phones(3))
    okSend()

    const result = await processCampaign(campaignJob(broadcastId))
    expect(result).toMatchObject({ enqueued: 3, skipped: 0 })
    expect((await broadcast(broadcastId)).status).toBe('sending')
    expect((await inbox(broadcastId)).map((m) => m.status)).toEqual(['sending', 'sending', 'sending'])

    await drain(broadcastId)

    expect(metaSend).toHaveBeenCalledTimes(3)
    const recs = await recipients(broadcastId)
    expect(recs.every((r) => r.status === 'sent' && r.whatsapp_message_id)).toBe(true)
    const msgs = await inbox(broadcastId)
    expect(msgs.every((m) => m.status === 'sent' && m.message_id)).toBe(true)
    expect(new Set(msgs.map((m) => m.message_id))).toEqual(new Set(recs.map((r) => r.whatsapp_message_id)))
    expect(await broadcast(broadcastId)).toMatchObject({ status: 'sent', sent_count: 3, failed_count: 0 })
  })

  it('a delivered webhook that arrives before the worker writes the wamid is not lost', async () => {
    const { broadcastId } = await seedBroadcast(db, userId, phones(1))
    metaSend.mockImplementation(async () => {
      const wamid = `wamid.RACE${++wamidSeq}`
      // Meta's webhook beats the worker's DB write.
      await processWebhook({
        entry: [{ id: 'W', changes: [{ field: 'messages', value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '1', phone_number_id: 'PNID-workers' },
          statuses: [{ id: wamid, status: 'delivered', timestamp: '1700000000', recipient_id: 'x' }],
        } }] }],
      })
      return { messageId: wamid } as never
    })

    await processCampaign(campaignJob(broadcastId))
    await drain(broadcastId)

    const [rec] = await recipients(broadcastId)
    expect(rec.status).toBe('delivered')
    const [msg] = await inbox(broadcastId)
    expect(msg.status).toBe('delivered')
    expect(await broadcast(broadcastId)).toMatchObject({ sent_count: 1, delivered_count: 1 })
  })
})

describe('failures and retries', () => {
  it('retryable error: stays pending and inbox stays sending until a later attempt succeeds', async () => {
    const { broadcastId } = await seedBroadcast(db, userId, phones(1))
    await processCampaign(campaignJob(broadcastId))
    const [data] = queuedFor(broadcastId)

    metaSend.mockRejectedValueOnce(new Error('(#131000) Something went wrong — HTTP 500'))
    await expect(processSend(sendJob(data, 0))).rejects.toThrow(/Something went wrong/)
    expect((await recipients(broadcastId))[0].status).toBe('pending')
    expect((await inbox(broadcastId))[0].status).toBe('sending')
    expect((await broadcast(broadcastId)).status).toBe('sending')

    okSend()
    await processSend(sendJob(data, 1))
    expect((await recipients(broadcastId))[0].status).toBe('sent')
    expect((await broadcast(broadcastId)).status).toBe('sent')
  })

  it('retryable error on the final attempt: recipient + inbox failed, broadcast finalized failed', async () => {
    const { broadcastId } = await seedBroadcast(db, userId, phones(1))
    await processCampaign(campaignJob(broadcastId))
    const [data] = queuedFor(broadcastId)
    metaSend.mockRejectedValue(new Error('network timeout'))

    await expect(processSend(sendJob(data, 0))).rejects.toThrow()
    await expect(processSend(sendJob(data, 1))).rejects.toThrow()
    await expect(processSend(sendJob(data, 2))).resolves.toMatchObject({ success: false })

    const [rec] = await recipients(broadcastId)
    expect(rec).toMatchObject({ status: 'failed', error_message: 'network timeout' })
    // Not sent → its inbox copy and the conversation created for it are gone.
    expect(await inbox(broadcastId)).toHaveLength(0)
    expect(await conversationsFor(broadcastId)).toHaveLength(0)
    expect(await broadcast(broadcastId)).toMatchObject({ status: 'failed', failed_count: 1 })
  })

  it('non-retryable error fails immediately without retrying', async () => {
    const { broadcastId } = await seedBroadcast(db, userId, phones(2))
    await processCampaign(campaignJob(broadcastId))
    metaSend
      .mockResolvedValueOnce({ messageId: `wamid.NR${++wamidSeq}` } as never)
      .mockRejectedValueOnce(new Error('(#132001) Template name does not exist in the translation'))

    await drain(broadcastId)

    expect(metaSend).toHaveBeenCalledTimes(2)
    const statuses = (await recipients(broadcastId)).map((r) => r.status).sort()
    expect(statuses).toEqual(['failed', 'sent'])
    expect(await broadcast(broadcastId)).toMatchObject({ status: 'sent', sent_count: 1, failed_count: 1 })
  })

  it('an invalid phone is failed at fan-out and never sent', async () => {
    const { broadcastId } = await seedBroadcast(db, userId, ['123'])
    const result = await processCampaign(campaignJob(broadcastId))
    expect(result).toMatchObject({ enqueued: 0, skipped: 1 })
    expect((await recipients(broadcastId))[0]).toMatchObject({ status: 'failed', error_message: 'Invalid phone number format' })
    expect(metaSend).not.toHaveBeenCalled()
  })
})

describe('save, then start', () => {
  function launch(id: string) {
    return launchRoute(new Request('http://x', { method: 'POST' }), { params: Promise.resolve({ id }) })
  }

  it('saving creates a draft with recipients and the chosen speed, and sends nothing', async () => {
    const [p1, p2] = phones(2)
    const ids: Array<{ id: string; phone: string }> = []
    for (const phone of [p1, p2]) {
      ids.push(await one<{ id: string; phone: string }>(
        db,
        'INSERT INTO contacts (user_id, phone, name) VALUES ($1, $2, $2) RETURNING id, phone',
        [userId, phone],
      ))
    }
    const res = await startRoute(new Request('http://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'saved', template_name: 'hello_world', template_language: 'en_US',
        template_variables: {}, audience_filter: { type: 'all' },
        contacts: ids, send_rate_per_sec: 60,
      }),
    }))
    const body = await res.json()
    expect(res.status).toBe(200)
    const bc = await one<{ status: string; send_rate_per_sec: number; total_recipients: number }>(
      db,
      'SELECT status, send_rate_per_sec, total_recipients FROM broadcasts WHERE id = $1',
      [body.broadcastId],
    )
    expect(bc).toEqual({ status: 'draft', send_rate_per_sec: 60, total_recipients: 2 })
    expect((await recipients(body.broadcastId)).map((r) => r.status)).toEqual(['pending', 'pending'])
    expect(vi.mocked(enqueueCampaign)).not.toHaveBeenCalled()
  })

  it('rejects a speed that is not offered', async () => {
    const res = await startRoute(new Request('http://x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'x', template_name: 'hello_world', contacts: [{ id: 'c', phone: '1' }], send_rate_per_sec: 500,
      }),
    }))
    expect(res.status).toBe(400)
  })

  it('Start queues a saved broadcast once; a second Start is refused', async () => {
    const { broadcastId } = await seedBroadcast(db, userId, phones(2), 'draft')

    const first = await launch(broadcastId)
    expect(first.status).toBe(200)
    expect((await broadcast(broadcastId)).status).toBe('queued')
    expect(vi.mocked(enqueueCampaign)).toHaveBeenCalledWith(broadcastId, userId, 0)

    const second = await launch(broadcastId)
    expect(second.status).toBe(409)
    expect(vi.mocked(enqueueCampaign)).toHaveBeenCalledTimes(1)

    okSend()
    await processCampaign(campaignJob(broadcastId))
    await drain(broadcastId)
    expect(await broadcast(broadcastId)).toMatchObject({ status: 'sent', sent_count: 2 })
  })

  it('Start schedules a saved broadcast whose time is still ahead', async () => {
    const { broadcastId } = await seedBroadcast(db, userId, phones(1), 'draft')
    await db.query(`UPDATE broadcasts SET scheduled_at = NOW() + interval '2 hours' WHERE id = $1`, [broadcastId])

    const res = await launch(broadcastId)
    expect(res.status).toBe(200)
    expect((await broadcast(broadcastId)).status).toBe('scheduled')
    const delay = vi.mocked(enqueueCampaign).mock.calls[0][2] as number
    expect(delay).toBeGreaterThan(7_000_000)
  })

  it('if the queue is down, the broadcast stays a draft so it can be started again', async () => {
    const { broadcastId } = await seedBroadcast(db, userId, phones(1), 'draft')
    vi.mocked(enqueueCampaign).mockRejectedValueOnce(new Error('ECONNREFUSED'))
    const res = await launch(broadcastId)
    expect(res.status).toBe(503)
    expect((await broadcast(broadcastId)).status).toBe('draft')
  })
})

describe('sending speed', () => {
  it.each([40, 60, 80])('releases exactly %i sends per second', async (rate) => {
    const { broadcastId } = await seedBroadcast(db, userId, phones(rate * 2))
    await db.query('UPDATE broadcasts SET send_rate_per_sec = $2 WHERE id = $1', [broadcastId, rate])

    await processCampaign(campaignJob(broadcastId))

    const delays = [...h.queue.values()]
      .filter((j) => (j.data as SendJobData).broadcastId === broadcastId)
      .map((j) => j.opts.delay ?? -1)
      .sort((a, b) => a - b)
    expect(delays).toHaveLength(rate * 2)
    expect(delays[0]).toBeGreaterThanOrEqual(0)
    // Job `rate` starts one second after job 0, job 2*rate-1 just under two.
    expect(delays[rate] - delays[0]).toBeGreaterThanOrEqual(995)
    expect(delays[rate] - delays[0]).toBeLessThanOrEqual(1005)
    const firstSecond = delays.filter((d) => d < delays[0] + 1000)
    expect(firstSecond).toHaveLength(rate)
  })
})

describe('delivery guard', () => {
  /** A past broadcast in which `phone` failed with `error`, `daysAgo` days ago. */
  async function pastFailure(phone: string, error: string, daysAgo: number) {
    const { broadcastId } = await seedBroadcast(db, userId, [phone], 'sent')
    await db.query(
      `UPDATE broadcast_recipients
          SET status = 'failed', error_message = $2, created_at = NOW() - make_interval(days => $3::int)
        WHERE broadcast_id = $1`,
      [broadcastId, error, daysAgo],
    )
  }

  it('never sends again to numbers Meta reported as undeliverable or capped, and sends the rest', async () => {
    const [notOnWa, capped, oldCap, otherError, fine] = phones(5)
    await pastFailure(notOnWa, '131026: Message undeliverable', 5)
    await pastFailure(capped, '131049: This message was not delivered to maintain healthy ecosystem engagement.', 1)
    await pastFailure(oldCap, '131049: This message was not delivered to maintain healthy ecosystem engagement.', 200)
    await pastFailure(otherError, 'network timeout', 1)

    // New contact rows for the same phones: matched by phone, not contact id.
    const { broadcastId } = await seedBroadcast(db, userId, [notOnWa, capped, oldCap, otherError, fine])
    okSend()
    const result = await processCampaign(campaignJob(broadcastId))
    expect(result).toMatchObject({ enqueued: 2, guarded: 3 })

    await drain(broadcastId)
    expect(metaSend).toHaveBeenCalledTimes(2)

    const byPhone = new Map(
      (await all<{ contact_phone: string; status: string; error_message: string | null }>(
        db,
        'SELECT contact_phone, status, error_message FROM broadcast_recipients WHERE broadcast_id = $1',
        [broadcastId],
      )).map((r) => [r.contact_phone, r]),
    )
    expect(byPhone.get(notOnWa)).toMatchObject({ status: 'failed' })
    expect(byPhone.get(notOnWa)?.error_message).toMatch(/^Skipped: number not on WhatsApp/)
    expect(byPhone.get(capped)).toMatchObject({ status: 'failed' })
    expect(byPhone.get(oldCap)).toMatchObject({ status: 'failed' })
    expect(byPhone.get(otherError)?.status).toBe('sent')
    expect(byPhone.get(fine)?.status).toBe('sent')
    // Skipped recipients show and count as failed.
    expect(await broadcast(broadcastId)).toMatchObject({ status: 'sent', sent_count: 2, failed_count: 3 })
  })

  it('marks many skipped recipients in a few bulk updates, not one per recipient', async () => {
    const list = phones(50)
    for (const p of list) await pastFailure(p, '131049: capped', 1)
    const { broadcastId } = await seedBroadcast(db, userId, list)

    let recipientUpdates = 0
    hook = ({ table, op }) => {
      if (table === 'broadcast_recipients' && op === 'update') recipientUpdates++
    }
    const result = await processCampaign(campaignJob(broadcastId))
    hook = undefined

    expect(result).toMatchObject({ enqueued: 0, guarded: 50 })
    expect(recipientUpdates).toBeLessThanOrEqual(2)
    expect((await recipients(broadcastId)).every((r) => r.status === 'failed')).toBe(true)
  })

  it('a broadcast where every recipient is skipped is finalized instead of stuck in sending', async () => {
    const [p] = phones(1)
    await pastFailure(p, '131026: Message undeliverable', 2)
    const { broadcastId } = await seedBroadcast(db, userId, [p])

    const result = await processCampaign(campaignJob(broadcastId))
    expect(result).toMatchObject({ enqueued: 0, guarded: 1 })
    expect(metaSend).not.toHaveBeenCalled()
    // Every recipient skipped → every recipient failed → broadcast failed.
    expect(await broadcast(broadcastId)).toMatchObject({ status: 'failed', failed_count: 1 })
  })
})

describe('restart and redelivery', () => {
  it('a send job redelivered after the worker restarted does not send twice', async () => {
    const { broadcastId } = await seedBroadcast(db, userId, phones(1))
    await processCampaign(campaignJob(broadcastId))
    const [data] = queuedFor(broadcastId)
    okSend()

    await processSend(sendJob(data, 0))
    // Stalled-job recovery hands the same job to a fresh worker.
    const again = await processSend(sendJob(data, 0))

    expect(again).toMatchObject({ success: false, skipped: 'sent' })
    expect(metaSend).toHaveBeenCalledTimes(1)
  })

  it('a campaign job re-run after a crash does not duplicate jobs or inbox rows', async () => {
    const { broadcastId } = await seedBroadcast(db, userId, phones(3))
    await processCampaign(campaignJob(broadcastId))
    await processCampaign(campaignJob(broadcastId)) // crash after addBulk → retried

    expect(queuedFor(broadcastId)).toHaveLength(3)
    expect(await inbox(broadcastId)).toHaveLength(3)

    okSend()
    await drain(broadcastId)
    expect(metaSend).toHaveBeenCalledTimes(3)
    expect((await broadcast(broadcastId)).status).toBe('sent')
  })
})

describe('template button parameters', () => {
  it('passes the dynamic URL button value to the send job, or fails the recipient when it is missing', async () => {
    await db.query(
      `INSERT INTO message_templates (user_id, name, language, body_text, status, buttons)
       VALUES ($1, 'url_btn_tpl', 'en_US', 'Hi {{1}} there friend', 'Approved',
               '[{"type":"URL","text":"START","url":"https://rebrand.ly/{{1}}"}]'::jsonb)`,
      [userId],
    )
    const a = await seedBroadcast(db, userId, phones(1))
    await db.query(
      `UPDATE broadcasts SET template_name = 'url_btn_tpl', template_variables = $2 WHERE id = $1`,
      [a.broadcastId, JSON.stringify({ '1': { type: 'static', value: 'Asha' }, button_0: { type: 'static', value: 'abc123' } })],
    )
    await processCampaign(campaignJob(a.broadcastId))
    const [job] = queuedFor(a.broadcastId)
    expect(job.params).toEqual(['Asha'])
    expect(job.buttonParams).toEqual([{ index: 0, subType: 'url', value: 'abc123' }])

    okSend()
    await processSend(sendJob(job))
    expect(metaSend.mock.calls[0][0]).toMatchObject({ buttonParams: [{ index: 0, subType: 'url', value: 'abc123' }] })

    const b = await seedBroadcast(db, userId, phones(1))
    await db.query(
      `UPDATE broadcasts SET template_name = 'url_btn_tpl', template_variables = $2 WHERE id = $1`,
      [b.broadcastId, JSON.stringify({ '1': { type: 'static', value: 'Asha' } })],
    )
    await processCampaign(campaignJob(b.broadcastId))
    expect(queuedFor(b.broadcastId)).toHaveLength(0)
    expect((await recipients(b.broadcastId))[0]).toMatchObject({
      status: 'failed',
      error_message: 'Missing value for Button “START” URL {{1}}',
    })
  })
})

describe('cancellation', () => {
  it('cancel during fan-out: nothing is sent, recipients cancelled, inbox rows removed', async () => {
    const { broadcastId } = await seedBroadcast(db, userId, phones(3))
    let cancelled = false
    hook = async ({ table, op }) => {
      // Cancel lands after recipients were loaded but before the inbox
      // rows are written and jobs enqueued.
      if (!cancelled && table === 'messages' && op === 'upsert') {
        cancelled = true
        const res = await cancelRoute(new Request('http://x', { method: 'POST' }), {
          params: Promise.resolve({ id: broadcastId }),
        })
        expect(res.status).toBe(200)
      }
    }

    await processCampaign(campaignJob(broadcastId))
    hook = undefined
    expect(cancelled).toBe(true)
    expect((await broadcast(broadcastId)).status).toBe('cancelled') // not flipped back to sending

    okSend()
    await drain(broadcastId)

    expect(metaSend).not.toHaveBeenCalled()
    expect((await recipients(broadcastId)).every((r) => r.status === 'cancelled')).toBe(true)
    expect(await inbox(broadcastId)).toHaveLength(0)
    expect(await conversationsFor(broadcastId)).toHaveLength(0)
    expect((await broadcast(broadcastId)).status).toBe('cancelled')
  })

  it('cancel mid-send keeps already-sent recipients and stops the rest', async () => {
    const { broadcastId } = await seedBroadcast(db, userId, phones(3))
    await processCampaign(campaignJob(broadcastId))
    okSend()
    const jobs = queuedFor(broadcastId)
    await processSend(sendJob(jobs[0]))

    const res = await cancelRoute(new Request('http://x', { method: 'POST' }), {
      params: Promise.resolve({ id: broadcastId }),
    })
    expect(res.status).toBe(200)
    await processSend(sendJob(jobs[1]))
    await processSend(sendJob(jobs[2]))

    expect(metaSend).toHaveBeenCalledTimes(1)
    const statuses = (await recipients(broadcastId)).map((r) => r.status).sort()
    expect(statuses).toEqual(['cancelled', 'cancelled', 'sent'])
    expect(await broadcast(broadcastId)).toMatchObject({ status: 'cancelled', sent_count: 1 })
    // Only the message that was actually sent stays in the inbox.
    expect((await inbox(broadcastId)).map((m) => m.status)).toEqual(['sent'])
  })
})

describe('inbox only shows broadcast messages that were sent', () => {
  function failedStatus(wamid: string, code: number, title: string) {
    return {
      entry: [{ id: 'W', changes: [{ field: 'messages', value: {
        messaging_product: 'whatsapp',
        metadata: { display_phone_number: '1', phone_number_id: 'PNID-workers' },
        statuses: [{ id: wamid, status: 'failed', timestamp: '1700000000', recipient_id: 'x', errors: [{ code, title }] }],
      } }] }],
    }
  }

  it('a later Meta failure (131049) removes the inbox copy and the conversation made for it', async () => {
    const { broadcastId } = await seedBroadcast(db, userId, phones(2))
    okSend()
    await processCampaign(campaignJob(broadcastId))
    await drain(broadcastId)
    const [failing, ok] = await recipients(broadcastId)

    await processWebhook(failedStatus(failing.whatsapp_message_id!, 131049, 'Healthy ecosystem engagement'))

    const left = await inbox(broadcastId)
    expect(left.map((m) => m.message_id)).toEqual([ok.whatsapp_message_id])
    expect(await conversationsFor(broadcastId)).toHaveLength(1)
    expect((await recipients(broadcastId)).find((r) => r.id === failing.id)?.status).toBe('failed')
  })

  it('keeps an existing conversation and restores its preview to the previous message', async () => {
    const [phone] = phones(1)
    const { broadcastId } = await seedBroadcast(db, userId, [phone])
    const contact = await one<{ id: string }>(db, 'SELECT id FROM contacts WHERE phone = $1', [phone])
    const conv = await one<{ id: string }>(
      db,
      `INSERT INTO conversations (user_id, contact_id, status, last_message_text, last_message_at)
       VALUES ($1, $2, 'open', 'hello from customer', NOW() - interval '1 hour') RETURNING id`,
      [userId, contact.id],
    )
    await db.query(
      `INSERT INTO messages (conversation_id, sender_type, content_type, content_text, status, created_at)
       VALUES ($1, 'customer', 'text', 'hello from customer', 'delivered', NOW() - interval '1 hour')`,
      [conv.id],
    )

    okSend()
    await processCampaign(campaignJob(broadcastId))
    await drain(broadcastId)
    const [rec] = await recipients(broadcastId)
    await processWebhook(failedStatus(rec.whatsapp_message_id!, 131026, 'Message undeliverable'))

    expect(await inbox(broadcastId)).toHaveLength(0)
    const after = await one<{ last_message_text: string }>(
      db,
      'SELECT last_message_text FROM conversations WHERE id = $1',
      [conv.id],
    )
    expect(after.last_message_text).toBe('hello from customer')
  })

  it('a failed message typed by an agent (not a broadcast) stays in the inbox', async () => {
    const [phone] = phones(1)
    const contact = await one<{ id: string }>(
      db,
      `INSERT INTO contacts (user_id, phone, name) VALUES ($1, $2, $2) RETURNING id`,
      [userId, phone],
    )
    const conv = await one<{ id: string }>(
      db,
      `INSERT INTO conversations (user_id, contact_id, status) VALUES ($1, $2, 'open') RETURNING id`,
      [userId, contact.id],
    )
    await db.query(
      `INSERT INTO messages (conversation_id, sender_type, content_type, content_text, status, message_id)
       VALUES ($1, 'agent', 'text', 'typed reply', 'sent', 'wamid.AGENT1')`,
      [conv.id],
    )

    await processWebhook(failedStatus('wamid.AGENT1', 131026, 'Message undeliverable'))

    const msg = await one<{ status: string }>(db, `SELECT status FROM messages WHERE message_id = 'wamid.AGENT1'`)
    expect(msg.status).toBe('failed')
  })
})

describe('concurrency', () => {
  it('two campaigns for the same user run concurrently without cross-talk', async () => {
    const a = await seedBroadcast(db, userId, phones(4))
    const b = await seedBroadcast(db, userId, phones(3))
    okSend()

    await Promise.all([processCampaign(campaignJob(a.broadcastId)), processCampaign(campaignJob(b.broadcastId))])
    const jobs = [...queuedFor(a.broadcastId), ...queuedFor(b.broadcastId)]
    // Interleave all sends.
    await Promise.all(jobs.map((d) => processSend(sendJob(d))))

    expect(metaSend).toHaveBeenCalledTimes(7)
    expect(await broadcast(a.broadcastId)).toMatchObject({ status: 'sent', sent_count: 4 })
    expect(await broadcast(b.broadcastId)).toMatchObject({ status: 'sent', sent_count: 3 })
    expect(await inbox(a.broadcastId)).toHaveLength(4)
    expect(await inbox(b.broadcastId)).toHaveLength(3)
  })
})
