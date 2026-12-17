/**
 * Send worker — consumes individual recipient send jobs.
 *
 * Retry contract (matches BullMQ `attempts: 3` in broadcast-queue.ts):
 *   - If the Meta API send call fails with a retryable error, `processSend`
 *     throws so BullMQ will reschedule the job with exponential back-off.
 *   - Recipient status in the DB is only written to `failed` after ALL
 *     BullMQ attempts are exhausted (`job.attemptsMade >= job.opts.attempts`).
 *     This prevents premature `failed` counts from polluting broadcast stats
 *     during the retry window.
 *   - Non-retryable errors (recipient not in allowed list, template rejected)
 *     are written as `failed` immediately — retrying them wastes quota.
 *
 * Message-status ordering:
 *   Status is always written AFTER the actual Meta API call returns. The DB
 *   is never updated optimistically before the send succeeds.
 *
 * Features:
 *   - Staggered worker startup
 *   - Adaptive rate control via Redis-backed state
 *   - Phone variant retry on "not in allowed list" errors
 *   - Automatic campaign pause on error spikes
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
 * Non-retryable:
 *   - Recipient not in allowed list (phone number issue — won't fix on retry)
 *   - Template not approved / template not found
 *   - Invalid parameter errors (data issue)
 *
 * Retryable:
 *   - Network timeouts
 *   - 5xx errors from Meta (transient)
 *   - Rate limit errors (429)
 *   - Unknown errors
 */
function isRetryableError(msg: string): boolean {
  const lower = msg.toLowerCase()
  // Non-retryable patterns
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
  const pauseDelay = await getNextSendDelay(redis, broadcastId)
  if (pauseDelay > 0) {
    await sleep(pauseDelay)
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

  // Try phone variants (handles trunk-prefix differences)
  const variants = phoneVariants(phone)
  let sentMessageId: string | null = null
  let lastError: string | null = null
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
      break
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (isRecipientNotAllowedError(msg)) {
        // Try next phone variant — this specific format wasn't allowed
        lastError = msg
        continue
      }
      // Non-phone-variant error — stop trying variants
      lastError = msg
      isNonRetryable = !isRetryableError(msg)
      break
    }
  }

  const success = !!sentMessageId

  if (success) {
    // ── SUCCESS: write status AFTER confirmed send ───────────────────────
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
    // ── FAILURE path ─────────────────────────────────────────────────────
    //
    // Only write `failed` to the DB on the LAST attempt or for non-retryable
    // errors. During intermediate retry attempts, leave the recipient as
    // `pending` so the aggregate counts aren't prematurely incremented.
    //
    // `job.attemptsMade` is 1-indexed after first attempt:
    //   attempt 1 → attemptsMade = 1, opts.attempts = 3 → not last
    //   attempt 2 → attemptsMade = 2 → not last
    //   attempt 3 → attemptsMade = 3 → last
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
      // Intermediate attempt — record error for observability but keep pending
      console.warn(
        `[send-worker] Recipient ${recipientId} attempt ${job.attemptsMade}/${maxAttempts} failed: ${lastError} — will retry`,
      )
    }

    // Record failure in adaptive rate controller
    await recordSendResult(redis, broadcastId, false)

    // For retryable errors, throw so BullMQ schedules the next attempt
    if (!isNonRetryable) {
      throw new Error(lastError ?? 'Send failed — will retry')
    }
  }

  // ── Post-send: adaptive rate + campaign health ───────────────────────────
  const { state, delayMs } = await recordSendResult(redis, broadcastId, success)

  if (state.paused) {
    console.warn(
      `[send-worker] Broadcast ${broadcastId} paused due to error spike. Resuming in ${Math.round(delayMs / 1000)}s`,
    )
  }

  // Human-like inter-message delay
  if (delayMs > 0) {
    await sleep(delayMs)
  }

  // ── Finalize broadcast status when all recipients are done ───────────────
  //
  // Check whether this broadcast is fully processed. Use a database-level
  // count rather than a Redis counter to avoid the concurrent-worker race:
  //   - Only check after the recipient write above has committed.
  //   - Use `.in('status', ['sending', 'queued'])` guard on the UPDATE so
  //     the first worker to reach this point wins; subsequent writes are no-ops.
  const { count: pendingCount } = await db
    .from('broadcast_recipients')
    .select('id', { count: 'exact', head: true })
    .eq('broadcast_id', broadcastId)
    .eq('status', 'pending')

  if ((pendingCount ?? 1) === 0) {
    // Recompute counts from DB for accuracy (avoids reading stale totals)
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

  return { success, phone, messageId: sentMessageId }
}

/**
 * Start N send workers with staggered initialization.
 * Worker 1: immediate
 * Worker 2: 100–300ms delay
 * Worker 3: 300–700ms delay
 */
export async function startSendWorkers(count = 3) {
  const workers: Worker<SendJobData>[] = []

  for (let i = 0; i < count; i++) {
    const delay = i === 0 ? 0 : i === 1 ? rand(100, 300) : rand(300, 700) * i
    await sleep(delay)

    const worker = new Worker<SendJobData>('broadcast-send', processSend, {
      connection: getBullMQConnection(),
      concurrency: 10,
      limiter: {
        max: 100,
        duration: 1000,
      },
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
