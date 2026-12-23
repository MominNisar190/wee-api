/**
 * Campaign worker — preprocesses a broadcast and fans out send jobs.
 *
 * Responsibilities:
 *   1. Load broadcast + recipients from Supabase
 *   2. Validate phone numbers
 *   3. Resolve template variables per contact
 *   4. Enqueue one send job per valid recipient
 *   5. Update broadcast status to 'sending'
 *   6. Bulk-create inbox conversations + messages (one batch, not per-job)
 *
 * This runs server-side so the browser tab can close immediately after
 * the user clicks "Send".
 */
import { Worker, type Job } from 'bullmq'
import { createClient } from '@supabase/supabase-js'
import { getBullMQConnection } from './redis'
import { isFinalAttemptInFailedEvent } from './attempts'
import { getSendQueue, sendJobId, type CampaignJobData, type SendJobData } from './broadcast-queue'
import { sanitizePhoneForMeta, isValidE164 } from '@/lib/whatsapp/phone-utils'
import { resolveVariables } from '@/lib/broadcasts/resolve-variables'
import { resolveExtraParams, templateExtraParams } from '@/lib/broadcasts/template-params'
import { loadSkipReasons } from '@/lib/broadcasts/delivery-guard'
import { normalizeSendRate, sendOffsetMs } from '@/lib/broadcasts/send-rate'
import type { Contact } from '@/types'

function supabaseAdmin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  )
}

/**
 * Bulk-create inbox conversations + template messages for all broadcast recipients.
 * Accepts pre-resolved contactId+params so no extra DB lookups are needed.
 * 200 recipients = ~4 DB queries total.
 */
async function bulkWriteInbox(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  userId: string,
  templateName: string,
  items: { contactId: string; recipientId: string; params: string[] }[],
  // Header image/video/document the inbox bubble should show alongside the body.
  headerMedia?: { url?: string; type?: string },
) {
  if (items.length === 0) return

  console.log(`[campaign-worker] bulkWriteInbox: writing ${items.length} inbox conversations`)

  // 1. Fetch template body once
  const { data: tmpl } = await db
    .from('message_templates')
    .select('body_text')
    .eq('user_id', userId)
    .eq('name', templateName)
    .maybeSingle()

  const fallbackBody = `[template: ${templateName}]`
  const contactIds = items.map((i) => i.contactId)

  // 2. Find existing conversations for these contacts in one query
  const { data: existingConvs } = await db
    .from('conversations')
    .select('id, contact_id')
    .eq('user_id', userId)
    .in('contact_id', contactIds)

  const contactIdToConvId = new Map<string, string>()
  for (const conv of existingConvs ?? []) {
    contactIdToConvId.set(conv.contact_id, conv.id)
  }

  const now = new Date().toISOString()

  // 3. Create conversations for contacts that don't have one yet — bulk insert
  const newConvContactIds = contactIds.filter((id) => !contactIdToConvId.has(id))

  if (newConvContactIds.length > 0) {
    const newConvRows = newConvContactIds.map((contactId) => ({
      user_id: userId,
      contact_id: contactId,
      status: 'open',
      last_message_text: tmpl?.body_text ?? fallbackBody,
      last_message_at: now,
    }))

    const CHUNK = 500
    for (let i = 0; i < newConvRows.length; i += CHUNK) {
      const { data: created, error: convErr } = await db
        .from('conversations')
        .insert(newConvRows.slice(i, i + CHUNK))
        .select('id, contact_id')
      if (convErr) {
        console.error('[campaign-worker] bulkWriteInbox: conversation insert error:', convErr.message)
      }
      for (const conv of created ?? []) {
        contactIdToConvId.set(conv.contact_id, conv.id)
      }
    }
  }

  // 4. Bulk-insert template messages — one per item
  const messageRows: Record<string, unknown>[] = []
  for (const item of items) {
    const conversationId = contactIdToConvId.get(item.contactId)
    if (!conversationId) continue

    const bodyText = tmpl?.body_text
      ? tmpl.body_text.replace(/\{\{(\d+)\}\}/g, (_: string, raw: string) => {
          const idx = Number(raw) - 1
          return item.params[idx] != null ? String(item.params[idx]) : `{{${raw}}}`
        })
      : fallbackBody

    messageRows.push({
      conversation_id: conversationId,
      // Links this inbox row to its recipient so send-worker can set
      // message_id + status after the real send (migration 018).
      broadcast_recipient_id: item.recipientId,
      sender_type: 'agent',
      content_type: 'template',
      content_text: bodyText,
      template_name: templateName,
      // Show the same header image/video/document the recipient gets.
      media_url: headerMedia?.url ?? null,
      // Use 'sending' — not 'sent'. The actual send has not happened yet;
      // the send worker will update this to 'sent'/'failed' via the webhook
      // status update path once Meta confirms delivery. Writing 'sent' here
      // would falsely mark messages as delivered before the API call even runs.
      status: 'sending',
      created_at: now,
    })
  }

  if (messageRows.length > 0) {
    const CHUNK = 500
    for (let i = 0; i < messageRows.length; i += CHUNK) {
      // Upsert + ignoreDuplicates on the unique broadcast_recipient_id index:
      // a retried campaign job must not create a second inbox row.
      const { error: msgErr } = await db
        .from('messages')
        .upsert(messageRows.slice(i, i + CHUNK), {
          onConflict: 'broadcast_recipient_id',
          ignoreDuplicates: true,
        })
      if (msgErr) {
        console.error('[campaign-worker] bulkWriteInbox: message insert error:', msgErr.message)
      }
    }
  }

  // 5. Update last_message_text on pre-existing conversations
  const existingConvIds = (existingConvs ?? []).map((c: { id: string }) => c.id)
  if (existingConvIds.length > 0) {
    await db
      .from('conversations')
      .update({
        last_message_text: tmpl?.body_text ?? fallbackBody,
        last_message_at: now,
        updated_at: now,
      })
      .in('id', existingConvIds)
  }

  console.log(
    `[campaign-worker] bulkWriteInbox done: ${messageRows.length}/${items.length} messages written`,
  )
}

