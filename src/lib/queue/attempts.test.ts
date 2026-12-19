import { describe, it, expect } from 'vitest'
import { isFinalAttemptInProcessor, isFinalAttemptInFailedEvent } from './attempts'

describe('isFinalAttemptInProcessor (attemptsMade counts PRIOR attempts)', () => {
  it('attempts=3: runs with attemptsMade 0,1 are not final; 2 is final', () => {
    expect([0, 1, 2].map((n) => isFinalAttemptInProcessor(n, 3))).toEqual([false, false, true])
  })
  it('attempts unset behaves as 1 (no retries)', () => {
    expect(isFinalAttemptInProcessor(0, undefined)).toBe(true)
  })
  it('invalid attempts values behave as 1', () => {
    expect(isFinalAttemptInProcessor(0, 0)).toBe(true)
    expect(isFinalAttemptInProcessor(0, -5)).toBe(true)
    expect(isFinalAttemptInProcessor(0, Number.NaN)).toBe(true)
  })
})

describe('isFinalAttemptInFailedEvent (attemptsMade includes the failed attempt)', () => {
  it('attempts=3: events after attempts 1,2 retry; after attempt 3 the job is dead', () => {
    expect([1, 2, 3].map((n) => isFinalAttemptInFailedEvent(n, 3))).toEqual([false, false, true])
  })
  it('attempts unset: first failure is final', () => {
    expect(isFinalAttemptInFailedEvent(1, undefined)).toBe(true)
  })
})

describe('campaign-worker failed handler only marks broadcast failed on final attempt', () => {
  it('guards the status update with isFinalAttemptInFailedEvent', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const src = readFileSync(resolve(process.cwd(), 'src/lib/queue/campaign-worker.ts'), 'utf8')
    const handler = src.slice(src.indexOf("worker.on('failed'"))
    const guardAt = handler.indexOf('if (!final) return')
    const updateAt = handler.indexOf(".update({ status: 'failed' })")
    expect(guardAt).toBeGreaterThan(-1)
    expect(guardAt).toBeLessThan(updateAt)
  })

  it('writes the inbox before enqueueing send jobs (no send-before-inbox race)', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const src = readFileSync(resolve(process.cwd(), 'src/lib/queue/campaign-worker.ts'), 'utf8')
    const body = src.slice(src.indexOf('async function processCampaign'))
    const inboxAt = body.indexOf('await bulkWriteInbox(')
    const enqueueAt = body.indexOf('sendQueue.addBulk(')
    expect(inboxAt).toBeGreaterThan(-1)
    expect(inboxAt).toBeLessThan(enqueueAt)
  })
})
