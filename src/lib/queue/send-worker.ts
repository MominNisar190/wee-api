/**
 * Send worker — consumes individual recipient send jobs.
 *
 * Retry contract (matches BullMQ `attempts: 3` in broadcast-queue.ts):
 *   - Retryable Meta API errors: processSend THROWS → BullMQ reschedules.
 *   - Non-retryable errors (recipient not allowed, template not found, invalid
 *     parameter): processSend returns normally after writing `failed` to DB.
 *   - Recipient DB status is only written to `failed` on the last attempt or
 *     for non-retryable errors, so aggregate counts are not polluted during
 *     the retry window.
 *
 * recordSendResult is called EXACTLY ONCE per job execution:
 *   - On success:            recordSendResult(true)
 *   - On non-retryable fail: recordSendResult(false)  then return
 *   - On retryable fail:     recordSendResult(false)  then throw
 *   The old code had a double-call bug on the failure path.
 *
 * Phone variant exhaustion:
 *   If ALL phone variants fail with isRecipientNotAllowedError, the
 *   aggregate result is non-retryable — no variant will ever work.
 */
import { Worker, type Job } from 'bullmq'
import { createClient } from '@supabase/supabase-js'
import { getRedis, getBullMQConnection } from './redis'
import { type SendJobData } from './broadcast-queue'
import { decrypt } from '@/lib/whatsapp/encryption'
import { sendTemplateMessage } from '@/lib/whatsapp/meta-api'
import {
  phoneVariants,
  isRecipientNotAllowedError,
} from '@/lib/whatsapp/phone-utils'
import {
  recordSendResult,
  getNextSendDelay,
} from './adaptive-rate'

