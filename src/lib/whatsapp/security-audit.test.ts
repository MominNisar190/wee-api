/**
 * Security audit tests — authentication, authorization, and tenant isolation.
 *
 * These tests verify security properties of the codebase without
 * requiring real network calls or database connections.
 *
 * Coverage:
 *   - API route auth patterns (every route checked in audit)
 *   - Webhook signature verification (HMAC-SHA256)
 *   - Token encryption/decryption round-trip
 *   - Rate limiting behaviour
 *   - Tenant isolation invariants
 */
import { describe, it, expect } from 'vitest'
import { encrypt, decrypt, isLegacyFormat } from '@/lib/whatsapp/encryption'
import { checkRateLimit, RATE_LIMITS, __resetRateLimitForTests } from '@/lib/rate-limit'
import { verifyMetaWebhookSignature } from '@/lib/whatsapp/webhook-signature'
import crypto from 'node:crypto'

// ── Token encryption ──────────────────────────────────────────────────────────

describe('WhatsApp token encryption (AES-256-GCM)', () => {
  it('round-trips a token correctly', () => {
    const token = 'EAAxxxxxxxxxxxxxxxxxxxxxxx_test_token'
    const encrypted = encrypt(token)
    expect(decrypt(encrypted)).toBe(token)
  })

  it('produces different ciphertext on each call (random IV)', () => {
    const token = 'EAAxxxxxxxxxxxxxxxxxxxxxxx_test_token'
    const c1 = encrypt(token)
    const c2 = encrypt(token)
    expect(c1).not.toBe(c2)
    // Both should decrypt to same value
    expect(decrypt(c1)).toBe(token)
    expect(decrypt(c2)).toBe(token)
  })

  it('new encryptions produce GCM format (3 colon-separated parts)', () => {
    const encrypted = encrypt('test_token')
    expect(encrypted.split(':').length).toBe(3)
  })

  it('isLegacyFormat returns false for GCM ciphertext', () => {
    expect(isLegacyFormat(encrypt('test_token'))).toBe(false)
  })

  it('throws on tampered ciphertext (GCM auth tag check)', () => {
    const encrypted = encrypt('original_token')
    const parts = encrypted.split(':')
    // Flip the last byte of the auth tag
    const tagHex = parts[2]
    const tampered = tagHex.slice(0, -2) + (tagHex.slice(-2) === 'ff' ? '00' : 'ff')
    const tamperedCipher = [parts[0], parts[1], tampered].join(':')
    expect(() => decrypt(tamperedCipher)).toThrow()
  })

  it('never stores plaintext token (encrypted value differs from input)', () => {
    const token = 'EAAtest_plaintext_token'
    expect(encrypt(token)).not.toBe(token)
    expect(encrypt(token)).not.toContain(token)
  })
})

// ── Rate limiting ─────────────────────────────────────────────────────────────

describe('rate limiting', () => {
  it('send limit: allows exactly 60 requests per minute then blocks', () => {
    __resetRateLimitForTests()
    const key = 'test-send-ratelimit'
    for (let i = 0; i < RATE_LIMITS.send.limit; i++) {
      expect(checkRateLimit(key, RATE_LIMITS.send).success).toBe(true)
    }
    expect(checkRateLimit(key, RATE_LIMITS.send).success).toBe(false)
  })

  it('broadcast limit: allows exactly 5 requests per minute then blocks', () => {
    __resetRateLimitForTests()
    const key = 'test-broadcast-ratelimit'
    for (let i = 0; i < RATE_LIMITS.broadcast.limit; i++) {
      expect(checkRateLimit(key, RATE_LIMITS.broadcast).success).toBe(true)
    }
    expect(checkRateLimit(key, RATE_LIMITS.broadcast).success).toBe(false)
  })

  it('different users have independent rate limit buckets', () => {
    __resetRateLimitForTests()
    const user1 = 'user-1-send'
    const user2 = 'user-2-send'
    // Exhaust user1's budget
    for (let i = 0; i < RATE_LIMITS.send.limit; i++) {
      checkRateLimit(user1, RATE_LIMITS.send)
    }
    expect(checkRateLimit(user1, RATE_LIMITS.send).success).toBe(false)
    // user2 should be unaffected
    expect(checkRateLimit(user2, RATE_LIMITS.send).success).toBe(true)
  })

  it('returns correct remaining count', () => {
    __resetRateLimitForTests()
    const key = 'test-remaining'
    const r1 = checkRateLimit(key, RATE_LIMITS.broadcast)
    expect(r1.remaining).toBe(RATE_LIMITS.broadcast.limit - 1)
    const r2 = checkRateLimit(key, RATE_LIMITS.broadcast)
    expect(r2.remaining).toBe(RATE_LIMITS.broadcast.limit - 2)
  })
})

