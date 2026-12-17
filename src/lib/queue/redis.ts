/**
 * Redis configuration for BullMQ and direct ioredis usage.
 *
 * BullMQ bundles its own ioredis version. Passing an ioredis instance
 * from the top-level package causes TypeScript type conflicts between
 * the two versions. We therefore expose two helpers:
 *
 *   getRedisConnection() — returns { connection: { url } } options for
 *     BullMQ Queue / Worker constructors. BullMQ manages its own pool.
 *
 *   getRedis() — returns a shared ioredis instance for direct use
 *     (adaptive-rate state, config caching, etc.)
 *
 * Connection guide (Upstash):
 *   console.upstash.com → your database → Details tab → "ioredis"
 *   Copy the string: rediss://default:<PASSWORD>@<HOST>.upstash.io:6379
 *   Add to .env.local: REDIS_URL=rediss://default:...
 *
 * NOTE: Do NOT use the REST URL (UPSTASH_REDIS_REST_URL) — that is for
 * @upstash/redis and is NOT compatible with ioredis / BullMQ.
 */
import IORedis from 'ioredis'

// ── BullMQ connection options ─────────────────────────────────────────────
// BullMQ accepts { url } and manages its own ioredis instance internally,
// avoiding the dual-ioredis version type conflict.

export interface BullMQConnection {
  url: string
  maxRetriesPerRequest: null
  enableReadyCheck: boolean
  tls?: object
}

function getRedisUrl(): string {
  const url = process.env.REDIS_URL
  if (!url) {
    throw new Error(
      '[Redis] REDIS_URL is not set.\n' +
      'Get it from: console.upstash.com → your DB → Details → ioredis\n' +
      'Format: rediss://default:<PASSWORD>@<HOST>.upstash.io:6379\n' +
      'Add to .env.local as REDIS_URL=...',
    )
  }
  return url
}

/**
 * Returns the connection options object for BullMQ Queue, Worker,
 * QueueEvents constructors. BullMQ will create and manage its own
 * internal ioredis connection from these options.
 */
export function getBullMQConnection(): BullMQConnection {
  const url = getRedisUrl()
  return {
    url,
    maxRetriesPerRequest: null,  // required by BullMQ
    enableReadyCheck: false,     // required by BullMQ
    ...(url.startsWith('rediss://') ? { tls: { rejectUnauthorized: false } } : {}),
  }
}

// ── Direct ioredis instance for non-BullMQ use ────────────────────────────
// Used by: adaptive-rate.ts (rate state), send-worker (config cache)

let _redis: IORedis | null = null
let _connectionState: 'disconnected' | 'connecting' | 'ready' | 'error' = 'disconnected'
let _lastError: string | null = null

export function getRedis(): IORedis {
  if (_redis && (_connectionState === 'ready' || _connectionState === 'connecting')) {
    return _redis
  }

  const url = getRedisUrl()
  _connectionState = 'connecting'

  _redis = new IORedis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    tls: url.startsWith('rediss://') ? { rejectUnauthorized: false } : undefined,
    retryStrategy(times) {
      const delay = Math.min(500 * Math.pow(2, times - 1), 30_000)
      console.warn(`[Redis] Reconnecting in ${delay}ms (attempt ${times})`)
      return delay
    },
    reconnectOnError(err) {
      return err.message.includes('READONLY')
    },
  })

  _redis.on('connect', () => { _connectionState = 'connecting' })
  _redis.on('ready',   () => { _connectionState = 'ready'; _lastError = null; console.log('[Redis] Ready') })
  _redis.on('error',   (err) => { _connectionState = 'error'; _lastError = err.message; console.error('[Redis] Error:', err.message) })
  _redis.on('close',   () => { _connectionState = 'disconnected'; console.warn('[Redis] Connection closed') })

  return _redis
}

/** Current health snapshot — never throws. */
export function getRedisHealth(): {
  state: typeof _connectionState
  error: string | null
  configured: boolean
} {
  return {
    state: _connectionState,
    error: _lastError,
    configured: !!process.env.REDIS_URL,
  }
}

/**
 * Ping Redis — returns true if healthy, false otherwise.
 * Safe to call from health endpoints; never throws.
 */
export async function pingRedis(): Promise<boolean> {
  try {
    if (!process.env.REDIS_URL) return false
    const r = getRedis()
    const result = await Promise.race([
      r.ping(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('ping timeout')), 3_000),
      ),
    ])
    return result === 'PONG'
  } catch {
    return false
  }
}
