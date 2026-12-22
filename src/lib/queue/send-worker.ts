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
import { isFinalAttemptInProcessor } from './attempts'
import { removeBroadcastInboxCopies } from '@/lib/broadcasts/inbox-cleanup'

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
  if (lower.includes('required parameter is missing')) return false // #131008
  if (lower.includes('parameter mismatch')) return false // #132000
  if (lower.includes('account not registered')) return false // #133010
  if (lower.includes('not a valid whatsapp')) return false
  return true
}

/** Exported for integration tests; production runs it via startSendWorkers. */
export async function processSend(job: Job<SendJobData>) {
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
    headerText,
    buttonParams,
  } = job.data

  const db = supabaseAdmin()
  const redis = getRedis()

  // Only send to a recipient that is still 'pending'. This stops sends for
  // cancelled broadcasts (cancel flips pending → cancelled) and makes a
  // duplicate or replayed job for an already-sent recipient a no-op.
  const { data: recipientRow, error: recipientErr } = await db
    .from('broadcast_recipients')
    .select('status')
    .eq('id', recipientId)
    .maybeSingle()
  if (recipientErr) throw new Error(`Recipient lookup failed: ${recipientErr.message}`)
  if (!recipientRow || recipientRow.status !== 'pending') {
    // A cancel that landed while the campaign worker was still fanning out
    // can leave the inbox copy at 'sending' (the cancel route updated
    // inbox rows before this one was written). Close it out here.
    if (recipientRow?.status === 'cancelled') {
      await removeBroadcastInboxCopies(db, { recipientIds: [recipientId] })
    }
    return { success: false, phone, messageId: null, skipped: recipientRow?.status ?? 'missing' }
  }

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
        headerText,
        buttonParams,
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
  // A recipient reaches a terminal state on success, on a non-retryable
  // error, or on the final BullMQ attempt. On intermediate retryable
  // attempts it stays `pending` so aggregate counts aren't polluted.
  const maxAttempts = job.opts?.attempts
  const finalAttempt = isFinalAttemptInProcessor(job.attemptsMade, maxAttempts)
  const reachedTerminal = success || isNonRetryable || finalAttempt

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
  } else if (reachedTerminal) {
    await db
      .from('broadcast_recipients')
      .update({
        status: 'failed',
        error_message: lastError ?? 'Unknown error',
      })
      .eq('id', recipientId)
  } else {
    console.warn(
      `[send-worker] Recipient ${recipientId} attempt ${job.attemptsMade + 1}/${maxAttempts ?? 1} failed: ${lastError} — will retry`,
    )
  }

  // Mirror the terminal result onto the inbox copy of this message so the
  // shared inbox doesn't show it as `sending` forever. Writing message_id
  // lets later webhook status events (delivered/read) find the row.
  if (sentMessageId) {
    await syncInboxMessage(db, recipientId, sentMessageId)
    // A Meta `failed` event that arrived before the wamid was written is
    // replayed onto the recipient by a DB trigger. If that happened, the
    // message never reached the contact: drop its inbox copy.
    const { data: rec } = await db
      .from('broadcast_recipients')
      .select('status')
      .eq('id', recipientId)
      .maybeSingle()
    if (rec?.status === 'failed') {
      await removeBroadcastInboxCopies(db, { recipientIds: [recipientId] })
    }
  } else if (reachedTerminal) {
    // Not sent: keep the inbox to messages that actually went out.
    await removeBroadcastInboxCopies(db, { recipientIds: [recipientId] })
  }

  // ── Adaptive rate: record result EXACTLY ONCE ─────────────────────────────
  // Record against both the broadcast-level and user-level (phone-number-level)
  // rate state so concurrent campaigns share the same send rate budget.
  const { state, delayMs } = await recordSendResult(redis, broadcastId, success)
  await recordSendResult(redis, `user:${userId}`, success)

  if (state.paused) {
    console.warn(`[send-worker] Broadcast ${broadcastId} paused due to error spike.`)
  }

  // Finalize on every terminal path — including failures. Previously only
  // the success path finalized, so a broadcast whose last recipient failed
  // stayed `sending` forever.
  if (reachedTerminal) {
    await finalizeBroadcastIfDone(db, broadcastId)
  }

  if (!success) {
    // Throw so BullMQ retries; on the final attempt BullMQ moves the job to
    // `failed` instead (the recipient row is already terminal).
    if (!isNonRetryable && !finalAttempt) {
      throw new Error(lastError ?? 'Send failed — will retry')
    }
    return { success: false, phone, messageId: null }
  }

  if (delayMs > 0) {
    await sleep(delayMs)
  }

  return { success: true, phone, messageId: sentMessageId }
}

/**
 * Update the inbox message row that campaign-worker created for this
 * recipient (linked by broadcast_recipient_id, migration 018).
 * Best-effort: inbox bookkeeping must never fail the send job.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function syncInboxMessage(db: any, recipientId: string, wamid: string) {
  const { error } = await db
    .from('messages')
    .update({ status: 'sent', message_id: wamid })
    .eq('broadcast_recipient_id', recipientId)
    .eq('status', 'sending')
  if (error) {
    console.error(`[send-worker] inbox sync failed for recipient ${recipientId}:`, error.message)
  }
}

/**
 * Mark the broadcast sent/failed once no recipient is `pending`.
 * The `.in('status', ['sending','queued'])` guard makes concurrent workers
 * safe: the first UPDATE wins, later ones match zero rows.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function finalizeBroadcastIfDone(db: any, broadcastId: string) {
  const { count: pendingCount, error: countErr } = await db
    .from('broadcast_recipients')
    .select('id', { count: 'exact', head: true })
    .eq('broadcast_id', broadcastId)
    .eq('status', 'pending')

  if (countErr || (pendingCount ?? 1) !== 0) return

  await db.rpc('recompute_broadcast_counts', { bid: broadcastId })

  const { data: stats } = await db
    .from('broadcasts')
    .select('total_recipients, sent_count, failed_count')
    .eq('id', broadcastId)
    .single()

  if (!stats) return
  const finalStatus = stats.failed_count === stats.total_recipients ? 'failed' : 'sent'
  await db
    .from('broadcasts')
    .update({ status: finalStatus })
    .eq('id', broadcastId)
    .in('status', ['sending', 'queued'])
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
