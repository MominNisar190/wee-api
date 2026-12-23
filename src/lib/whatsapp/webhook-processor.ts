/**
 * WhatsApp Cloud API webhook processing.
 *
 * Shared by the webhook route (inline, right after the event is stored)
 * and the worker process (recovery of events that were stored but never
 * finished processing). Every step is idempotent so an event can be
 * processed more than once:
 *   - inbound messages are deduped by wamid (messages.message_id, mig. 016);
 *   - status events go through record_whatsapp_status (mig. 021), which
 *     stores them once per (wamid, status) and applies forward-only.
 *
 * Errors that a retry could fix (DB unavailable, RPC failure) are thrown,
 * so the stored event stays unprocessed and is retried. Permanent
 * conditions (no config for the phone number) are logged and skipped.
 */
import { createClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/whatsapp/encryption'
import { getMediaUrl } from '@/lib/whatsapp/meta-api'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { removeBroadcastInboxCopies } from '@/lib/broadcasts/inbox-cleanup'

// Lazy-initialized to avoid build-time crash when env vars are missing
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )
  }
  return _adminClient
}

/** Test hook: drop the cached admin client so a mocked createClient is used. */
export function __resetWebhookAdminClientForTests() {
  _adminClient = null
}

interface WhatsAppMessage {
  id: string
  from: string
  timestamp: string
  type: string
  text?: { body: string }
  image?: { id: string; mime_type: string; caption?: string }
  video?: { id: string; mime_type: string; caption?: string }
  document?: { id: string; mime_type: string; filename?: string; caption?: string }
  audio?: { id: string; mime_type: string }
  sticker?: { id: string; mime_type: string }
  location?: { latitude: number; longitude: number; name?: string; address?: string }
  reaction?: { message_id: string; emoji: string }
  /**
   * Set when the customer taps a button or list row on an interactive
   * message we sent. `button_reply.id` / `list_reply.id` is whatever id
   * we put on the button/row when sending — the Flows engine uses this
   * to advance the per-contact run.
   */
  interactive?: {
    type: 'button_reply' | 'list_reply'
    button_reply?: { id: string; title: string }
    list_reply?: { id: string; title: string; description?: string }
  }
  /**
   * Set when the customer taps a quick-reply button on a TEMPLATE
   * message. Meta sends `type: 'button'` (not 'interactive') for these.
   */
  button?: { text?: string; payload?: string }
  /** Present when the customer swipe-replies to one of our messages. */
  context?: { id: string }
}

export interface WhatsAppStatus {
  id: string
  status: string
  timestamp: string
  recipient_id: string
  errors?: Array<{ code?: number; title?: string; message?: string }>
}

export interface WhatsAppWebhookEntry {
  id: string
  changes: Array<{
    value: {
      messaging_product: string
      metadata: {
        display_phone_number: string
        phone_number_id: string
      }
      contacts?: Array<{
        profile?: { name?: string }
        wa_id: string
      }>
      messages?: WhatsAppMessage[]
      statuses?: WhatsAppStatus[]
    }
    field: string
  }>
}

export interface WebhookPayload {
  entry?: WhatsAppWebhookEntry[]
}

// ── Durable intake (webhook_events, migration 021) ─────────────────────────

/**
 * Persist a verified webhook payload. Returns the event id, or null when
 * the store failed (caller must then process synchronously or reject).
 * The row is created already claimed, so the recovery poller leaves it
 * alone while the inline processing runs.
 */
export async function storeWebhookEvent(payload: WebhookPayload): Promise<string | null> {
  const { data, error } = await supabaseAdmin()
    .from('webhook_events')
    .insert({ payload, claimed_at: new Date().toISOString(), attempts: 1 })
    .select('id')
    .single()
  if (error || !data) {
    console.error('[webhook] could not store event:', error?.message ?? 'no row returned')
    return null
  }
  return data.id as string
}

/**
 * Process one stored event and record the outcome. Never throws: a failure
 * is written to last_error and the event stays unprocessed for recovery.
 */
