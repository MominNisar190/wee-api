import { NextResponse } from 'next/server'
import { pingRedis, getRedisHealth } from '@/lib/queue/redis'

/**
 * GET /api/health/redis
 *
 * Public health-check for Redis connectivity.
 * Used by the broadcast status UI and deployment monitors.
 *
 * Response:
 *   200 { ok: true,  state: 'ready',        latency_ms: 12 }
 *   503 { ok: false, state: 'error'|'disconnected', error: '...', configured: false }
 */
export async function GET() {
  const health = getRedisHealth()

  if (!health.configured) {
    return NextResponse.json(
      {
        ok: false,
        state: 'not_configured',
        error: 'REDIS_URL environment variable is not set.',
        hint: 'Get your ioredis connection string from console.upstash.com → your DB → Details.',
      },
      { status: 503 },
    )
  }

  const start = Date.now()
  const alive = await pingRedis()
  const latency = Date.now() - start

  if (!alive) {
    return NextResponse.json(
      {
        ok: false,
        state: health.state,
        error: health.error ?? 'Redis did not respond to PING within 3s',
        configured: true,
        latency_ms: latency,
      },
      { status: 503 },
    )
  }

  return NextResponse.json({
    ok: true,
    state: 'ready',
    configured: true,
    latency_ms: latency,
  })
}
