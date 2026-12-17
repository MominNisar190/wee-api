/**
 * BullMQ queue definitions for the broadcast engine.
 *
 * Two queues:
 *   broadcast-campaign  — one job per campaign (preprocessing + orchestration)
 *   broadcast-send      — one job per individual recipient send
 *
 * Job deduplication:
 *   Campaign jobs use a jobId derived from the broadcastId so that retrying
 *   the same broadcast (e.g. if the user refreshes) never enqueues a duplicate.
 *   Send jobs use the recipientId as the jobId for the same reason.
 *
 * Retry policy:
 *   Campaign: 3 attempts, exponential backoff starting at 5s
 *   Send:     3 attempts, exponential backoff starting at 3s
 *   Both queues keep completed/failed job metadata for observability.
 */
import { Queue, QueueEvents } from 'bullmq'
import { getBullMQConnection } from './redis'

// ── Queue names ────────────────────────────────────────────────────────────
export const CAMPAIGN_QUEUE = 'broadcast-campaign'
export const SEND_QUEUE     = 'broadcast-send'

// ── Job data shapes ────────────────────────────────────────────────────────

export interface CampaignJobData {
  broadcastId: string
  userId: string
}

export interface SendJobData {
  broadcastId:    string
  recipientId:    string
  phone:          string
  params:         string[]
  templateName:   string
  templateLanguage: string
  userId:         string
  attempt:        number
  headerMediaUrl?:  string
  headerMediaType?: 'image' | 'video' | 'document'
}

// ── Singleton queue instances ──────────────────────────────────────────────

let _campaignQueue: Queue<CampaignJobData> | null = null
let _sendQueue:     Queue<SendJobData>     | null = null

export function getCampaignQueue(): Queue<CampaignJobData> {
  if (!_campaignQueue) {
    _campaignQueue = new Queue<CampaignJobData>(CAMPAIGN_QUEUE, {
      connection: getBullMQConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: { count: 200, age: 86_400 },
        removeOnFail:     { count: 500, age: 7 * 86_400 },
      },
    })
  }
  return _campaignQueue
}

export function getSendQueue(): Queue<SendJobData> {
  if (!_sendQueue) {
    _sendQueue = new Queue<SendJobData>(SEND_QUEUE, {
      connection: getBullMQConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 3_000 },
        removeOnComplete: { count: 1_000, age: 86_400 },
        removeOnFail:     { count: 2_000, age: 7 * 86_400 },
      },
    })
  }
  return _sendQueue
}

export async function enqueueCampaign(
  broadcastId: string,
  userId: string,
): Promise<void> {
  const q = getCampaignQueue()
  await q.add(
    `campaign:${broadcastId}`,
    { broadcastId, userId },
    {
      jobId: `campaign:${broadcastId}`,
      priority: 1,
    },
  )
}

export function getSendQueueEvents(): QueueEvents {
  return new QueueEvents(SEND_QUEUE, { connection: getBullMQConnection() })
}
