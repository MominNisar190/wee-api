/**
 * Campaign worker — preprocesses a broadcast and fans out send jobs.
 *
 * Responsibilities:
 *   1. Load broadcast + recipients from Supabase
 *   2. Validate phone numbers
 *   3. Resolve template variables per contact
 *   4. Enqueue one send job per valid recipient
 *   5. Update broadcast status to 'sending'
 *
 * This runs server-side so the browser tab can close immediately after
 * the user clicks "Send".
 */
import { Worker, type Job } from 'bullmq'
import { createClient } from '@supabase/supabase-js'
import { getRedis } from './redis'
import { getSendQueue, type CampaignJobData, type SendJobData } from './broadcast-queue'
import { sanitizePhoneForMeta, isValidE164 } from '@/lib/whatsapp/phone-utils'
import { resolveVariables } from '@/lib/broadcasts/resolve-variables'
import type { Contact } from '@/types'

function supabaseAdmin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  )
}

async function processCampaign(job: Job<CampaignJobData>) {
  const { broadcastId, userId } = job.data
  const db = supabaseAdmin()

  // 1. Load broadcast
  const { data: broadcast, error: bcErr } = await db
    .from('broadcasts')
    .select('*')
    .eq('id', broadcastId)
    .single()

  if (bcErr || !broadcast) {
    throw new Error(`Broadcast ${broadcastId} not found: ${bcErr?.message}`)
  }

  // 2. Load recipients with contacts
  const { data: recipients, error: recErr } = await db
    .from('broadcast_recipients')
    .select('*, contact:contacts(*)')
    .eq('broadcast_id', broadcastId)
    .eq('status', 'pending')

  if (recErr) throw new Error(`Failed to load recipients: ${recErr.message}`)
  if (!recipients || recipients.length === 0) {
    await db.from('broadcasts').update({ status: 'sent' }).eq('id', broadcastId)
    return { enqueued: 0 }
  }

  // 3. Load custom field values for all contacts
  const contactIds = recipients
    .map((r) => r.contact?.id)
    .filter((id): id is string => Boolean(id))

  const customValueIndex = new Map<string, Map<string, string>>()
  if (contactIds.length > 0) {
    const PAGE = 500
    for (let i = 0; i < contactIds.length; i += PAGE) {
      const slice = contactIds.slice(i, i + PAGE)
      const { data: cvs } = await db
        .from('contact_custom_values')
        .select('contact_id, custom_field_id, value')
        .in('contact_id', slice)
      for (const row of cvs ?? []) {
        const bucket = customValueIndex.get(row.contact_id) ?? new Map<string, string>()
        bucket.set(row.custom_field_id, row.value ?? '')
        customValueIndex.set(row.contact_id, bucket)
      }
    }
  }

  // 4. Build send jobs — validate phones, resolve variables
  const variables = (broadcast.template_variables ?? {}) as Record<
    string,
    { type: 'static' | 'field' | 'custom_field'; value: string }
  >

  const sendQueue = getSendQueue()
  let enqueued = 0
  let skipped = 0

  const jobBatch: { name: string; data: SendJobData }[] = []

  for (const recipient of recipients) {
    const contact = recipient.contact as Contact | null
    if (!contact?.phone) {
      // Mark as failed immediately — no phone to send to
      await db
        .from('broadcast_recipients')
        .update({ status: 'failed', error_message: 'No phone number' })
        .eq('id', recipient.id)
      skipped++
      continue
    }

    const sanitized = sanitizePhoneForMeta(contact.phone)
    if (!isValidE164(sanitized)) {
      await db
        .from('broadcast_recipients')
        .update({ status: 'failed', error_message: 'Invalid phone number format' })
        .eq('id', recipient.id)
      skipped++
      continue
    }

    const params = resolveVariables(
      variables,
      contact,
      customValueIndex.get(contact.id),
    )

    jobBatch.push({
      name: `send:${recipient.id}`,
      data: {
        broadcastId,
        recipientId: recipient.id,
        phone: sanitized,
        params,
        templateName: broadcast.template_name,
        templateLanguage: broadcast.template_language ?? 'en_US',
        userId,
        attempt: 0,
      },
    })
    enqueued++
  }

  // Bulk enqueue in chunks of 500
  const CHUNK = 500
  for (let i = 0; i < jobBatch.length; i += CHUNK) {
    await sendQueue.addBulk(jobBatch.slice(i, i + CHUNK))
  }

  // 5. Update broadcast status
  await db
    .from('broadcasts')
    .update({ status: 'sending' })
    .eq('id', broadcastId)

  return { enqueued, skipped }
}

export function startCampaignWorker() {
  const worker = new Worker<CampaignJobData>(
    'broadcast-campaign',
    processCampaign,
    {
      connection: getRedis(),
      concurrency: 2, // campaigns are heavy — keep low
    },
  )

  worker.on('completed', (job, result) => {
    console.log(`[campaign-worker] ${job.data.broadcastId} done:`, result)
  })

  worker.on('failed', (job, err) => {
    console.error(`[campaign-worker] ${job?.data.broadcastId} failed:`, err.message)
    if (job) {
      const db = supabaseAdmin()
      db.from('broadcasts')
        .update({ status: 'failed' })
        .eq('id', job.data.broadcastId)
        .then(() => {})
    }
  })

  return worker
}
