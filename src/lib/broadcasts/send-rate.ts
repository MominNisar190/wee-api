/**
 * Broadcast send speed.
 *
 * The user picks one of SEND_RATES when saving a broadcast. The campaign
 * worker then gives every send job a fixed start time, evenly spaced at
 * 1000 / rate ms (80/sec → one message every 12.5 ms), so the queue
 * releases exactly `rate` messages per second.
 *
 * 80/sec is Meta's default Cloud API throughput per phone number, so the
 * options stay at or below it.
 */

export const SEND_RATES = [40, 60, 80] as const
export type SendRate = (typeof SEND_RATES)[number]
export const DEFAULT_SEND_RATE: SendRate = 40

/** Hard bounds the worker accepts (matches the DB CHECK in migration 023). */
const MIN_RATE = 1
const MAX_RATE = 1000

export function isSendRate(value: unknown): value is SendRate {
  return (SEND_RATES as readonly unknown[]).includes(value)
}

/** Rate stored on a broadcast row, or the default when missing/invalid. */
export function normalizeSendRate(value: unknown): number {
  const n = typeof value === 'string' ? Number(value) : value
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_RATE && n <= MAX_RATE
    ? n
    : DEFAULT_SEND_RATE
}

/** Milliseconds after the broadcast start at which job `index` may run. */
export function sendOffsetMs(index: number, rate: number): number {
  return Math.floor((index * 1000) / rate)
}

/** Seconds needed to send `count` messages at `rate` per second. */
export function estimateSeconds(count: number, rate: number): number {
  return count > 0 ? Math.ceil(count / rate) : 0
}

/** "45 sec", "3 min 20 sec", "1 hr 5 min". */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds))
  if (s < 60) return `${s} sec`
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (h > 0) return m > 0 ? `${h} hr ${m} min` : `${h} hr`
  return sec > 0 ? `${m} min ${sec} sec` : `${m} min`
}

/**
 * Measured speed from recipients' sent_at times: messages per second
 * between the first and the last send. Null until there are two sends.
 */
export function measuredRate(sentAt: Array<string | null | undefined>): number | null {
  const times = sentAt
    .map((t) => (t ? Date.parse(t) : NaN))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b)
  if (times.length < 2) return null
  const spanSec = (times[times.length - 1] - times[0]) / 1000
  if (spanSec <= 0) return null
  return (times.length - 1) / spanSec
}
