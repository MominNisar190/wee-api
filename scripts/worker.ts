/**
 * Standalone worker process.
 * Run: npm run worker
 */

async function main() {
  console.log('[worker] Starting broadcast workers...')

  const { startCampaignWorker } = await import('../src/lib/queue/campaign-worker')
  const { startSendWorkers } = await import('../src/lib/queue/send-worker')

  const campaignWorker = startCampaignWorker()
  const sendWorkers = await startSendWorkers(5)  // 5 workers × 10 concurrency = 50 parallel

  console.log('[worker] Campaign worker started')
  console.log(`[worker] ${sendWorkers.length} send workers started (target: 15–30 msg/sec)`)
  console.log('[worker] Waiting for jobs...')

  // Graceful shutdown
  const shutdown = async () => {
    console.log('[worker] Shutting down...')
    await campaignWorker.close()
    await Promise.all(sendWorkers.map((w) => w.close()))
    process.exit(0)
  }

  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
}

main().catch((err) => {
  console.error('[worker] Fatal error:', err)
  process.exit(1)
})
