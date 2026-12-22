/**
 * Keep the shared inbox limited to broadcast messages that were actually
 * sent. The campaign worker writes an inbox copy of every broadcast message
 * before sending (so delivery webhooks can always find it). When that send
 * fails — at send time, later via a Meta `failed` status, or because the
 * broadcast was cancelled — the copy is removed again, and a conversation
 * that only existed for that message is removed with it.
 *
 * Only broadcast copies (broadcast_recipient_id set) are touched. A failed
 * message an agent typed in the inbox stays visible so the agent sees it.
 *
 * Best effort: errors are logged, never thrown, so inbox bookkeeping can
 * never fail a send job or a webhook.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

const CHUNK = 300

export async function removeBroadcastInboxCopies(
  db: Db,
  match: { recipientIds?: string[]; wamid?: string },
): Promise<number> {
  try {
    const rows: Array<{ id: string; conversation_id: string }> = []

    if (match.wamid) {
      const { data, error } = await db
        .from('messages')
        .select('id, conversation_id, broadcast_recipient_id')
        .eq('message_id', match.wamid)
      if (error) throw new Error(error.message)
      for (const r of data ?? []) if (r.broadcast_recipient_id) rows.push(r)
    }

    const ids = match.recipientIds ?? []
    for (let i = 0; i < ids.length; i += CHUNK) {
      const { data, error } = await db
        .from('messages')
        .select('id, conversation_id')
        .in('broadcast_recipient_id', ids.slice(i, i + CHUNK))
      if (error) throw new Error(error.message)
      rows.push(...(data ?? []))
    }

    if (rows.length === 0) return 0

    const messageIds = [...new Set(rows.map((r) => r.id))]
    for (let i = 0; i < messageIds.length; i += CHUNK) {
      const { error } = await db.from('messages').delete().in('id', messageIds.slice(i, i + CHUNK))
      if (error) throw new Error(error.message)
    }

    for (const conversationId of new Set(rows.map((r) => r.conversation_id))) {
      await tidyConversation(db, conversationId)
    }
    return messageIds.length
  } catch (err) {
    console.error('[inbox-cleanup] could not remove broadcast inbox copy:', err instanceof Error ? err.message : err)
    return 0
  }
}

/** Delete an emptied conversation, or point its preview at the latest remaining message. */
async function tidyConversation(db: Db, conversationId: string) {
  const { data: latest, error } = await db
    .from('messages')
    .select('content_text, content_type, created_at')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) throw new Error(error.message)

  const last = (latest ?? [])[0]
  if (!last) {
    const { error: delErr } = await db.from('conversations').delete().eq('id', conversationId)
    if (delErr) throw new Error(delErr.message)
    return
  }

  const { error: updErr } = await db
    .from('conversations')
    .update({
      last_message_text: last.content_text || `[${last.content_type}]`,
      last_message_at: last.created_at,
    })
    .eq('id', conversationId)
  if (updErr) throw new Error(updErr.message)
}
