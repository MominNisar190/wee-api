/**
 * WEE API — Standalone BullMQ Worker Process
 *
 * Run:
 *   npm run worker
 *
 * Production (PM2):
 *   pm2 start "npm run worker" --name wee-worker --restart-delay=5000
 *
 * Production (systemd): see docs/worker-deployment.md
 *
 * What this does:
 *   - Starts 1 campaign worker (fans out broadcast → send jobs)
 *   - Starts N send workers (actually sends WhatsApp messages)
 *   - Logs queue health every 30 seconds
 *   - Handles SIGTERM/SIGINT for graceful shutdown
 *   - Exits with code 1 on Redis connection failure (triggers restart)
 *
 * This process is intentionally separate from the Next.js web server.
 * Never start workers inside Next.js API routes in production — the
 * process lifetime is not guaranteed.
 */

import { config as dotenvConfig } from 'dotenv'
import { resolve } from 'node:path'

// Load .env.local from the project root regardless of CWD.
// dotenv defaults to `.env`; we explicitly point at `.env.local`
// so `npm run worker` works from any directory.
dotenvConfig({ path: resolve(__dirname, '../.env.local') })
dotenvConfig({ path: resolve(__dirname, '../.env') }) // fallback

const SEND_WORKER_COUNT = Number(process.env.SEND_WORKER_COUNT ?? '3')
const HEALTH_LOG_INTERVAL_MS = 30_000
const WEBHOOK_RECOVERY_INTERVAL_MS = 30_000

async function main() {
  console.log('[worker] ═══════════════════════════════════════')
  console.log('[worker] WEE API Broadcast Worker starting up…')
  console.log(`[worker] PID: ${process.pid}`)
  console.log(`[worker] Node: ${process.version}`)
  console.log(`[worker] Send worker count: ${SEND_WORKER_COUNT}`)
  console.log('[worker] ═══════════════════════════════════════')

  // 1. Verify Redis is reachable before starting workers
  const { pingRedis, getRedisHealth } = await import('../src/lib/queue/redis')

  const alive = await pingRedis()
  const health = getRedisHealth()

  if (!health.configured) {
    console.error('[worker] FATAL: REDIS_URL is not set.')
    console.error('[worker] Set REDIS_URL in .env.local or your deployment environment.')
    console.error('[worker] Get the ioredis URL from: console.upstash.com → your DB → Details')
    process.exit(1)
  }

  if (!alive) {
    console.error('[worker] FATAL: Cannot reach Redis.')
    console.error(`[worker] State: ${health.state}`)
    console.error(`[worker] Error: ${health.error}`)
    console.error('[worker] Check your REDIS_URL and Upstash account status.')
    process.exit(1)
  }

  console.log('[worker] ✓ Redis connection verified')

  // 2. Start workers
  const { startCampaignWorker } = await import('../src/lib/queue/campaign-worker')
  const { startSendWorkers } = await import('../src/lib/queue/send-worker')

  const campaignWorker = startCampaignWorker()
  const sendWorkers = await startSendWorkers(SEND_WORKER_COUNT)

  console.log('[worker] ✓ Campaign worker started')
  console.log(`[worker] ✓ ${sendWorkers.length} send worker(s) started`)
  console.log('[worker] ✓ Waiting for jobs…')

  // 3. Periodic health log
  const { getSendQueue, getCampaignQueue } = await import('../src/lib/queue/broadcast-queue')

  const healthTimer = setInterval(async () => {
    try {
      const sendQueue     = getSendQueue()
      const campaignQueue = getCampaignQueue()

      const [
        sendWaiting, sendActive, sendFailed, sendCompleted,
        campaignWaiting, campaignActive,
      ] = await Promise.all([
        sendQueue.getWaitingCount(),
        sendQueue.getActiveCount(),
        sendQueue.getFailedCount(),
        sendQueue.getCompletedCount(),
        campaignQueue.getWaitingCount(),
        campaignQueue.getActiveCount(),
      ])

      const redisOk = await pingRedis()

      console.log(
        `[worker] health | redis=${redisOk ? 'ok' : 'ERR'} ` +
        `| campaign: waiting=${campaignWaiting} active=${campaignActive} ` +
        `| send: waiting=${sendWaiting} active=${sendActive} ` +
        `failed=${sendFailed} completed=${sendCompleted}`,
      )
    } catch (err) {
      console.error('[worker] health check error:', err instanceof Error ? err.message : err)
    }
  }, HEALTH_LOG_INTERVAL_MS)

  // 3b. Webhook recovery: re-process stored webhook events that were
  //     acknowledged to Meta but never finished (web process crashed or
  //     restarted, or processing failed). Requires migration 021.
  const { recoverWebhookEvents } = await import('../src/lib/whatsapp/webhook-processor')
  let recovering = false
  let lastPrune = 0
  const recoveryTimer = setInterval(async () => {
    if (recovering) return
    recovering = true
    try {
      const { claimed, processed } = await recoverWebhookEvents()
      if (claimed > 0) {
        console.log(`[worker] webhook recovery: claimed=${claimed} processed=${processed}`)
      }
      if (Date.now() - lastPrune > 6 * 60 * 60 * 1000) {
        lastPrune = Date.now()
        const { createClient } = await import('@supabase/supabase-js')
        const { error } = await createClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL!,
          process.env.SUPABASE_SERVICE_ROLE_KEY!,
        ).rpc('prune_webhook_tables')
        if (error) console.error('[worker] webhook prune failed:', error.message)
      }
    } catch (err) {
      console.error('[worker] webhook recovery error:', err instanceof Error ? err.message : err)
    } finally {
      recovering = false
    }
  }, WEBHOOK_RECOVERY_INTERVAL_MS)

  // 4. Graceful shutdown
  const shutdown = async (signal: string) => {
    console.log(`\n[worker] Received ${signal} — shutting down gracefully…`)
    clearInterval(healthTimer)
    clearInterval(recoveryTimer)

    try {
      await Promise.all([
        campaignWorker.close(),
        ...sendWorkers.map((w) => w.close()),
      ])
      console.log('[worker] All workers closed cleanly.')
    } catch (err) {
      console.error('[worker] Error during shutdown:', err)
    }

    process.exit(0)
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT',  () => shutdown('SIGINT'))

  // 5. Catch unhandled rejections — log and exit so the process manager
  //    (PM2/systemd) can restart cleanly rather than leaving a zombie.
  process.on('unhandledRejection', (reason) => {
    console.error('[worker] Unhandled rejection:', reason)
    shutdown('unhandledRejection')
  })

  process.on('uncaughtException', (err) => {
    console.error('[worker] Uncaught exception:', err)
    shutdown('uncaughtException')
  })
}

main().catch((err) => {
  console.error('[worker] Fatal startup error:', err)
  process.exit(1)
})
