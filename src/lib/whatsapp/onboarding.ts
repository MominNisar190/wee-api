/**
 * Automatic Cloud API onboarding, run when a user saves (connects) their
 * WhatsApp config, or presses "Register number" in Settings.
 *
 *   1. Read the phone number's Cloud API status.
 *   2. If it is not CONNECTED, register it (POST /{phone-number-id}/register).
 *      Without this Meta rejects every send with #133010 "Account not
 *      registered". Registration needs a 6-digit two-step PIN: the user's
 *      own PIN if the number already has one, otherwise any 6 digits, which
 *      Meta then sets as the number's two-step PIN. When the user gives no
 *      PIN we generate one and return it once so they can note it.
 *   3. Subscribe the app to the WABA (POST /{waba-id}/subscribed_apps) so
 *      Meta delivers this WABA's webhooks (incoming messages, statuses).
 *
 * Server-side only. The access token and PIN are never logged; the PIN is
 * not stored.
 *
 * Reference:
 *   https://developers.facebook.com/docs/whatsapp/cloud-api/reference/registration
 *   https://developers.facebook.com/docs/whatsapp/embedded-signup/webhooks
 */
import crypto from 'node:crypto'
import { META_API_BASE } from './meta-api'

export interface PhoneStatus {
  id: string
  display_phone_number?: string
  verified_name?: string
  quality_rating?: string
  /** Cloud API status: CONNECTED, PENDING, DISCONNECTED, OFFLINE, FLAGGED, … */
  status?: string
  code_verification_status?: string
}

export type RegisterOutcome =
  | 'already_connected'
  | 'registered'
  | 'needs_pin'
  | 'needs_verification'
  | 'failed'
  | 'blocked'

export interface OnboardingResult {
  phone: {
    outcome: RegisterOutcome
    statusBefore: string | null
    statusAfter: string | null
    message: string
    /** Only set when we generated the PIN; shown to the user once. */
    generatedPin?: string
  }
  webhooks: { outcome: 'subscribed' | 'skipped' | 'failed'; message: string }
}

interface GraphError {
  error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string }
}

class GraphCallError extends Error {
  constructor(readonly code: number | undefined, readonly httpStatus: number, message: string) {
    super(message)
  }
}