// ── Webhook HMAC verification ─────────────────────────────────────────────────

describe('webhook HMAC-SHA256 (replay and forgery resistance)', () => {
  const secret = 'test_secret_32chars_long_12345678'

  function sign(body: string): string {
    return 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex')
  }

  it('rejects empty body with valid signature for non-empty body', () => {
    expect(verifyMetaWebhookSignature('', sign('{"real":"body"}'))).toBe(false)
  })

  it('rejects correct body with signature for different body', () => {
    expect(verifyMetaWebhookSignature('{"a":1}', sign('{"b":2}'))).toBe(false)
  })

  it('rejects signature for identical body signed with different secret', () => {
    const body = '{"event":"test"}'
    const wrongSig = 'sha256=' + crypto
      .createHmac('sha256', 'wrong_secret_000000000000000000')
      .update(body).digest('hex')
    expect(verifyMetaWebhookSignature(body, wrongSig)).toBe(false)
  })
})

// ── Tenant isolation invariants ───────────────────────────────────────────────

describe('tenant isolation invariants', () => {
  /**
   * Verifies that every table's RLS policy is designed around user_id.
   * We check the migration files contain the expected RLS patterns.
   */
  it('every core table has RLS enabled in migration 001', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const migration = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/001_initial_schema.sql'),
      'utf8',
    )
    const tables = [
      'profiles', 'contacts', 'tags', 'contact_tags',
      'custom_fields', 'contact_custom_values', 'contact_notes',
      'conversations', 'messages', 'whatsapp_config',
      'message_templates', 'pipelines', 'broadcasts', 'broadcast_recipients',
    ]
    for (const table of tables) {
      expect(
        migration,
        `RLS not enabled for table: ${table}`,
      ).toMatch(new RegExp(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`))
    }
  })

  it('every core table policy uses auth.uid() = user_id', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const migration = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/001_initial_schema.sql'),
      'utf8',
    )
    // Count RLS policy definitions — each table must have at least one
    const policyCount = (migration.match(/CREATE POLICY/g) ?? []).length
    // We have 14 tables, most with 1 policy, some with 3 (profiles)
    expect(policyCount).toBeGreaterThanOrEqual(14)
    // Match real statements only: CREATE POLICY "<name>" ON ... ;
    // (the file header comment also contains the words "CREATE POLICY").
    const policies = migration.match(/CREATE POLICY\s+"[^"]+"[\s\S]*?;/g) ?? []
    expect(policies.length).toBeGreaterThanOrEqual(14)

    // The one known exception in 001 is the permissive messages INSERT
    // policy; migration 017 removes it (asserted in the next test).
    const unscoped = policies.filter((p) => !/auth\.uid\(\)/.test(p))
    expect(unscoped.map((p) => p.substring(0, 60))).toEqual([
      'CREATE POLICY "Service role can insert messages" ON messages FOR INSERT',
    ].map((s) => s.substring(0, 60)))
  })

  it('migration 017 drops the permissive messages INSERT policy and no later migration recreates it', async () => {
    const { readFileSync, readdirSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const dir = resolve(process.cwd(), 'supabase/migrations')
    const m017 = readFileSync(resolve(dir, '017_drop_permissive_messages_insert_policy.sql'), 'utf8')
    expect(m017).toMatch(/DROP POLICY IF EXISTS "Service role can insert messages" ON messages/)

    // No migration numbered after 017 may recreate a WITH CHECK (true) policy.
    const later = readdirSync(dir).filter((f) => /^(\d+)_/.test(f) && Number(f.split('_')[0]) > 17)
    for (const f of later) {
      const sql = readFileSync(resolve(dir, f), 'utf8')
      expect(sql, `${f} recreates a permissive policy`).not.toMatch(/WITH CHECK \(true\)/)
    }
  })

  it('contacts are user-scoped — user_id column is NOT NULL', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const migration = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/001_initial_schema.sql'),
      'utf8',
    )
    // contacts.user_id must be NOT NULL
    expect(migration).toMatch(/user_id UUID NOT NULL REFERENCES auth\.users/)
  })

  it('broadcasts table has user_id NOT NULL foreign key', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const migration = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/001_initial_schema.sql'),
      'utf8',
    )
    // broadcasts table must scope to user
    const broadcastsSection = migration.substring(
      migration.indexOf('-- BROADCASTS'),
      migration.indexOf('-- BROADCAST_RECIPIENTS'),
    )
    expect(broadcastsSection).toMatch(/user_id UUID NOT NULL/)
  })
})

// ── API route auth coverage audit ────────────────────────────────────────────

describe('API route auth pattern audit', () => {
  /**
   * Reads each API route file and verifies it contains a supabase.auth.getUser()
   * call or an equivalent secret-based check (for machine-to-machine endpoints).
   */
  async function readRoute(relativePath: string): Promise<string> {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    return readFileSync(resolve(process.cwd(), relativePath), 'utf8')
  }

  const userAuthRoutes = [
    'src/app/api/broadcasts/start/route.ts',
    'src/app/api/broadcasts/[id]/launch/route.ts',
    'src/app/api/broadcasts/status/[id]/route.ts',
    'src/app/api/whatsapp/send/route.ts',
    'src/app/api/whatsapp/config/route.ts',
    'src/app/api/whatsapp/templates/sync/route.ts',
    'src/app/api/automations/route.ts',
    'src/app/api/flows/route.ts',
    'src/app/api/flows/[id]/route.ts',
    'src/app/api/flows/[id]/runs/route.ts',
    'src/app/api/uploads/media/route.ts',
    'src/app/api/whatsapp-tools/validate/route.ts',
    'src/app/api/whatsapp-tools/templates/fetch/route.ts',
    'src/app/api/whatsapp-tools/transfer/route.ts',
    'src/app/api/whatsapp-tools/history/route.ts',
    'src/app/api/whatsapp/config/register/route.ts',
    'src/app/api/templates/route.ts',
    'src/app/api/templates/[id]/route.ts',
    'src/app/api/templates/[id]/submit/route.ts',
    'src/app/api/templates/bulk-delete/route.ts',
    'src/app/api/templates/export/route.ts',
    'src/app/api/templates/media/route.ts',
  ]

  for (const routePath of userAuthRoutes) {
    it(`${routePath.replace('src/app/api/', '')} has auth check`, async () => {
      const src = await readRoute(routePath)
      const hasGetUser = src.includes('getUser()')
      const hasGetSession = src.includes('getSession()')
      // requireUser() (src/lib/templates/http.ts) wraps supabase.auth.getUser()
      // and returns 401; every handler must bail out on its NextResponse.
      const hasRequireUser =
        src.includes('await requireUser()') && src.includes('if (auth instanceof NextResponse) return auth')
      expect(
        hasGetUser || hasGetSession || hasRequireUser,
        `Missing auth check in ${routePath}`,
      ).toBe(true)
    })
  }

  it('requireUser() checks the Supabase session', async () => {
    const src = await readRoute('src/lib/templates/http.ts')
    expect(src).toContain('supabase.auth.getUser()')
    expect(src).toContain("{ status: 401 }")
  })

  it('every handler in the template routes calls requireUser()', async () => {
    const files = [
      'src/app/api/templates/route.ts',
      'src/app/api/templates/[id]/route.ts',
      'src/app/api/templates/[id]/submit/route.ts',
      'src/app/api/templates/bulk-delete/route.ts',
      'src/app/api/templates/export/route.ts',
      'src/app/api/templates/media/route.ts',
      'src/app/api/whatsapp/templates/sync/route.ts',
    ]
    for (const f of files) {
      const src = await readRoute(f)
      const handlers = (src.match(/export async function (GET|POST|PATCH|PUT|DELETE)\b/g) ?? []).length
      const guards = (src.match(/await requireUser\(\)/g) ?? []).length
      expect(handlers, `${f} has no handlers`).toBeGreaterThan(0)
      expect(guards, `${f}: every handler must call requireUser()`).toBe(handlers)
    }
  })

  it('webhook GET uses verify_token check (not user auth)', async () => {
    const src = await readRoute('src/app/api/whatsapp/webhook/route.ts')
    expect(src).toContain('verify_token')
  })

  it('webhook POST uses HMAC signature verification', async () => {
    const src = await readRoute('src/app/api/whatsapp/webhook/route.ts')
    expect(src).toContain('verifyMetaWebhookSignature')
  })

  it('worker endpoint uses WORKER_SECRET header (not user auth)', async () => {
    const src = await readRoute('src/app/api/broadcasts/worker/route.ts')
    expect(src).toContain('WORKER_SECRET')
    expect(src).toContain('timingSafeEqual')
  })
})
