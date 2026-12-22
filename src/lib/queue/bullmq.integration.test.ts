/**
 * Real BullMQ + Redis integration tests.
 *
 * Skipped unless REDIS_TEST_URL is set. Point it at a DISPOSABLE Redis
 * (local `redis-server`, a throwaway Upstash DB) — never production.
 * Each test uses a unique queue name and obliterates it afterwards.
 *
 *   REDIS_TEST_URL=redis://localhost:6379 npx vitest run bullmq.integration
 *
 * No Supabase or Meta calls are made.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { Queue, Worker, type Job } from 'bullmq'
import { isFinalAttemptInProcessor, isFinalAttemptInFailedEvent } from './attempts'
import { campaignJobId, sendJobId } from './broadcast-queue'

const url = process.env.REDIS_TEST_URL

function connection() {
  return {
    url: url!,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    ...(url!.startsWith('rediss://') ? { tls: { rejectUnauthorized: false } } : {}),
  }
}

describe.skipIf(!url)('BullMQ integration (real Redis)', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!()
  })

  function setup(name: string) {
    const queueName = `wee-test-${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const queue = new Queue(queueName, { connection: connection() })
    cleanups.push(async () => {
      await queue.obliterate({ force: true }).catch(() => {})
      await queue.close()
    })
    return { queue, queueName }
  }

  function startWorker(queueName: string, processor: (job: Job) => Promise<unknown>) {
    const worker = new Worker(queueName, processor, { connection: connection(), concurrency: 1 })
    cleanups.push(async () => { await worker.close() })
    return worker
  }

  it('attemptsMade is 0,1,2 inside the processor and the helper flags only the last run', async () => {
    const { queue, queueName } = setup('attempts')
    const seen: Array<{ attemptsMade: number; final: boolean }> = []

    const done = new Promise<{ attemptsMade: number; finalInEvent: boolean }>((resolve) => {
      const worker = startWorker(queueName, async (job) => {
        seen.push({
          attemptsMade: job.attemptsMade,
          final: isFinalAttemptInProcessor(job.attemptsMade, job.opts.attempts),
        })
        throw new Error('transient')
      })
      worker.on('failed', (job) => {
        if (job && isFinalAttemptInFailedEvent(job.attemptsMade, job.opts.attempts)) {
          resolve({ attemptsMade: job.attemptsMade, finalInEvent: true })
        }
      })
    })

    await queue.add('t', {}, { attempts: 3, backoff: { type: 'fixed', delay: 50 } })
    const result = await done

    expect(seen).toEqual([
      { attemptsMade: 0, final: false },
      { attemptsMade: 1, final: false },
      { attemptsMade: 2, final: true },
    ])
    expect(result).toEqual({ attemptsMade: 3, finalInEvent: true })
  }, 20_000)

  it('a processor that returns on the final attempt completes the job (no extra retry)', async () => {
    const { queue, queueName } = setup('final-return')
    let runs = 0
    const completed = new Promise<void>((resolve) => {
      const worker = startWorker(queueName, async (job) => {
        runs++
        if (!isFinalAttemptInProcessor(job.attemptsMade, job.opts.attempts)) throw new Error('retry me')
        return 'gave-up-cleanly'
      })
      worker.on('completed', () => resolve())
    })
    await queue.add('t', {}, { attempts: 3, backoff: { type: 'fixed', delay: 50 } })
    await completed
    expect(runs).toBe(3)
  }, 20_000)

  it('deterministic jobId prevents a duplicate send job while the first exists', async () => {
    const { queue } = setup('dedupe')
    const a = await queue.add('send', { n: 1 }, { jobId: sendJobId('recipient-123') })
    const b = await queue.add('send', { n: 2 }, { jobId: sendJobId('recipient-123') })
    expect(a.id).toBe(b.id)
    expect(await queue.getWaitingCount()).toBe(1)
  })

  it('a delayed (scheduled) job does not run before its delay and runs after it', async () => {
    const { queue, queueName } = setup('delayed')
    const startedAt = Date.now()
    const ran = new Promise<number>((resolve) => {
      startWorker(queueName, async () => { resolve(Date.now() - startedAt) })
    })
    await queue.add('campaign', {}, { jobId: campaignJobId('b1'), delay: 1_500 })
    expect(await queue.getDelayedCount()).toBe(1)
    const elapsed = await ran
    expect(elapsed).toBeGreaterThanOrEqual(1_400)
  }, 20_000)

  it('removing a delayed job (cancel) means it never runs', async () => {
    const { queue, queueName } = setup('cancel')
    let ran = false
    startWorker(queueName, async () => { ran = true })
    await queue.add('campaign', {}, { jobId: campaignJobId('b2'), delay: 1_000 })
    expect(await queue.remove(campaignJobId('b2'))).toBe(1)
    await new Promise((r) => setTimeout(r, 2_000))
    expect(ran).toBe(false)
  }, 20_000)

  it('a job left active by a crashed worker is recovered by a new worker', async () => {
    const { queue, queueName } = setup('recovery')
    // Worker 1 takes the job and never finishes (simulated crash: we close
    // it without letting the processor resolve, then a short lockDuration
    // lets the stalled-job checker hand the job to worker 2).
    let release: () => void = () => {}
    const w1 = new Worker(queueName, () => new Promise<void>((r) => { release = r }), {
      connection: connection(),
      lockDuration: 1_000,
      stalledInterval: 500,
    })
    const picked = new Promise<void>((resolve) => w1.on('active', () => resolve()))
    await queue.add('t', {}, { attempts: 3 })
    await picked
    await w1.close(true) // force-close: lock is not released cleanly
    release()

    const recovered = new Promise<void>((resolve) => {
      const w2 = new Worker(queueName, async () => 'ok', {
        connection: connection(),
        lockDuration: 1_000,
        stalledInterval: 500,
      })
      cleanups.push(async () => { await w2.close() })
      w2.on('completed', () => resolve())
    })
    await recovered
    expect(await queue.getCompletedCount()).toBe(1)
  }, 30_000)
})
