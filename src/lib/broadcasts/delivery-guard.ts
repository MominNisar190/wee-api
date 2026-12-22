/**
 * Delivery guard for broadcasts.
 *
 * Before a campaign fans out, look at each contact's recent broadcast
 * history and skip the ones Meta has just told us will fail again:
 *
 *   131026  "Message undeliverable" — the number has no WhatsApp account
 *           (or cannot receive). Re-sending only adds failures and hurts
 *           the sender's quality rating. Skipped for 30 days.
 *
 *   131049  "Not delivered to maintain healthy ecosystem engagement" —
 *           Meta's per-user marketing cap. Meta advises against retrying
 *           immediately. Skipped for 3 days, then tried again.
 *
 * This does not bypass any Meta limit; it only avoids sending messages
 * that are known to fail.
 */

export const SKIP_RULES = [
  { code: 131026, days: 30, label: 'number not on WhatsApp' },
  { code: 131049, days: 3, label: 'Meta marketing limit for this user' },
] as const

const MAX_DAYS = Math.max(...SKIP_RULES.map((r) => r.days))
const DAY_MS = 24 * 60 * 60 * 1000

export interface PastFailure {
  error_message: string | null
  created_at: string
}

/** Meta error code at the start of an error string ("131026: …" or "(#131026) …"). */
export function failureCode(errorMessage: string | null | undefined): number | null {
  if (!errorMessage) return null
  const m = /^\s*\(?#?(\d{6})\b/.exec(errorMessage)
  return m ? Number(m[1]) : null
}

/**
 * The reason to skip a contact given its past failures, or null to send.
 * Pure function so it can be unit-tested without a database.
 */
export function skipReason(failures: PastFailure[], now: Date = new Date()): string | null {
  for (const rule of SKIP_RULES) {
    const hit = failures.find((f) => {
      if (failureCode(f.error_message) !== rule.code) return false
      const at = Date.parse(f.created_at)
      return Number.isFinite(at) && now.getTime() - at < rule.days * DAY_MS
    })
    if (hit) {
      const day = new Date(hit.created_at).toISOString().slice(0, 10)
      return `Skipped: ${rule.label} (${rule.code} on ${day})`
    }
  }
  return null
}

/**
 * Load recent failures for the given contacts and return a skip reason per
 * contact id. Matches on contact_id and on phone, so a contact that was
 * deleted and re-imported is still recognised.
 */
export async function loadSkipReasons(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  contacts: Array<{ id: string; phone: string }>,
  now: Date = new Date(),
): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  if (contacts.length === 0) return result

  const since = new Date(now.getTime() - MAX_DAYS * DAY_MS).toISOString()
  const byContact = new Map<string, PastFailure[]>()
  const byPhone = new Map<string, PastFailure[]>()
  const push = (map: Map<string, PastFailure[]>, key: string | null, f: PastFailure) => {
    if (!key) return
    const list = map.get(key) ?? []
    list.push(f)
    map.set(key, list)
  }

  const PAGE = 300
  for (const column of ['contact_id', 'contact_phone'] as const) {
    const keys = [...new Set(contacts.map((c) => (column === 'contact_id' ? c.id : c.phone)))]
    for (let i = 0; i < keys.length; i += PAGE) {
      const { data, error } = await db
        .from('broadcast_recipients')
        .select('contact_id, contact_phone, error_message, created_at')
        .eq('status', 'failed')
        .gte('created_at', since)
        .in(column, keys.slice(i, i + PAGE))
      if (error) {
        // Best effort: never block a broadcast because the history lookup failed.
        console.error('[delivery-guard] history lookup failed:', error.message)
        return result
      }
      for (const row of data ?? []) {
        if (failureCode(row.error_message) === null) continue
        const f = { error_message: row.error_message, created_at: row.created_at }
        push(byContact, row.contact_id, f)
        push(byPhone, row.contact_phone, f)
      }
    }
  }

  for (const c of contacts) {
    const reason = skipReason([...(byContact.get(c.id) ?? []), ...(byPhone.get(c.phone) ?? [])], now)
    if (reason) result.set(c.id, reason)
  }
  return result
}
