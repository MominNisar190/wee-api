/**
 * Send worker — consumes individual recipient send jobs.
 *
 * Features:
 *   - Staggered worker startup (worker 1 immediate, 2 after 100–300ms, 3 after 300–700ms)
 *   - Adaptive rate control via Redis-backed state
 *   - Phone variant retry on "not in allowed list" errors
 *   - Automatic campaign pause on error spikes
 *   - Keep-alive HTTP via persistent fetch (Node 18+ native)
 */
import { Worker, type Job } from 'bullmq'
import { createClient } from '@supabase/supabase-js'
import { getRedis } from './redis'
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

  // Load WhatsApp config (cached in Redis for 5 min to avoid N+1 DB reads)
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
    // Cache for 60s only — short enough that token rotations take effect quickly
    await redis.set(configCacheKey, JSON.stringify(config), 'EX', 60)
  }

  const accessToken = decrypt(config!.access_token)
  const phoneNumberId = config!.phone_number_id

  // Try phone variants (handles trunk-prefix differences)
  const variants = phoneVariants(phone)
  let sentMessageId: string | null = null
  let lastError: string | null = null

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
      if (!isRecipientNotAllowedError(msg)) {
        lastError = msg
        break
      }
      lastError = msg
    }
  }

  const success = !!sentMessageId

  // Update recipient row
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
    await db
      .from('broadcast_recipients')
      .update({
        status: 'failed',
        error_message: lastError ?? 'Unknown error',
      })
      .eq('id', recipientId)
  }

  // Record result in adaptive rate controller
  const { state, delayMs } = await recordSendResult(redis, broadcastId, success)

  // If campaign was just paused due to error spike, update broadcast status
  if (state.paused) {
    await db
      .from('broadcasts')
      .update({ status: 'sending' }) // keep 'sending' — it will resume
      .eq('id', broadcastId)
    console.warn(
      `[send-worker] Broadcast ${broadcastId} paused due to error spike. Resuming in ${Math.round(delayMs / 1000)}s`,
    )
  }

  // Apply inter-message delay (randomized, human-like)
  if (delayMs > 0) {
    await sleep(delayMs)
  }

  // Check if all recipients for THIS broadcast are done — finalize
  const { count: pendingCount } = await db
    .from('broadcast_recipients')
    .select('id', { count: 'exact', head: true })
    .eq('broadcast_id', broadcastId)
    .eq('status', 'pending')

  if ((pendingCount ?? 0) === 0) {
    // All recipients processed — finalize broadcast status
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
        // Only update if still 'sending' — don't overwrite if already finalized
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
 * Worker N: scales with count
 */
export async function startSendWorkers(count = 3) {
  const workers: Worker<SendJobData>[] = []

  for (let i = 0; i < count; i++) {
    const delay = i === 0 ? 0 : i === 1 ? rand(100, 300) : rand(300, 700) * i
    await sleep(delay)

    const worker = new Worker<SendJobData>('broadcast-send', processSend, {
      connection: getRedis(),
      concurrency: 10,  // 10 concurrent per worker × 3 workers = 30 max parallel
      limiter: {
        max: 100,        // max 100 jobs per second across all workers
        duration: 1000,
      },
    })

    worker.on('failed', (job, err) => {
      console.error(
        `[send-worker-${i + 1}] Job ${job?.id} failed:`,
        err.message,
      )
    })

    workers.push(worker)
    console.log(`[send-worker-${i + 1}] Started (delay: ${delay}ms)`)
  }

  return workers
}
