/**
 * BullMQ attempt-count helpers.
 *
 * Verified against bullmq 5.77.6 (node_modules/bullmq/dist/cjs/classes/job.js):
 *   - `job.attemptsMade` is incremented AFTER the processor finishes
 *     (moveToCompleted / moveToFailed both do `this.attemptsMade += 1`
 *     after the Redis script runs).
 *   - A failed job is retried only while `attemptsMade + 1 < opts.attempts`
 *     (shouldRetryJob).
 *   - When `opts.attempts` is unset, no retry happens (attempts = 1).
 *
 * Consequences:
 *   Inside a processor, attemptsMade is 0 on the first run, 1 on the
 *   second, ... and the final run is the one where attemptsMade + 1 >= attempts.
 *   Inside a Worker 'failed' event, attemptsMade already counts the attempt
 *   that just failed, so the job is permanently failed when
 *   attemptsMade >= attempts.
 */

function normalizeMax(maxAttempts: number | undefined): number {
  if (!maxAttempts || !Number.isFinite(maxAttempts) || maxAttempts < 1) return 1
  return Math.floor(maxAttempts)
}

/** Call from inside a processor: is this run the last one BullMQ will make? */
export function isFinalAttemptInProcessor(
  attemptsMade: number,
  maxAttempts: number | undefined,
): boolean {
  return attemptsMade + 1 >= normalizeMax(maxAttempts)
}

/** Call from a Worker 'failed' event: has the job exhausted all retries? */
export function isFinalAttemptInFailedEvent(
  attemptsMade: number,
  maxAttempts: number | undefined,
): boolean {
  return attemptsMade >= normalizeMax(maxAttempts)
}
