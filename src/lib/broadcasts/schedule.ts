/**
 * Validation for broadcast scheduling.
 *
 * A broadcast is either sent now (no scheduled_at) or scheduled for a
 * future time. Scheduled broadcasts become a BullMQ delayed job, which
 * Redis keeps across worker restarts.
 */

/** Anything closer than this is treated as "send now". */
export const MIN_SCHEDULE_LEAD_MS = 60_000 // 1 minute
/** Upper bound so a typo (wrong year) can't park a job for years. */
export const MAX_SCHEDULE_LEAD_MS = 30 * 24 * 60 * 60 * 1000 // 30 days

export type ScheduleResult =
  | { ok: true; scheduled: false }
  | { ok: true; scheduled: true; at: Date; delayMs: number }
  | { ok: false; error: string }

export function parseScheduledAt(input: unknown, now: Date = new Date()): ScheduleResult {
  if (input === undefined || input === null || input === '') {
    return { ok: true, scheduled: false }
  }
  if (typeof input !== 'string') {
    return { ok: false, error: 'scheduled_at must be an ISO 8601 date string' }
  }
  const at = new Date(input)
  if (Number.isNaN(at.getTime())) {
    return { ok: false, error: 'scheduled_at is not a valid date' }
  }
  const delayMs = at.getTime() - now.getTime()
  if (delayMs < MIN_SCHEDULE_LEAD_MS) {
    return { ok: false, error: 'scheduled_at must be at least 1 minute in the future' }
  }
  if (delayMs > MAX_SCHEDULE_LEAD_MS) {
    return { ok: false, error: 'scheduled_at cannot be more than 30 days ahead' }
  }
  return { ok: true, scheduled: true, at, delayMs }
}

/** Broadcast statuses from which the owner may cancel. */
export const CANCELLABLE_STATUSES = ['queued', 'scheduled', 'sending', 'paused'] as const

export function isCancellable(status: string): boolean {
  return (CANCELLABLE_STATUSES as readonly string[]).includes(status)
}
