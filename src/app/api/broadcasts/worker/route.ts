/**
 * GET /api/broadcasts/worker
 *
 * Long-running worker bootstrap endpoint.
 * Hit this once on server start (or via a cron) to spin up the
 * BullMQ workers. In production, run a dedicated worker process
 * instead (see scripts/worker.ts).
 *
 * Protected by WORKER_SECRET header.
 */
import { NextResponse } from 'next/server'
import { timingSafeEqual } from 'node:crypto'

let workersStarted = false

export async function GET(request: Request) {
  const expected = process.env.WORKER_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'WORKER_SECRET not configured' }, { status: 503 })
  }

  const supplied = request.headers.get('x-worker-secret') ?? ''
  const a = Buffer.from(expected)
  const b = Buffer.from(supplied)
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (workersStarted) {
    return NextResponse.json({ message: 'Workers already running' })
  }

  // Lazy import so workers only start when this endpoint is hit
  const { startCampaignWorker } = await import('@/lib/queue/campaign-worker')
  const { startSendWorkers } = await import('@/lib/queue/send-worker')

  startCampaignWorker()
  await startSendWorkers(3)
  workersStarted = true

  return NextResponse.json({ message: 'Workers started', workers: 3 })
}
