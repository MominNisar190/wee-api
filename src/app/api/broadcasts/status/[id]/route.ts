/**
 * GET /api/broadcasts/status/[id]
 *
 * Returns real-time campaign progress for the frontend polling loop.
 * Includes queue depth from BullMQ + DB aggregate counts.
 */
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getSendQueue } from '@/lib/queue/broadcast-queue'

export async function GET(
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

    const { data: broadcast, error } = await supabase
      .from('broadcasts')
      .select('*')
      .eq('id', broadcastId)
      .eq('user_id', user.id)
      .single()

    if (error || !broadcast) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }

    // Queue depth — how many send jobs are still waiting
    let queuedJobs = 0
    let activeJobs = 0
    try {
      const sendQueue = getSendQueue()
      queuedJobs = await sendQueue.getWaitingCount()
      activeJobs = await sendQueue.getActiveCount()
    } catch {
      // Redis may not be available in all environments — degrade gracefully
    }

    const total = broadcast.total_recipients || 1
    const processed = broadcast.sent_count + broadcast.failed_count
    const progressPct = Math.round((processed / total) * 100)

    return NextResponse.json({
      id: broadcast.id,
      status: broadcast.status,
      total_recipients: broadcast.total_recipients,
      sent_count: broadcast.sent_count,
      delivered_count: broadcast.delivered_count,
      read_count: broadcast.read_count,
      replied_count: broadcast.replied_count,
      failed_count: broadcast.failed_count,
      progress_pct: progressPct,
      queued_jobs: queuedJobs,
      active_jobs: activeJobs,
    })
  } catch (err) {
    console.error('[broadcasts/status] error:', err)
    return NextResponse.json({ error: 'Internal error' }, { status: 500 })
  }
}