function supabaseAdmin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  )
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function rand(min: number, max: number) {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

/**
 * Decide whether a Meta API error is worth retrying.
 *
 * Non-retryable (data/config issues — retrying wastes Meta quota):
 *   - Recipient not in allowed list
 *   - Template not approved / not found
 *   - Invalid parameter
 *   - Not a valid WhatsApp account
 *
 * Retryable (transient infrastructure issues):
 *   - Network timeouts
 *   - 5xx errors from Meta
 *   - 429 rate limit
 *   - Unknown errors
 */
export function isRetryableError(msg: string): boolean {
  const lower = msg.toLowerCase()
  if (isRecipientNotAllowedError(msg)) return false
  if (lower.includes('template name does not exist')) return false
  if (lower.includes('template not found')) return false
  if (lower.includes('invalid parameter')) return false
  if (lower.includes('not a valid whatsapp')) return false
  return true
}

async function processSend(job: Job<SendJobData>) {
  const {
    broadcastId,
    recipientId,
    phone,
    params,
    templateName,
    templateLanguage,
    userId,
    headerMediaUrl,
    headerMediaType,
  } = job.data

  const db = supabaseAdmin()
  const redis = getRedis()

  // Respect adaptive pause before sending
  // Check both per-broadcast and per-user (phone-number-level) rate state
  const pauseDelay = await getNextSendDelay(redis, broadcastId)
  const userPauseDelay = await getNextSendDelay(redis, `user:${userId}`)
  const effectivePause = Math.max(pauseDelay, userPauseDelay)
  if (effectivePause > 0) {
    await sleep(effectivePause)
  }

  // Load WhatsApp config (cached in Redis for 60s to avoid N+1 DB reads)
  const configCacheKey = `bcast:config:${userId}`
  let config: { phone_number_id: string; access_token: string } | null = null

  const cached = await redis.get(configCacheKey)
  if (cached) {
    config = JSON.parse(cached)
  } else {
    const { data, error } = await db
      .from('whatsapp_config')
      .select('phone_number_id, access_token')
      .eq('user_id', userId)
      .single()
    if (error || !data) throw new Error('WhatsApp config not found')
    config = data
    await redis.set(configCacheKey, JSON.stringify(config), 'EX', 60)
  }

  const accessToken = decrypt(config!.access_token)
  const phoneNumberId = config!.phone_number_id

  // ── Attempt send across phone variants ────────────────────────────────────
  const variants = phoneVariants(phone)
  let sentMessageId: string | null = null
  let lastError: string | null = null
  // Track whether every failure was a "recipient not allowed" error.
  // If ALL variants fail with that error, the number simply cannot receive
  // messages — it is non-retryable regardless of isRetryableError().
  let allVariantsNotAllowed = variants.length > 0
  let isNonRetryable = false

  for (const variant of variants) {
    try {
      const result = await sendTemplateMessage({
        phoneNumberId,
        accessToken,
        to: variant,
        templateName,
        language: templateLanguage,
        params,
        headerMedia:
          headerMediaUrl && headerMediaType
            ? { type: headerMediaType, url: headerMediaUrl }
            : undefined,
      })
      sentMessageId = result.messageId
      lastError = null
      allVariantsNotAllowed = false
      break
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      lastError = msg
      if (isRecipientNotAllowedError(msg)) {
        // This variant wasn't allowed — try the next format
        // allVariantsNotAllowed stays true until a variant succeeds or a
        // non-"not-allowed" error fires
        continue
      }
      // Any other error: stop trying variants
      allVariantsNotAllowed = false
      isNonRetryable = !isRetryableError(msg)
      break
    }
  }

  // If every variant failed with "not allowed", treat as non-retryable
  if (!sentMessageId && allVariantsNotAllowed) {
    isNonRetryable = true
  }

  const success = !!sentMessageId

  // ── DB write: status AFTER confirmed send result ───────────────────────────
  if (success) {
    await db
      .from('broadcast_recipients')
      .update({
        status: 'sent',
        sent_at: new Date().toISOString(),
        whatsapp_message_id: sentMessageId,
        error_message: null,
      })
      .eq('id', recipientId)
  } else {
    // Write `failed` only on the last BullMQ attempt or for non-retryable errors.
    // On intermediate retryable attempts, leave the recipient as `pending` so
    // aggregate counts (via the DB trigger) are not prematurely incremented.
    //
    // job.attemptsMade is incremented before the processor runs:
    //   first execution  → attemptsMade = 1
    //   second execution → attemptsMade = 2
    //   third execution  → attemptsMade = 3  (= maxAttempts → last)
    const maxAttempts = job.opts?.attempts ?? 3
    const isLastAttempt = job.attemptsMade >= maxAttempts || isNonRetryable

    if (isLastAttempt) {
      await db
        .from('broadcast_recipients')
        .update({
          status: 'failed',
          error_message: lastError ?? 'Unknown error',
        })
        .eq('id', recipientId)
    } else {
      console.warn(
        `[send-worker] Recipient ${recipientId} attempt ${job.attemptsMade}/${maxAttempts} failed: ${lastError} — will retry`,
      )
    }
  }

  // ── Adaptive rate: record result EXACTLY ONCE ─────────────────────────────
  // Record against both the broadcast-level and user-level (phone-number-level)
  // rate state so concurrent campaigns share the same send rate budget.
  const { state, delayMs } = await recordSendResult(redis, broadcastId, success)
  await recordSendResult(redis, `user:${userId}`, success)

  if (!success) {
    if (state.paused) {
      console.warn(
        `[send-worker] Broadcast ${broadcastId} paused due to error spike.`,
      )
    }
    // Throw for retryable errors AFTER recording the rate result
    if (!isNonRetryable) {
      throw new Error(lastError ?? 'Send failed — will retry')
    }
    // Non-retryable: return normally (job is done, no retry needed)
    return { success: false, phone, messageId: null }
  }

  // ── Success path: apply delay and check for broadcast finalization ─────────
  if (state.paused) {
    console.warn(
      `[send-worker] Broadcast ${broadcastId} paused due to error spike. Resuming in ${Math.round(delayMs / 1000)}s`,
    )
  }

  if (delayMs > 0) {
    await sleep(delayMs)
  }

  // Finalize broadcast status when all recipients are done.
  // Use DB count (not Redis) to avoid the concurrent-worker race.
  // The `.in('status', ['sending', 'queued'])` guard on the UPDATE means
  // the first worker to reach pendingCount=0 wins; others are no-ops.
  const { count: pendingCount } = await db
    .from('broadcast_recipients')
    .select('id', { count: 'exact', head: true })
    .eq('broadcast_id', broadcastId)
    .eq('status', 'pending')

  if ((pendingCount ?? 1) === 0) {
    await db.rpc('recompute_broadcast_counts', { bid: broadcastId })

    const { data: stats } = await db
      .from('broadcasts')
      .select('total_recipients, sent_count, failed_count')
      .eq('id', broadcastId)
      .single()

    if (stats) {
      const finalStatus =
        stats.failed_count === stats.total_recipients ? 'failed' : 'sent'
      await db
        .from('broadcasts')
        .update({ status: finalStatus })
        .eq('id', broadcastId)
        .in('status', ['sending', 'queued'])
    }
  }

  return { success: true, phone, messageId: sentMessageId }
}

/**
 * Start N send workers with staggered initialization.
 */
export async function startSendWorkers(count = 3) {
  const workers: Worker<SendJobData>[] = []

  for (let i = 0; i < count; i++) {
    const delay = i === 0 ? 0 : i === 1 ? rand(100, 300) : rand(300, 700) * i
    await sleep(delay)

    const worker = new Worker<SendJobData>('broadcast-send', processSend, {
      connection: getBullMQConnection(),
      concurrency: 10,
      limiter: { max: 100, duration: 1000 },
    })

    worker.on('failed', (job, err) => {
      console.error(
        `[send-worker-${i + 1}] Job ${job?.id} failed (attempt ${job?.attemptsMade ?? '?'}):`,
        err.message,
      )
    })

    worker.on('completed', (job) => {
      if (process.env.NODE_ENV !== 'production') {
        console.log(`[send-worker-${i + 1}] Job ${job.id} completed`)
      }
    })

    workers.push(worker)
    console.log(`[send-worker-${i + 1}] Started (delay: ${delay}ms)`)
  }

  return workers
}
