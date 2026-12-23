/**
 * POST /api/broadcasts/[id]/launch
 *
 * Starts a saved (status 'draft') broadcast:
 *   - scheduled_at still in the future → status 'scheduled', BullMQ
 *     delayed campaign job that fires at that time;
 *   - otherwise → status 'queued', campaign job runs now.
 *
 * The status flip is guarded on status = 'draft', so a double click or two
 * tabs cannot start the same broadcast twice (the campaign jobId is also
 * deterministic). If the queue is unreachable the broadcast goes back to
 * 'draft' so it can be started again.
 *
 * Uses the caller's session client, so RLS enforces ownership on top of
 * the explicit user_id filter.
 */
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { enqueueCampaign } from '@/lib/queue/broadcast-queue'
import { parseScheduledAt } from '@/lib/broadcasts/schedule'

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
      .select('id, status, scheduled_at, total_recipients')
      .eq('id', broadcastId)
      .eq('user_id', user.id)
      .maybeSingle()
    if (bcErr) {
      return NextResponse.json({ error: 'Failed to load broadcast' }, { status: 500 })
    }
    if (!broadcast) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    if (broadcast.status !== 'draft') {
      return NextResponse.json(
        { error: `This broadcast is already ${broadcast.status}` },
        { status: 409 },
      )
    }
    if (!broadcast.total_recipients) {
      return NextResponse.json(
        { error: 'This draft has no recipients. Create a new broadcast to choose an audience.' },
        { status: 400 },
      )
    }

    // A schedule time that has passed while the broadcast sat saved means
    // "send now" rather than an error the user cannot fix from here.
    const schedule = parseScheduledAt(broadcast.scheduled_at)
    const delayMs = schedule.ok && schedule.scheduled ? schedule.delayMs : 0
    const scheduled = delayMs > 0
    const nextStatus = scheduled ? 'scheduled' : 'queued'

    const { data: flipped, error: flipErr } = await supabase
      .from('broadcasts')
      .update({ status: nextStatus, scheduled_at: scheduled ? broadcast.scheduled_at : null })
      .eq('id', broadcastId)
      .eq('user_id', user.id)
      .eq('status', 'draft')
      .select('id')
    if (flipErr) {
      return NextResponse.json({ error: 'Failed to start broadcast' }, { status: 500 })
    }
    if (!flipped || flipped.length === 0) {
      return NextResponse.json({ error: 'This broadcast was already started' }, { status: 409 })
    }

    try {
      await enqueueCampaign(broadcastId, user.id, delayMs)
    } catch (err) {
      console.error('[broadcasts/launch] enqueue failed:', err)
      await supabase
        .from('broadcasts')
        .update({ status: 'draft' })
        .eq('id', broadcastId)
        .eq('status', nextStatus)
      return NextResponse.json(
        { error: 'Could not reach the send queue. Nothing was sent — check the worker and Redis, then try again.' },
        { status: 503 },
      )
    }

    return NextResponse.json({
      success: true,
      status: nextStatus,
      scheduledAt: scheduled ? broadcast.scheduled_at : null,
    })
  } catch (err) {
    console.error('[broadcasts/launch] error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal error' },
      { status: 500 },
    )
  }
}