/** Exported for integration tests; production runs it via startCampaignWorker. */
export async function processCampaign(job: Job<CampaignJobData>) {
  const { broadcastId, userId } = job.data
  const db = supabaseAdmin()

  // 1. Load broadcast
  const { data: broadcast, error: bcErr } = await db
    .from('broadcasts')
    .select('*')
    .eq('id', broadcastId)
    .maybeSingle()

  // A DB error is transient → throw so BullMQ retries.
  if (bcErr) throw new Error(`Failed to load broadcast ${broadcastId}: ${bcErr.message}`)
  // Deleted, cancelled or otherwise not runnable → nothing to do. Retrying
  // would not change the outcome, so return instead of throwing.
  if (!broadcast) return { enqueued: 0, skipped: 'deleted' }
  if (!['queued', 'scheduled', 'sending'].includes(broadcast.status)) {
    return { enqueued: 0, skipped: broadcast.status }
  }

  // 2. Load recipients with contacts
  const { data: recipients, error: recErr } = await db
    .from('broadcast_recipients')
    .select('*, contact:contacts(*)')
    .eq('broadcast_id', broadcastId)
    .eq('status', 'pending')

  if (recErr) throw new Error(`Failed to load recipients: ${recErr.message}`)
  if (!recipients || recipients.length === 0) {
    // No pending recipients. This can mean:
    //   a) The broadcast was already fully processed (all sent/failed) — finalize.
    //   b) The campaign worker is re-running mid-flight after a restart and
    //      the send workers already claimed all recipients (they flip pending →
    //      processing atomically via BullMQ). In that case the send workers
    //      own finalization — do NOT set status='sent' here prematurely.
    //
    // We distinguish the two by checking whether any recipients are still
    // in a non-terminal state (pending is 0, but sent/failed may not sum
    // to total_recipients yet if workers are mid-flight). If all recipients
    // are terminal, we can safely finalize.
    const { count: totalTerminal } = await db
      .from('broadcast_recipients')
      .select('id', { count: 'exact', head: true })
      .eq('broadcast_id', broadcastId)
      .in('status', ['sent', 'delivered', 'read', 'replied', 'failed', 'cancelled'])

    const totalRecipients: number = broadcast.total_recipients ?? 0

    if (totalTerminal !== null && totalTerminal >= totalRecipients && totalRecipients > 0) {
      // All recipients in terminal state — safe to finalize
      await db.rpc('recompute_broadcast_counts', { bid: broadcastId })
      const { data: stats } = await db
        .from('broadcasts')
        .select('total_recipients, sent_count, failed_count')
        .eq('id', broadcastId)
        .single()
      if (stats) {
        const finalStatus = stats.failed_count === stats.total_recipients ? 'failed' : 'sent'
        await db
          .from('broadcasts')
          .update({ status: finalStatus })
          .eq('id', broadcastId)
          .in('status', ['queued', 'scheduled', 'sending'])
      }
    }
    // If not all terminal yet, send workers will finalize — just return
    return { enqueued: 0 }
  }

  // 3. Load custom field values for all contacts
  const contactIds = recipients
    .map((r: { contact?: { id: string } }) => r.contact?.id)
    .filter((id: string | undefined): id is string => Boolean(id))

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

  const headerMediaUrl: string | undefined = broadcast.header_media_url || undefined
  const headerMediaType: 'image' | 'video' | 'document' | undefined =
    broadcast.header_media_type || undefined

  // Header-text and button parameters the template needs (dynamic URL
  // suffix, copy code). Without them Meta fails every send with #131008.
  const { data: templateRows } = await db
    .from('message_templates')
    .select('language, components, header_type, header_content, buttons')
    .eq('user_id', userId)
    .eq('name', broadcast.template_name)
  const templateRow =
    (templateRows ?? []).find((t: { language?: string }) => t.language === (broadcast.template_language ?? 'en_US')) ??
    (templateRows ?? [])[0] ??
    null
  const extraParams = templateRow ? templateExtraParams(templateRow) : []

  // Contacts Meta recently reported as undeliverable (131026) or capped
  // (131049) are not sent again — see delivery-guard.ts.
  const skipReasons = await loadSkipReasons(
    db,
    (recipients as Array<{ contact?: Contact | null }>)
      .map((r) => r.contact)
      .filter((c): c is Contact => Boolean(c?.id && c?.phone))
      .map((c) => ({ id: c.id, phone: c.phone })),
  )

  const sendQueue = getSendQueue()
  let enqueued = 0
  let skipped = 0
  let guarded = 0

  const jobBatch: { name: string; data: SendJobData; opts: { jobId: string; delay?: number } }[] = []

  // Recipients that won't be sent are collected here and written in bulk
  // after the loop — one UPDATE per (status, reason) group instead of one
  // per recipient. With hundreds of skipped contacts, per-row updates took
  // minutes before the first message was enqueued.
  const notSent = new Map<string, { status: 'failed' | 'cancelled'; message: string; ids: string[] }>()
  const markNotSent = (status: 'failed' | 'cancelled', message: string, id: string) => {
    const key = `${status}\u0000${message}`
    const group = notSent.get(key) ?? { status, message, ids: [] }
    group.ids.push(id)
    notSent.set(key, group)
  }

  for (const recipient of recipients) {
    const contact = recipient.contact as Contact | null
    if (!contact?.phone) {
      markNotSent('failed', 'No phone number', recipient.id)
      skipped++
      continue
    }

    const sanitized = sanitizePhoneForMeta(contact.phone)
    if (!isValidE164(sanitized)) {
      markNotSent('failed', 'Invalid phone number format', recipient.id)
      skipped++
      continue
    }

    const guardReason = skipReasons.get(contact.id)
    if (guardReason) {
      // Shown and counted as 'failed' (with the "Skipped: …" reason) so the
      // owner sees it next to the other undeliverable numbers. 'cancelled'
      // stays reserved for recipients the owner stopped.
      markNotSent('failed', guardReason, recipient.id)
      guarded++
      continue
    }

    const params = resolveVariables(
      variables,
      contact,
      customValueIndex.get(contact.id),
    )

    const extras = resolveExtraParams(extraParams, variables, contact, customValueIndex.get(contact.id))
    if (extras.missing.length) {
      // Fail here with a clear reason instead of letting Meta reject it.
      markNotSent('failed', `Missing value for ${extras.missing.join(', ')}`, recipient.id)
      skipped++
      continue
    }

    jobBatch.push({
      name: `send:${recipient.id}`,
      opts: { jobId: sendJobId(recipient.id) }, // deduplication key (no ':' allowed)
      data: {
        broadcastId,
        recipientId: recipient.id,
        phone: sanitized,
        params,
        templateName: broadcast.template_name,
        templateLanguage: broadcast.template_language ?? 'en_US',
        userId,
        attempt: 0,
        headerMediaUrl,
        headerMediaType,
        ...(extras.headerText ? { headerText: extras.headerText } : {}),
        ...(extras.buttonParams.length ? { buttonParams: extras.buttonParams } : {}),
      },
    })
    enqueued++
  }

  // Bulk-write the recipients that won't be sent. `.eq('status','pending')`
  // keeps a concurrent cancel from being overwritten.
  const UPDATE_CHUNK = 300
  for (const group of notSent.values()) {
    for (let i = 0; i < group.ids.length; i += UPDATE_CHUNK) {
      const { error: markErr } = await db
        .from('broadcast_recipients')
        .update({ status: group.status, error_message: group.message })
        .in('id', group.ids.slice(i, i + UPDATE_CHUNK))
        .eq('status', 'pending')
      if (markErr) throw new Error(`Failed to mark skipped recipients: ${markErr.message}`)
    }
  }

  // 5. Write inbox conversations + messages BEFORE enqueueing any send.
  //    Previously this ran fire-and-forget after addBulk, so a fast send
  //    could finish before its inbox row existed and the send worker's
  //    status update would match nothing. Awaiting here removes that race.
  //    Inbox failure is logged but must not block the broadcast.
  type RecipientWithContact = { id: string; contact?: Contact | null }
  const recipientById = new Map<string, RecipientWithContact>(
    (recipients as RecipientWithContact[]).map((r): [string, RecipientWithContact] => [r.id, r]),
  )
  const inboxItems = jobBatch
    .map((j) => {
      const recipient = recipientById.get(j.data.recipientId)
      return {
        contactId: recipient?.contact?.id ?? '',
        recipientId: j.data.recipientId,
        params: j.data.params,
      }
    })
    .filter((item) => item.contactId)

  try {
    await bulkWriteInbox(db, userId, broadcast.template_name, inboxItems, {
      url: headerMediaUrl,
      type: headerMediaType,
    })
  } catch (err) {
    console.error('[campaign-worker] bulkWriteInbox failed:', err)
  }

  // 6. Bulk enqueue in chunks of 500 (jobId = send-<recipientId> dedupes retries).
  //    Pacing: job i becomes runnable at startAt + i * 1000 / rate ms, so the
  //    queue releases exactly `rate` sends per second (the speed the owner
  //    picked). The delay is computed per chunk against the real clock, so
  //    time spent adding earlier chunks doesn't shift the schedule.
  const rate = normalizeSendRate(broadcast.send_rate_per_sec)
  const startAt = Date.now() + 1000
  const CHUNK = 500
  for (let i = 0; i < jobBatch.length; i += CHUNK) {
    const now = Date.now()
    await sendQueue.addBulk(
      jobBatch.slice(i, i + CHUNK).map((job, k) => ({
        ...job,
        opts: { ...job.opts, delay: Math.max(0, startAt + sendOffsetMs(i + k, rate) - now) },
      })),
    )
  }
  if (jobBatch.length > 0) {
    console.log(
      `[campaign-worker] ${broadcastId}: ${jobBatch.length} sends scheduled at ${rate}/sec ` +
        `(~${Math.ceil(jobBatch.length / rate)}s)`,
    )
  }

  // 7. Update broadcast status. Guarded so a cancel that landed during
  //    fan-out (status 'cancelled') is not overwritten back to 'sending'.
  await db
    .from('broadcasts')
    .update({ status: 'sending' })
    .eq('id', broadcastId)
    .in('status', ['queued', 'scheduled'])

  // Nothing was enqueued (every recipient skipped or invalid), so no send
  // worker will ever finalize this broadcast. Finalize it here.
  if (enqueued === 0) {
    await db.rpc('recompute_broadcast_counts', { bid: broadcastId })
    const { data: stats } = await db
      .from('broadcasts')
      .select('total_recipients, failed_count')
      .eq('id', broadcastId)
      .single()
    if (stats) {
      await db
        .from('broadcasts')
        .update({ status: stats.failed_count === stats.total_recipients ? 'failed' : 'sent' })
        .eq('id', broadcastId)
        .eq('status', 'sending')
    }
  }

  return { enqueued, skipped, guarded }
}

