import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  parseScheduledAt,
  isCancellable,
  MIN_SCHEDULE_LEAD_MS,
  MAX_SCHEDULE_LEAD_MS,
} from './schedule'

const NOW = new Date('2026-12-20T10:00:00.000Z')
const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString()

describe('parseScheduledAt', () => {
  it('treats missing / null / empty as send-now', () => {
    for (const v of [undefined, null, '']) {
      expect(parseScheduledAt(v, NOW)).toEqual({ ok: true, scheduled: false })
    }
  })

  it('accepts a time 1 hour ahead and returns the delay', () => {
    const r = parseScheduledAt(at(3_600_000), NOW)
    expect(r).toMatchObject({ ok: true, scheduled: true, delayMs: 3_600_000 })
  })

  it('accepts exactly the minimum and maximum lead times', () => {
    expect(parseScheduledAt(at(MIN_SCHEDULE_LEAD_MS), NOW).ok).toBe(true)
    expect(parseScheduledAt(at(MAX_SCHEDULE_LEAD_MS), NOW).ok).toBe(true)
  })

  it('rejects past times and times under 1 minute ahead', () => {
    expect(parseScheduledAt(at(-1_000), NOW).ok).toBe(false)
    expect(parseScheduledAt(at(MIN_SCHEDULE_LEAD_MS - 1), NOW).ok).toBe(false)
  })

  it('rejects times more than 30 days ahead', () => {
    expect(parseScheduledAt(at(MAX_SCHEDULE_LEAD_MS + 1), NOW).ok).toBe(false)
  })

  it('rejects non-strings and unparseable strings', () => {
    expect(parseScheduledAt(1234567890, NOW).ok).toBe(false)
    expect(parseScheduledAt('next tuesday', NOW).ok).toBe(false)
  })
})

describe('isCancellable', () => {
  it('allows queued, scheduled, sending, paused', () => {
    for (const s of ['queued', 'scheduled', 'sending', 'paused']) expect(isCancellable(s)).toBe(true)
  })
  it('refuses finished or draft broadcasts', () => {
    for (const s of ['draft', 'sent', 'failed', 'archived', 'cancelled']) expect(isCancellable(s)).toBe(false)
  })
})

// ── Source-level guards: cancellation must hold even if Redis is down ─────────

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')

describe('cancellation guards in code', () => {
  it('cancel route authenticates and scopes every broadcast query to the caller', () => {
    const src = read('src/app/api/broadcasts/[id]/cancel/route.ts')
    expect(src).toContain('supabase.auth.getUser()')
    expect((src.match(/\.eq\('user_id', user\.id\)/g) ?? []).length).toBeGreaterThanOrEqual(2)
    // Uses the session client (RLS applies), not the service role.
    expect(src).not.toContain('SUPABASE_SERVICE_ROLE_KEY')
  })

  it('cancel route only cancels pending recipients', () => {
    const src = read('src/app/api/broadcasts/[id]/cancel/route.ts')
    expect(src).toMatch(/update\(\{ status: 'cancelled'[\s\S]*?\.eq\('status', 'pending'\)/)
  })

  it('send worker skips any recipient that is no longer pending, before sending', () => {
    const src = read('src/lib/queue/send-worker.ts')
    const body = src.slice(src.indexOf('async function processSend'))
    const guardAt = body.indexOf("recipientRow.status !== 'pending'")
    const sendAt = body.indexOf('await sendTemplateMessage(')
    expect(guardAt).toBeGreaterThan(-1)
    expect(guardAt).toBeLessThan(sendAt)
  })

  it('campaign worker skips broadcasts that are not runnable', () => {
    const src = read('src/lib/queue/campaign-worker.ts')
    expect(src).toMatch(/\['queued', 'scheduled', 'sending'\]\.includes\(broadcast\.status\)/)
  })

  it('campaign worker does not overwrite a cancel when setting sending', () => {
    const src = read('src/lib/queue/campaign-worker.ts')
    expect(src).toMatch(/update\(\{ status: 'sending' \}\)[\s\S]{0,80}\.in\('status', \['queued', 'scheduled'\]\)/)
  })

  it('start route validates the schedule and saves without enqueueing', () => {
    const src = read('src/app/api/broadcasts/start/route.ts')
    expect(src).toContain('parseScheduledAt(scheduled_at)')
    expect(src).not.toContain('enqueueCampaign')
  })

  it('launch route enqueues scheduled broadcasts with a delay', () => {
    const src = read('src/app/api/broadcasts/[id]/launch/route.ts')
    expect(src).toContain('parseScheduledAt(broadcast.scheduled_at)')
    expect(src).toMatch(/enqueueCampaign\(broadcastId, user\.id, delayMs\)/)
  })
})