async function graph<T>(url: string, accessToken: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${accessToken}` },
  })
  if (res.ok) return (await res.json()) as T
  let body: GraphError = {}
  try {
    body = (await res.json()) as GraphError
  } catch {
    // not JSON
  }
  const e = body.error ?? {}
  const message = e.error_user_msg || e.message || `Meta API error (HTTP ${res.status})`
  console.error(`[onboarding] HTTP ${res.status} code=${e.code ?? '-'}: ${e.message ?? ''}`)
  throw new GraphCallError(e.code, res.status, message)
}

export async function getPhoneStatus(args: { phoneNumberId: string; accessToken: string }): Promise<PhoneStatus> {
  return graph<PhoneStatus>(
    `${META_API_BASE}/${encodeURIComponent(args.phoneNumberId)}?fields=id,display_phone_number,verified_name,quality_rating,status,code_verification_status`,
    args.accessToken,
  )
}

export async function registerPhoneNumber(args: { phoneNumberId: string; accessToken: string; pin: string }) {
  return graph<{ success: boolean }>(`${META_API_BASE}/${encodeURIComponent(args.phoneNumberId)}/register`, args.accessToken, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', pin: args.pin }),
  })
}

export async function subscribeAppToWaba(args: { wabaId: string; accessToken: string }) {
  return graph<{ success: boolean }>(`${META_API_BASE}/${encodeURIComponent(args.wabaId)}/subscribed_apps`, args.accessToken, {
    method: 'POST',
  })
}

export function isValidPin(pin: unknown): pin is string {
  return typeof pin === 'string' && /^\d{6}$/.test(pin)
}

export function generatePin(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0')
}

/** Meta error codes seen on /register. */
const PIN_MISMATCH = 133005
const NEEDS_VERIFICATION = new Set([133006, 133008])
const TOO_MANY_ATTEMPTS = new Set([133009, 133015, 133016])

/** Statuses where calling /register would not help. */
const NOT_REGISTERABLE = new Set(['BANNED', 'RESTRICTED', 'FLAGGED', 'DELETED', 'MIGRATED'])

export async function ensureCloudApiReady(args: {
  phoneNumberId: string
  wabaId: string | null
  accessToken: string
  /** User's two-step PIN. Optional: generated when the number has none. */
  pin?: string | null
}): Promise<OnboardingResult> {
  const { phoneNumberId, wabaId, accessToken } = args
  const result: OnboardingResult = {
    phone: { outcome: 'failed', statusBefore: null, statusAfter: null, message: '' },
    webhooks: { outcome: 'skipped', message: 'No WhatsApp Business Account ID saved.' },
  }

  // ── 1 + 2. Phone registration ──────────────────────────────────────────
  try {
    const before = await getPhoneStatus({ phoneNumberId, accessToken })
    const status = (before.status ?? 'UNKNOWN').toUpperCase()
    result.phone.statusBefore = status
    result.phone.statusAfter = status

    if (status === 'CONNECTED') {
      result.phone.outcome = 'already_connected'
      result.phone.message = 'Phone number is registered and connected.'
    } else if (NOT_REGISTERABLE.has(status)) {
      result.phone.outcome = 'blocked'
      result.phone.message = `Meta reports this number as ${status}. Check it in WhatsApp Manager → Phone numbers.`
    } else {
      const userPin = isValidPin(args.pin) ? args.pin : null
      const pin = userPin ?? generatePin()
      try {
        await registerPhoneNumber({ phoneNumberId, accessToken, pin })
        result.phone.outcome = 'registered'
        result.phone.message = 'Phone number registered with the WhatsApp Cloud API.'
        if (!userPin) {
          result.phone.generatedPin = pin
          result.phone.message += ' A two-step verification PIN was set for this number — save it, Meta asks for it if you register the number again.'
        }
        try {
          result.phone.statusAfter = ((await getPhoneStatus({ phoneNumberId, accessToken })).status ?? 'UNKNOWN').toUpperCase()
        } catch {
          // status refresh is informational only
        }
      } catch (err) {
        const e = err as GraphCallError
        if (e.code === PIN_MISMATCH) {
          result.phone.outcome = 'needs_pin'
          result.phone.message = userPin
            ? 'That PIN does not match the two-step verification PIN already set on this number. Enter the correct 6-digit PIN.'
            : 'This number already has a two-step verification PIN. Enter that 6-digit PIN to register it.'
        } else if (e.code !== undefined && NEEDS_VERIFICATION.has(e.code)) {
          result.phone.outcome = 'needs_verification'
          result.phone.message = 'Meta needs the phone number verified first. Verify it with the SMS/voice code in WhatsApp Manager → Phone numbers, then try again.'
        } else if (e.code !== undefined && TOO_MANY_ATTEMPTS.has(e.code)) {
          result.phone.outcome = 'failed'
          result.phone.message = 'Too many registration attempts. Meta blocks registration for a while — try again later.'
        } else {
          result.phone.outcome = 'failed'
          result.phone.message = `Registration failed: ${e.message}`
        }
      }
    }
  } catch (err) {
    result.phone.outcome = 'failed'
    result.phone.message = `Could not read the phone number status: ${(err as Error).message}`
  }

  // ── 3. Webhook subscription ─────────────────────────────────────────────
  if (wabaId) {
    try {
      await subscribeAppToWaba({ wabaId, accessToken })
      result.webhooks = { outcome: 'subscribed', message: 'App subscribed to this WhatsApp Business Account’s webhooks.' }
    } catch (err) {
      result.webhooks = { outcome: 'failed', message: `Webhook subscription failed: ${(err as Error).message}` }
    }
  }

  return result
}
