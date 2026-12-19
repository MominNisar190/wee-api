/**
 * POST /api/broadcasts/[id]/cancel
 *
 * Stops a queued, scheduled or sending broadcast.
 *
 *   1. Broadcast status → 'cancelled' (only from a cancellable status).
 *   2. Every recipient still 'pending' → 'cancelled'.
 *   3. Their inbox copies (still 'sending') → 'failed'.
 *   4. Queued BullMQ jobs are removed (best-effort).
 *
 * Messages already accepted by Meta cannot be recalled; those recipients
 * keep their sent/delivered status. Workers re-check recipient status
 * before every send, so a job that slips past step 4 still won't send.
 *
 * Uses the caller's session client (not the service role), so RLS
 * enforces ownership on every write in addition to the explicit
 * user_id filter.
 */
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { isCancellable } from '@/lib/broadcasts/schedule'
import { removeBroadcastJobs } from '@/lib/queue/broadcast-queue'

const CHUNK = 500

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id: broadcastId } = await params
    const supabase = await createClient()
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { data: broadcast, error: bcErr } = await supabase
      .from('broadcasts')
      .select('id, status')
      .eq('id', broadcastId)
      .eq('user_id', user.id)
      .maybeSingle()
    if (bcErr) {
      return NextResponse.json({ error: 'Failed to load broadcast' }, { status: 500 })
    }
    if (!broadcast) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    if (!isCancellable(broadcast.status)) {
      return NextResponse.json(
        { error: `A ${broadcast.status} broadcast cannot be cancelled` },
        { status: 409 },
      )
    }

    // 1. Flip the broadcast first so the campaign worker and finalizer stop
    //    touching it. The status guard makes concurrent finishes safe: if a
    //    worker finalized it a moment ago, this matches zero rows.
    const { data: flipped, error: flipErr } = await supabase
      .from('broadcasts')
      .update({ status: 'cancelled' })
      .eq('id', broadcastId)
      .eq('user_id', user.id)
      .in('status', ['queued', 'scheduled', 'sending', 'paused'])
      .select('id')
    if (flipErr) {
      return NextResponse.json({ error: 'Failed to cancel broadcast' }, { status: 500 })
    }
    if (!flipped || flipped.length === 0) {
      return NextResponse.json(
        { error: 'Broadcast finished before it could be cancelled' },
        { status: 409 },
      )
    }

    // 2. Cancel recipients that haven't been sent yet.
    const { data: cancelledRows, error: recErr } = await supabase
      .from('broadcast_recipients')
      .update({ status: 'cancelled', error_message: 'Cancelled by user' })
      .eq('broadcast_id', broadcastId)
      .eq('status', 'pending')
      .select('id')
    if (recErr) {
      return NextResponse.json(
        { error: `Broadcast cancelled, but recipients could not be updated: ${recErr.message}` },
        { status: 500 },
      )
    }
    const recipientIds = (cancelledRows ?? []).map((r: { id: string }) => r.id)

    // 3. Inbox copies of cancelled sends → failed (so they don't show 'sending').
    for (let i = 0; i < recipientIds.length; i += CHUNK) {
      const { error: inboxErr } = await supabase
        .from('messages')
        .update({ status: 'failed' })
        .in('broadcast_recipient_id', recipientIds.slice(i, i + CHUNK))
        .eq('status', 'sending')
      if (inboxErr) {
        console.error('[broadcasts/cancel] inbox update failed:', inboxErr.message)
        break
      }
    }

    // 4. Remove queued jobs. If Redis is unreachable the cancel still holds:
    //    workers skip any recipient that is no longer 'pending'.
    let jobsRemoved = 0
    let queueError: string | null = null
    try {
      jobsRemoved = await removeBroadcastJobs(broadcastId, recipientIds)
    } catch (err) {
      queueError = err instanceof Error ? err.message : 'Queue unavailable'
      console.warn('[broadcasts/cancel] job removal skipped:', queueError)
    }

    return NextResponse.json({
      success: true,
      cancelledRecipients: recipientIds.length,
      jobsRemoved,
      queueError,
    })
  } catch (err) {
    console.error('[broadcasts/cancel] error:', err)
    return NextResponse.json({ error: 'Internal error' }, { status: 500 })
  }
}