export function startCampaignWorker() {
  const worker = new Worker<CampaignJobData>(
    'broadcast-campaign',
    processCampaign,
    {
      connection: getBullMQConnection(),
      concurrency: 2,
    },
  )

  worker.on('completed', (job, result) => {
    console.log(`[campaign-worker] ${job.data.broadcastId} done:`, result)
  })

  worker.on('failed', (job, err) => {
    if (!job) return
    const final = isFinalAttemptInFailedEvent(job.attemptsMade, job.opts?.attempts)
    console.error(
      `[campaign-worker] ${job.data.broadcastId} attempt ${job.attemptsMade}/${job.opts?.attempts ?? 1} failed${final ? ' (final)' : ' — will retry'}:`,
      err.message,
    )
    // BullMQ emits 'failed' on EVERY failed attempt, including ones it is
    // about to retry. Only mark the broadcast failed once retries are
    // exhausted, otherwise a transient error shows the campaign as failed
    // while it is still being retried.
    if (!final) return
    supabaseAdmin()
      .from('broadcasts')
      .update({ status: 'failed' })
      .eq('id', job.data.broadcastId)
      // 'scheduled' included: a scheduled campaign whose delayed job fails
      // for good would otherwise stay 'scheduled' forever.
      .in('status', ['queued', 'scheduled', 'sending'])
      .then(({ error }) => {
        if (error) console.error('[campaign-worker] could not mark broadcast failed:', error.message)
      })
  })

  return worker
}
