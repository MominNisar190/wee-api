/**
 * Shared Redis connection for BullMQ.
 *
 * Upstash provides two connection styles:
 *   1. REST API  (UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN)
 *      → used by @upstash/redis, NOT compatible with BullMQ/ioredis
 *
 *   2. TCP/TLS   (REDIS_URL = rediss://:<password>@<host>:6379)
 *      → required by BullMQ/ioredis — this is what we use
 *
 * To get the TCP URL from Upstash:
 *   console.upstash.com → your DB → Details tab → copy "ioredis" connection string
 *   It looks like: rediss://default:<PASSWORD>@concise-boxer-93922.upstash.io:6379
 *
 * Add to .env.local:
 *   REDIS_URL=rediss://default:<PASSWORD>@concise-boxer-93922.upstash.io:6379
 */
import IORedis from 'ioredis'

let _redis: IORedis | null = null

export function getRedis(): IORedis {
  if (_redis) return _redis

  const url = process.env.REDIS_URL

  if (!url) {
    throw new Error(
      '[Redis] REDIS_URL is not set.\n' +
      'Get it from: console.upstash.com → your DB → Details → ioredis\n' +
      'Format: rediss://default:<PASSWORD>@concise-boxer-93922.upstash.io:6379\n' +
      'Add it to .env.local as REDIS_URL=...',
    )
  }

  _redis = new IORedis(url, {
    maxRetriesPerRequest: null, // required by BullMQ
    enableReadyCheck: false,
    tls: url.startsWith('rediss://') ? {} : undefined,
  })

  _redis.on('error', (err) => {
    console.error('[Redis] Connection error:', err.message)
  })

  _redis.on('connect', () => {
    console.log('[Redis] Connected to Upstash')
  })

  return _redis
}