export async function processStoredWebhookEvent(
  eventId: string,
  payload: WebhookPayload,
): Promise<boolean> {
  try {
    await processWebhook(payload)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[webhook] event ${eventId} failed, will retry:`, message)
    await supabaseAdmin()
      .from('webhook_events')
      .update({ last_error: message.slice(0, 2000) })
      .eq('id', eventId)
    return false
  }

  const { error } = await supabaseAdmin()
    .from('webhook_events')
    .update({ processed_at: new Date().toISOString(), last_error: null })
    .eq('id', eventId)
  if (error) {
    // Processing is idempotent, so a later re-run is harmless.
    console.error(`[webhook] event ${eventId} processed but not marked:`, error.message)
  }
  return true
}

/**
 * Re-process events that were stored but never marked processed (crash,
 * restart, or a failed attempt). Called on an interval by the worker.
 */
export async function recoverWebhookEvents(options: {
  limit?: number
  staleSeconds?: number
  maxAttempts?: number
} = {}): Promise<{ claimed: number; processed: number }> {
  const { data, error } = await supabaseAdmin().rpc('claim_webhook_events', {
    p_limit: options.limit ?? 20,
    p_stale_seconds: options.staleSeconds ?? 120,
    p_max_attempts: options.maxAttempts ?? 10,
  })
  if (error) throw new Error(`claim_webhook_events failed: ${error.message}`)

  const rows = (data ?? []) as Array<{ id: string; payload: WebhookPayload }>
  let processed = 0
  for (const row of rows) {
    if (await processStoredWebhookEvent(row.id, row.payload)) processed++
  }
  return { claimed: rows.length, processed }
}

// ── Processing ─────────────────────────────────────────────────────────────

export async function processWebhook(body: WebhookPayload) {
  if (!body.entry) return

  for (const entry of body.entry) {
    for (const change of entry.changes ?? []) {
      const value = change.value
      if (!value) continue

      // Handle status updates
      if (value.statuses) {
        for (const status of value.statuses) {
          await handleStatusUpdate(status)
        }
      }

      // Handle incoming messages
      // `contacts` (sender profile) is optional in Meta's payload — a message
      // without it is still a message, so don't drop it.
      if (!value.messages) continue

      const phoneNumberId = value.metadata.phone_number_id

      // Find user's config by phone_number_id. `.single()` returns
      // PGRST116 for both 0 rows AND ≥2 rows — distinguish them so
      // operators see the real cause in logs. ≥2 rows shouldn't happen
      // post-migration 013 (UNIQUE constraint), but a row created
      // before the constraint, or a race, would still surface here.
      const { data: configRows, error: configError } = await supabaseAdmin()
        .from('whatsapp_config')
        .select('*')
        .eq('phone_number_id', phoneNumberId)

      if (configError) {
        // Transient — throw so the stored event is retried.
        throw new Error(
          `whatsapp_config lookup failed for ${phoneNumberId}: ${configError.message}`
        )
      }

      if (!configRows || configRows.length === 0) {
        console.error('No config found for phone_number_id:', phoneNumberId)
        continue
      }

      if (configRows.length > 1) {
        console.error(
          `Multiple configs (${configRows.length}) found for phone_number_id:`,
          phoneNumberId,
          '— inbound message dropped. Resolve duplicates so each number maps to a single user.',
          'Owners:',
          configRows.map((r: { user_id: string }) => r.user_id)
        )
        continue
      }

      const config = configRows[0]

      const decryptedAccessToken = decrypt(config.access_token)

      for (let i = 0; i < value.messages.length; i++) {
        const message = value.messages[i]
        // Meta's `contacts` array is a deduplicated sender list — it is
        // NOT guaranteed to be index-aligned with `messages`. Look up the
        // sender by wa_id (== message.from) instead of assuming [i] matches.
        const contact =
          value.contacts?.find((c) => c.wa_id === message.from) ??
          value.contacts?.[0]

        await processMessage(
          message,
          contact,
          config.user_id,
          decryptedAccessToken
        )
      }
    }
  }
}

/**
 * Store and apply one delivery-status event.
 *
 * record_whatsapp_status (migration 021) does the whole job atomically:
 *   - stores the event once per (wamid, status) — redeliveries are no-ops;
 *   - applies it forward-only to broadcast_recipients and messages;
 *   - if no row carries this wamid yet (the send worker hasn't written it),
 *     the stored event is replayed by a trigger when the wamid is written.
 */
export async function handleStatusUpdate(status: WhatsAppStatus) {
  if (!status?.id || !status?.status) return

  const seconds = Number.parseInt(status.timestamp, 10)
  const at = Number.isFinite(seconds)
    ? new Date(seconds * 1000).toISOString()
    : new Date().toISOString()
  const errorText =
    status.status === 'failed' && status.errors?.length
      ? status.errors
          .map((e) => [e.code, e.title ?? e.message].filter(Boolean).join(': '))
          .join('; ')
          .slice(0, 500) || null
      : null

  const { error } = await supabaseAdmin().rpc('record_whatsapp_status', {
    p_wamid: status.id,
    p_status: status.status,
    p_at: at,
    p_error: errorText,
  })
  if (error) {
    throw new Error(`record_whatsapp_status failed for ${status.id}: ${error.message}`)
  }

  // A broadcast message Meta could not deliver (131026, 131049, …) is
  // removed from the inbox so it only lists messages that reached people.
  if (status.status === 'failed') {
    await removeBroadcastInboxCopies(supabaseAdmin(), { wamid: status.id })
  }
}

/**
 * If an inbound message's sender is on a still-unreplied
 * broadcast_recipients row, flip it to `replied` so the reply count
 * advances on the parent broadcast.
 *
 * Runs on a best-effort basis — failures here must not break the
 * main inbound-message flow, so errors are swallowed with a log.
 */
async function flagBroadcastReplyIfAny(userId: string, contactId: string) {
  try {
    // Most recent outbound broadcast that hasn't been replied to yet.
    const { data: recs, error } = await supabaseAdmin()
      .from('broadcast_recipients')
      .select('id, status, broadcast_id, broadcasts!inner(user_id)')
      .eq('contact_id', contactId)
      .eq('broadcasts.user_id', userId)
      .in('status', ['sent', 'delivered', 'read'])
      .order('created_at', { ascending: false })
      .limit(1)

    if (error || !recs || recs.length === 0) return

    const row = recs[0]
    const { error: updErr } = await supabaseAdmin()
      .from('broadcast_recipients')
      .update({ status: 'replied', replied_at: new Date().toISOString() })
      .eq('id', row.id)
      .in('status', ['sent', 'delivered', 'read'])

    if (updErr) {
      console.error('Error marking broadcast recipient replied:', updErr)
    }
  } catch (err) {
    console.error('flagBroadcastReplyIfAny failed:', err)
  }
}

/**
 * Resolve a Meta-side message_id into the matching internal UUID, scoped
 * to one conversation. Returns null when we never received the parent
 * (e.g. a swipe-reply to a message older than this CRM install).
 */
async function lookupInternalIdByMetaId(
  metaId: string,
  conversationId: string
): Promise<string | null> {
  const { data, error } = await supabaseAdmin()
    .from('messages')
    .select('id')
    .eq('message_id', metaId)
    .eq('conversation_id', conversationId)
    .maybeSingle()
  if (error) {
    console.error('[webhook] lookupInternalIdByMetaId failed:', error.message)
    return null
  }
  return data?.id ?? null
}

/**
 * Persist an inbound reaction. WhatsApp reactions are not new messages —
 * they're per-(target, actor) state. We upsert / delete on
 * `message_reactions`, never write a row into `messages`.
 *
 * Best-effort: a missing parent (we never received it) is logged and
 * skipped so the webhook still acks 200 to Meta.
 */
async function handleReaction(
  message: WhatsAppMessage,
  conversationId: string,
  contactId: string
) {
  const reaction = message.reaction
  if (!reaction?.message_id) return

  const targetInternalId = await lookupInternalIdByMetaId(
    reaction.message_id,
    conversationId
  )
  if (!targetInternalId) {
    console.warn(
      '[webhook] reaction target message not found; skipping',
      reaction.message_id
    )
    return
  }

  // Empty emoji = removal (per Meta's Cloud API spec).
  if (!reaction.emoji) {
    const { error: delError } = await supabaseAdmin()
      .from('message_reactions')
      .delete()
      .eq('message_id', targetInternalId)
      .eq('actor_type', 'customer')
      .eq('actor_id', contactId)
    if (delError) {
      console.error('[webhook] reaction delete failed:', delError.message)
    }
    return
  }

  const { error: upsertError } = await supabaseAdmin()
    .from('message_reactions')
    .upsert(
      {
        message_id: targetInternalId,
        conversation_id: conversationId,
        actor_type: 'customer',
        actor_id: contactId,
        emoji: reaction.emoji,
      },
      { onConflict: 'message_id,actor_type,actor_id' }
    )
  if (upsertError) {
    console.error('[webhook] reaction upsert failed:', upsertError.message)
  }
}

async function processMessage(
  message: WhatsAppMessage,
  contact: { profile?: { name?: string }; wa_id: string } | undefined,
  userId: string,
  accessToken: string
) {
  // ── Idempotency guard ────────────────────────────────────────────────────
  // Meta delivers webhooks at-least-once, and stored events can be
  // re-processed by recovery. Check the wamid first so a replay does no
  // contact/conversation work and never re-fires automations or flows.
  // The unique index from migration 016 backs this up at INSERT time.
  if (message.type !== 'reaction') {
    const { data: existing, error: existingErr } = await supabaseAdmin()
      .from('messages')
      .select('id')
      .eq('message_id', message.id)
      .maybeSingle()
    if (existingErr) {
      throw new Error(`duplicate check failed for ${message.id}: ${existingErr.message}`)
    }
    if (existing) {
      console.log(`[webhook] duplicate wamid ${message.id} — skipping`)
      return
    }
  }

  const senderPhone = normalizePhone(message.from)
  // Meta sometimes omits the sender profile (or its name). Fall back to an
  // empty name: findOrCreateContact then keeps the existing name, or uses
  // the phone number for a new contact.
  const contactName = contact?.profile?.name ?? ''

  // Find or create contact. A null here is a DB failure — throw so the
  // stored event is retried instead of silently dropping the message.
  const contactOutcome = await findOrCreateContact(
    userId,
    senderPhone,
    contactName
  )
  if (!contactOutcome) throw new Error(`contact lookup/create failed for ${message.id}`)
  const contactRecord = contactOutcome.contact

  // Find or create conversation
  const conversation = await findOrCreateConversation(
    userId,
    contactRecord.id
  )
  if (!conversation) throw new Error(`conversation lookup/create failed for ${message.id}`)

  // Reactions short-circuit here — they aren't messages. We never insert
  // into `messages`, never bump unread_count, never update last_message_text.
  // Done before parseMessageContent so the media-URL fetch is skipped.
  if (message.type === 'reaction') {
    await handleReaction(message, conversation.id, contactRecord.id)
    return
  }

  // Parse message content based on type
  const { contentText, mediaUrl, mediaType, interactiveReplyId } =
    await parseMessageContent(message, accessToken)

  // Resolve swipe-reply context if present. A missing parent is fine —
  // we just store NULL and the UI renders the message without a quote.
  let replyToInternalId: string | null = null
  if (message.context?.id) {
    replyToInternalId = await lookupInternalIdByMetaId(
      message.context.id,
      conversation.id
    )
    if (!replyToInternalId) {
      console.warn(
        '[webhook] reply context parent not found:',
        message.context.id
      )
    }
  }

  // Insert message — field names MUST match the messages table schema
  // (see supabase/migrations/001_initial_schema.sql):
  //   conversation_id, sender_type, content_type, content_text,
  //   media_url, template_name, message_id, status, created_at
  // `mediaType` is intentionally unused — the schema has no media_type
  // column; the MIME type is only used to construct the proxy URL during
  // parseMessageContent. Silence the unused-var warning:
  void mediaType

  // The messages.content_type CHECK constraint (widened in migration 010
  // to add 'interactive' for button/list taps) allows:
  //   text, image, document, audio, video, location, template, interactive
  // Map incoming WhatsApp types that aren't in that list to the closest
  // allowed value so the INSERT doesn't fail with a constraint error.
  const ALLOWED_CONTENT_TYPES = new Set([
    'text', 'image', 'document', 'audio', 'video',
    'location', 'template', 'interactive',
  ])
  const contentType = ALLOWED_CONTENT_TYPES.has(message.type)
    ? message.type
    : message.type === 'sticker'
      ? 'image'   // stickers are images
      : 'text'    // reaction, unknown → text fallback

  // Determine whether this is the contact's very first inbound message
  // BEFORE we insert, so the count is accurate. Covers the case where
  // the contact row already exists (manual add / CSV import) but they've
  // never messaged us before — which new_contact_created wouldn't catch.
  const { count: priorCustomerMsgCount } = await supabaseAdmin()
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('conversation_id', conversation.id)
    .eq('sender_type', 'customer')
  const isFirstInboundMessage = (priorCustomerMsgCount ?? 0) === 0

  const { error: msgError } = await supabaseAdmin().from('messages').insert({
    conversation_id: conversation.id,
    sender_type: 'customer',
    content_type: contentType,
    content_text: contentText,
    media_url: mediaUrl,
    message_id: message.id,
    status: 'delivered',
    created_at: new Date(parseInt(message.timestamp) * 1000).toISOString(),
    reply_to_message_id: replyToInternalId,
    // Only populated for content_type='interactive'. Migration 010 added
    // the column; null for every other content_type so existing inserts
    // behave identically.
    interactive_reply_id: interactiveReplyId,
  })

  if (msgError) {
    // 23505 = unique_violation on idx_messages_message_id_unique: a
    // concurrent delivery of the same wamid won the race. Not an error.
    if (msgError.code === '23505') {
      console.log(`[webhook] duplicate wamid ${message.id} (concurrent) — skipping`)
      return
    }
    throw new Error(`message insert failed for ${message.id}: ${msgError.message}`)
  }

  // Update conversation — use SQL-level increment for unread_count to
  // avoid a read-modify-write race when two messages arrive simultaneously.
  const { error: convError } = await supabaseAdmin()
    .from('conversations')
    .update({
      last_message_text: contentText || `[${message.type}]`,
      last_message_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', conversation.id)

  if (convError) {
    console.error('Error updating conversation:', convError)
  }

  // Atomic increment — avoids the race where two concurrent messages
  // both read unread_count=N and both write N+1 instead of N+2.
  const { error: unreadErr } = await supabaseAdmin().rpc('increment_conversation_unread', {
    p_conversation_id: conversation.id,
  })
  if (unreadErr) {
    console.error('Error incrementing unread count:', unreadErr.message)
  }

  // If this contact was a recent broadcast recipient, flag the reply
  // so the broadcast's `replied_count` advances (via the aggregate
  // trigger installed in migration 003).
  await flagBroadcastReplyIfAny(userId, contactRecord.id)

  // ============================================================
  // Flow runner dispatch.
  //
  // If the runner consumes the message (it either advanced an active
  // run or started a new one), we suppress the `new_message_received`
  // + `keyword_match` automation triggers for this inbound. Customer
  // is navigating the bot menu, not sending a fresh trigger word
  // that should fork into automations.
  //
  // The relationship-level triggers (`new_contact_created`,
  // `first_inbound_message`) still fire even when consumed — those
  // are about WHO is messaging, not what they said.
  //
  // Awaited (not fire-and-forget) because we need the `consumed`
  // result before deciding whether to dispatch automations. The
  // runner has its own try/catch and never throws. Accounts with
  // no active flows take the runner's early-exit "no_match" path
  // basically for free (one indexed SELECT for the active run).
  // ============================================================
  const flowResult = await dispatchInboundToFlows({
    userId,
    contactId: contactRecord.id,
    conversationId: conversation.id,
    message:
      interactiveReplyId
        ? {
            kind: 'interactive_reply',
            reply_id: interactiveReplyId,
            reply_title: contentText ?? '',
            meta_message_id: message.id,
          }
        : {
            kind: 'text',
            text: contentText ?? message.text?.body ?? '',
            meta_message_id: message.id,
          },
    isFirstInboundMessage,
  })
  const flowConsumed = flowResult.consumed

  // Fire any automations that react to this webhook event. All dispatches
  // run here (not earlier) so the contact, conversation, and inbound
  // message all exist before any step — including send_message — runs.
  //
  // AWAITED, not fire-and-forget. The webhook route already runs this
  // inside after(), i.e. after Meta has its 200 OK. On serverless hosts
  // (Vercel) the function is frozen as soon as the after() promise
  // settles, so an un-awaited automation would stall mid-flight and only
  // resume when the next request wakes the instance (observed: replies
  // 30-40s late, or never). allSettled keeps one failing automation from
  // affecting the others.
  const inboundText = contentText ?? message.text?.body ?? ''
  const automationTriggers: (
    | 'new_contact_created'
    | 'first_inbound_message'
    | 'new_message_received'
    | 'keyword_match'
  )[] = []
  // Content-level triggers are suppressed when a flow consumed the
  // message — see the comment block above.
  if (!flowConsumed) {
    automationTriggers.push('new_message_received', 'keyword_match')
  }
  // new_contact_created fires only when the webhook just auto-created the
  // contact row. first_inbound_message fires whenever this is the contact's
  // first-ever customer-sent message — a superset that also catches
  // manually-imported contacts sending for the first time. We dispatch both
  // so users can pick whichever semantic they want; an automation that
  // listens to only one trigger runs only when that trigger matches.
  if (contactOutcome.wasCreated) automationTriggers.unshift('new_contact_created')
  if (isFirstInboundMessage) automationTriggers.unshift('first_inbound_message')
  await Promise.allSettled(
    automationTriggers.map((triggerType) =>
      runAutomationsForTrigger({
        userId,
        triggerType,
        contactId: contactRecord.id,
        context: {
          message_text: inboundText,
          conversation_id: conversation.id,
        },
      }).catch((err) => console.error('[automations] dispatch failed:', err)),
    ),
  )
}

async function parseMessageContent(
  message: WhatsAppMessage,
  accessToken: string
): Promise<{
  contentText: string | null
  mediaUrl: string | null
  mediaType: string | null
  /**
   * For interactive button / list replies: the stable id of the tapped
   * option (whatever we put on the button when sending). Used by the
   * Flows engine to advance the per-contact run; persisted to
   * `messages.interactive_reply_id` so the inbox bubble can render the
   * tap with the right affordance. Null for everything else.
   */
  interactiveReplyId: string | null
}> {
  // getMediaUrl signature is (mediaId, accessToken) — earlier code had
  // the args swapped, so every verification hit an invalid Meta URL and
  // fell through to the catch block, leaving mediaUrl as null. That's
  // why images showed up as empty bubbles in the inbox.
  const verifyAndBuildUrl = async (
    mediaId: string
  ): Promise<string | null> => {
    try {
      await getMediaUrl({ mediaId, accessToken })
      return `/api/whatsapp/media/${mediaId}`
    } catch (error) {
      console.error(
        `Failed to verify media ${mediaId} with Meta:`,
        error instanceof Error ? error.message : error
      )
      return null
    }
  }

  // Default shape — each case overrides only the fields it cares about.
  // Keeps the new `interactiveReplyId` field DRY across every return site.
  const empty = {
    contentText: null,
    mediaUrl: null,
    mediaType: null,
    interactiveReplyId: null,
  }

  switch (message.type) {
    case 'text':
      return { ...empty, contentText: message.text?.body || null }

    case 'image':
      if (message.image?.id) {
        return {
          ...empty,
          contentText: message.image.caption || null,
          mediaUrl: await verifyAndBuildUrl(message.image.id),
          mediaType: message.image.mime_type,
        }
      }
      return empty

    case 'video':
      if (message.video?.id) {
        return {
          ...empty,
          contentText: message.video.caption || null,
          mediaUrl: await verifyAndBuildUrl(message.video.id),
          mediaType: message.video.mime_type,
        }
      }
      return empty

    case 'document':
      if (message.document?.id) {
        return {
          ...empty,
          contentText:
            message.document.caption || message.document.filename || null,
          mediaUrl: await verifyAndBuildUrl(message.document.id),
          mediaType: message.document.mime_type,
        }
      }
      return empty

    case 'audio':
      if (message.audio?.id) {
        return {
          ...empty,
          mediaUrl: await verifyAndBuildUrl(message.audio.id),
          mediaType: message.audio.mime_type,
        }
      }
      return empty

    case 'sticker':
      // Stickers are images under the hood. Treat them as such so the
      // MessageBubble renders the <img>. The caller maps the DB
      // content_type to 'image' for the CHECK constraint.
      if (message.sticker?.id) {
        return {
          ...empty,
          mediaUrl: await verifyAndBuildUrl(message.sticker.id),
          mediaType: message.sticker.mime_type,
        }
      }
      return empty

    case 'location':
      if (message.location) {
        const loc = message.location
        const locationText = [loc.name, loc.address, `${loc.latitude},${loc.longitude}`]
          .filter(Boolean)
          .join(' - ')
        return { ...empty, contentText: locationText }
      }
      return empty

    case 'reaction':
      return { ...empty, contentText: message.reaction?.emoji || null }

    case 'interactive': {
      // The customer tapped a reply button or a list row on a message
      // we previously sent. Meta delivers `interactive.button_reply` for
      // 3-button messages and `interactive.list_reply` for list messages.
      // Use the human-readable title as contentText so the inbox bubble
      // renders the tap legibly ("Existing customer"), and stash the
      // stable id separately so the Flows engine can route on it.
      const reply =
        message.interactive?.button_reply ?? message.interactive?.list_reply
      if (reply?.id) {
        return {
          ...empty,
          contentText: reply.title || reply.id,
          interactiveReplyId: reply.id,
        }
      }
      return { ...empty, contentText: '[Interactive reply]' }
    }

    case 'button':
      // Quick-reply tap on a template message. Stored as plain text (the
      // button label) so the inbox shows "Yes" and keyword automations
      // can match it. No interactiveReplyId: template payloads are not
      // Flow button ids.
      return {
        ...empty,
        contentText: message.button?.text || message.button?.payload || null,
      }

    default:
      return {
        ...empty,
        contentText: `[Unsupported message type: ${message.type}]`,
      }
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ContactRow = any

interface ContactOutcome {
  contact: ContactRow
  /** True when this call created the row; drives new_contact_created
   *  automation dispatch in processMessage. */
  wasCreated: boolean
}

async function findOrCreateContact(
  userId: string,
  phone: string,
  name: string
): Promise<ContactOutcome | null> {
  // DB-side lookup by exact phone first (fast, indexed). If that misses,
  // fall back to a last-10-digits suffix match to handle trunk-prefix
  // variants (e.g. +1234567890 vs 1234567890). This avoids the previous
  // full-table-scan pattern that fetched ALL contacts into JS memory.
  const { data: exactMatch, error: exactErr } = await supabaseAdmin()
    .from('contacts')
    .select('*')
    .eq('user_id', userId)
    .eq('phone', phone)
    .maybeSingle()

  if (exactErr) {
    console.error('Error fetching contact by phone:', exactErr)
    return null
  }

  let existingContact: ContactRow | null = exactMatch ?? null

  if (!existingContact) {
    // Suffix match — last 10 digits, handles country-code variants.
    const suffix = phone.replace(/\D/g, '').slice(-10)
    if (suffix.length >= 7) {
      const { data: suffixMatches } = await supabaseAdmin()
        .from('contacts')
        .select('*')
        .eq('user_id', userId)
        .ilike('phone', `%${suffix}`)
        .limit(1)
      existingContact = suffixMatches?.[0] ?? null
    }
  }

  if (existingContact) {
    // Update name if it changed
    if (name && name !== existingContact.name) {
      await supabaseAdmin()
        .from('contacts')
        .update({ name, updated_at: new Date().toISOString() })
        .eq('id', existingContact.id)
    }
    return { contact: existingContact, wasCreated: false }
  }

  // Create new contact
  const { data: newContact, error: createError } = await supabaseAdmin()
    .from('contacts')
    .insert({
      user_id: userId,
      phone,
      name: name || phone,
    })
    .select()
    .single()

  if (createError) {
    console.error('Error creating contact:', createError)
    return null
  }

  return { contact: newContact, wasCreated: true }
}

async function findOrCreateConversation(userId: string, contactId: string) {
  // maybeSingle() returns null (not an error) for 0 rows —
  // .single() was throwing PGRST116 when no conversation existed yet,
  // silently dropping inbound messages for first-contact webhooks.
  const { data: existing, error: findError } = await supabaseAdmin()
    .from('conversations')
    .select('*')
    .eq('user_id', userId)
    .eq('contact_id', contactId)
    .maybeSingle()

  if (findError) {
    console.error('Error looking up conversation:', findError)
    return null
  }

  if (existing) return existing

  // Create new conversation
  const { data: newConv, error: createError } = await supabaseAdmin()
    .from('conversations')
    .insert({ user_id: userId, contact_id: contactId })
    .select()
    .single()

  if (createError) {
    console.error('Error creating conversation:', createError)
    return null
  }

  return newConv
}
