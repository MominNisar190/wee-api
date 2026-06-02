/**
 * Adaptive rate controller for broadcast sending.
 *
 * Tracks per-broadcast health metrics (fail rate, delivery rate) and
 * returns the appropriate delay + concurrency for the next send window.
 *
 * All state is stored in Redis so multiple workers share the same view.
 */
import type IORedis from 'ioredis'

export interface RateState {
  sentWindow: number      // messages sent in the current window
  failedWindow: number    // failures in the current window
  concurrency: number     // current active concurrency target
  paused: boolean         // true if the campaign is temporarily paused
  pauseUntil: number      // epoch ms — resume after this time
  windowStart: number     // epoch ms — when the current window started
}

const WINDOW_MS = 60_000          // 1-minute rolling window
const DEFAULT_CONCURRENCY = 10    // start at 10 concurrent sends
const MIN_CONCURRENCY = 3
const MAX_CONCURRENCY = 20        // cap at 20 for safety
const FAIL_RATE_PAUSE_THRESHOLD = 0.20   // 20% fail rate → pause
const FAIL_RATE_REDUCE_THRESHOLD = 0.08  // 8% fail rate → reduce concurrency
const PAUSE_DURATION_MS = 25_000         // 25s cooldown on spike

function key(broadcastId: string) {
  return `bcast:rate:${broadcastId}`
}

export async function getRateState(
  redis: IORedis,
  broadcastId: string,
): Promise<RateState> {
  const raw = await redis.get(key(broadcastId))
  if (raw) return JSON.parse(raw) as RateState
  return {
    sentWindow: 0,
    failedWindow: 0,
    concurrency: DEFAULT_CONCURRENCY,
    paused: false,
    pauseUntil: 0,
    windowStart: Date.now(),
  }
}

export async function saveRateState(
  redis: IORedis,
  broadcastId: string,
  state: RateState,
): Promise<void> {
  await redis.set(key(broadcastId), JSON.stringify(state), 'EX', 3600)
}

/**
 * Record a send result and return the updated state + recommended delay.
 * Call this after every individual send attempt.
 */
export async function recordSendResult(
  redis: IORedis,
  broadcastId: string,
  success: boolean,
): Promise<{ state: RateState; delayMs: number }> {
  const state = await getRateState(redis, broadcastId)
  const now = Date.now()

  // Roll the window if it's expired
  if (now - state.windowStart > WINDOW_MS) {
    state.sentWindow = 0
    state.failedWindow = 0
    state.windowStart = now
  }

  state.sentWindow++
  if (!success) state.failedWindow++

  const failRate =
    state.sentWindow > 5 ? state.failedWindow / state.sentWindow : 0

  // Adaptive concurrency + pause logic
  if (failRate >= FAIL_RATE_PAUSE_THRESHOLD) {
    state.paused = true
    state.pauseUntil = now + PAUSE_DURATION_MS
    state.concurrency = MIN_CONCURRENCY
    console.warn(`[adaptive-rate] Broadcast ${broadcastId} PAUSED — fail rate ${(failRate * 100).toFixed(1)}%`)
  } else if (failRate >= FAIL_RATE_REDUCE_THRESHOLD) {
    state.concurrency = Math.max(MIN_CONCURRENCY, state.concurrency - 2)
    state.paused = false
    console.warn(`[adaptive-rate] Broadcast ${broadcastId} SLOWING — fail rate ${(failRate * 100).toFixed(1)}%, concurrency → ${state.concurrency}`)
  } else if (failRate < 0.03 && state.sentWindow > 10) {
    // Healthy — ramp up every 10 successful messages
    if (state.sentWindow % 10 === 0) {
      state.concurrency = Math.min(MAX_CONCURRENCY, state.concurrency + 1)
    }
    state.paused = false
  }

  // Unblock if pause window has expired
  if (state.paused && now >= state.pauseUntil) {
    state.paused = false
    state.concurrency = MIN_CONCURRENCY // restart conservatively
    console.log(`[adaptive-rate] Broadcast ${broadcastId} RESUMED after cooldown`)
  }

  await saveRateState(redis, broadcastId, state)

  // Compute delay — randomized micro-burst pattern
  const delayMs = computeDelay(state, state.sentWindow)
  return { state, delayMs }
}

/**
 * Human-like micro-burst delay schedule.
 * Target: 15–30 messages/sec across 3 workers.
 * Each worker handles ~5–10/sec → 3 workers = 15–30/sec total.
 *
 * Burst pattern (per worker, per message):
 *   Phase 1 — warm-up  (first 30 msgs):  30–80ms   → ~15–20/sec
 *   Phase 2 — cruise   (next 50 msgs):   50–120ms  → ~10–15/sec
 *   Phase 3 — cooldown (next 20 msgs):   200–500ms → ~3–5/sec
 *   Periodic long pause every 250–400 msgs: 8–18 sec
 *
 * With 3 staggered workers the aggregate is 15–30/sec while each
 * individual worker looks like a human typing at a moderate pace.
 */
function computeDelay(state: RateState, sent: number): number {
  if (state.paused) return PAUSE_DURATION_MS

  const rand = (min: number, max: number) =>
    Math.floor(Math.random() * (max - min + 1)) + min

  // Periodic long cooldown every 250–400 messages (account safety)
  const cooldownEvery = rand(250, 400)
  if (sent > 0 && sent % cooldownEvery === 0) {
    return rand(8_000, 18_000) // 8–18 seconds
  }

  // Micro-burst cycle: 100-message rolling window
  const burstPos = sent % rand(90, 110)

  if (burstPos < 30) {
    // Phase 1 — warm-up burst: fast
    return rand(30, 80)
  }
  if (burstPos < 80) {
    // Phase 2 — cruise: moderate
    return rand(50, 120)
  }
  // Phase 3 — mini cooldown before next burst
  return rand(200, 500)
}

/**
 * Returns the delay before the next send, respecting pause state.
 * Workers call this before each individual send.
 */
export async function getNextSendDelay(
  redis: IORedis,
  broadcastId: string,
): Promise<number> {
  const state = await getRateState(redis, broadcastId)
  const now = Date.now()
  if (state.paused && now < state.pauseUntil) {
    return state.pauseUntil - now
  }
  return 0
}
