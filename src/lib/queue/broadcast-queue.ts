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
  /** {{1}} value for a TEXT header. */
  headerText?:      string
  /** Dynamic URL / copy-code button parameters. */
  buttonParams?:    { index: number; subType: 'url' | 'copy_code'; value: string }[]
}

// ── Job ids ────────────────────────────────────────────────────────────────
// BullMQ ≥ 5 rejects custom job ids containing ':' ("Custom Id cannot
// contain :") because ':' is its Redis key separator. Use '-' instead.
// The id stays deterministic, so re-adding the same job is still a no-op.

export function campaignJobId(broadcastId: string): string {
  return `campaign-${broadcastId}`
}

export function sendJobId(recipientId: string): string {
  return `send-${recipientId}`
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

/**
 * Enqueue the campaign (fan-out) job. `delayMs` > 0 makes it a BullMQ
 * delayed job: Redis holds it until the scheduled time, so a scheduled
 * broadcast survives worker restarts.
 */
export async function enqueueCampaign(
  broadcastId: string,
  userId: string,
  delayMs = 0,
): Promise<void> {
  const q = getCampaignQueue()
  await q.add(
    `campaign:${broadcastId}`,
    { broadcastId, userId },
    {
      jobId: campaignJobId(broadcastId),
      priority: 1,
      ...(delayMs > 0 ? { delay: delayMs } : {}),
    },
  )
}

/**
 * Best-effort removal of a cancelled broadcast's queued jobs.
 * Jobs that a worker is already processing can't be removed; those are
 * stopped by the workers' own status checks (recipient no longer
 * 'pending', broadcast 'cancelled'). Returns how many jobs were removed.
 */
export async function removeBroadcastJobs(
  broadcastId: string,
  recipientIds: string[],
): Promise<number> {
  let removed = 0
  const tryRemove = async (q: Queue<CampaignJobData> | Queue<SendJobData>, id: string) => {
    try {
      removed += (await q.remove(id)) ? 1 : 0
    } catch {
      // Locked by an active worker — the worker-side status check handles it.
    }
  }
  await tryRemove(getCampaignQueue(), campaignJobId(broadcastId))
  const sendQueue = getSendQueue()
  for (const id of recipientIds) {
    await tryRemove(sendQueue, sendJobId(id))
  }
  return removed
}

export function getSendQueueEvents(): QueueEvents {
  return new QueueEvents(SEND_QUEUE, { connection: getBullMQConnection() })
}
