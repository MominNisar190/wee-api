/**
 * BullMQ queue definitions for the broadcast engine.
 *
 * Two queues:
 *   broadcast-campaign  — one job per campaign (preprocessing + orchestration)
 *   broadcast-send      — one job per individual recipient send
 *
 * The campaign job fans out into N send jobs. Workers consume send jobs
 * in parallel with staggered startup and adaptive rate control.
 */
import { Queue, QueueEvents } from 'bullmq'
import { getRedis } from './redis'

// ── Queue names ────────────────────────────────────────────────────────────
export const CAMPAIGN_QUEUE = 'broadcast-campaign'
export const SEND_QUEUE = 'broadcast-send'

// ── Job data shapes ────────────────────────────────────────────────────────

export interface CampaignJobData {
  broadcastId: string
  userId: string
}

export interface SendJobData {
  broadcastId: string
  recipientId: string
  phone: string
  params: string[]
  templateName: string
  templateLanguage: string
  userId: string
  /** Attempt number — incremented on retry for backoff calculation. */
  attempt: number
  /** Public URL for the header media (image/video/document templates). */
  headerMediaUrl?: string
  /** Header media type — mirrors MessageTemplate.header_type. */
  headerMediaType?: 'image' | 'video' | 'document'
}

// ── Singleton queue instances ──────────────────────────────────────────────

let _campaignQueue: Queue<CampaignJobData> | null = null
let _sendQueue: Queue<SendJobData> | null = null

export function getCampaignQueue(): Queue<CampaignJobData> {
  if (!_campaignQueue) {
    _campaignQueue = new Queue<CampaignJobData>(CAMPAIGN_QUEUE, {
      connection: getRedis(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 200 },
      },
    })
  }
  return _campaignQueue
}

export function getSendQueue(): Queue<SendJobData> {
  if (!_sendQueue) {
    _sendQueue = new Queue<SendJobData>(SEND_QUEUE, {
      connection: getRedis(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 3000 },
        removeOnComplete: { count: 500 },
        removeOnFail: { count: 1000 },
      },
    })
  }
  return _sendQueue
}

export function getSendQueueEvents(): QueueEvents {
  return new QueueEvents(SEND_QUEUE, { connection: getRedis() })
}
