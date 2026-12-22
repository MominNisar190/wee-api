/**
 * Meta WhatsApp Business Management API — message templates.
 *
 * Server-side only: every function takes the decrypted access token as an
 * argument and the token is never placed in an error message or log line.
 *
 * Graph API version comes from meta-api.ts so the whole app stays on one
 * version.
 *
 * Reference:
 *   https://developers.facebook.com/docs/whatsapp/business-management-api/message-templates
 *   https://developers.facebook.com/docs/graph-api/guides/upload (resumable upload)
 */
import { META_API_BASE } from './meta-api'
import type { MetaComponent } from '@/lib/templates/types'

// ── Errors ──────────────────────────────────────────────────────────────────

/** Graph API error codes that mean "slow down". */
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80007, 80008, 130429, 131056])
/** Codes / subcodes that mean the access token is expired or revoked. */
const TOKEN_CODES = new Set([190, 102])
const TOKEN_SUBCODES = new Set([458, 459, 460, 463, 464, 467])

export class MetaApiError extends Error {
  readonly httpStatus: number
  readonly code?: number
  readonly subcode?: number
  readonly userTitle?: string
  readonly userMessage?: string
  readonly fbtraceId?: string

  constructor(args: {
    message: string
    httpStatus: number
    code?: number
    subcode?: number
    userTitle?: string
    userMessage?: string
    fbtraceId?: string
  }) {
    super(args.message)
    this.name = 'MetaApiError'
    this.httpStatus = args.httpStatus
    this.code = args.code
    this.subcode = args.subcode
    this.userTitle = args.userTitle
    this.userMessage = args.userMessage
    this.fbtraceId = args.fbtraceId
  }

  get isTokenExpired(): boolean {
    return (
      (this.code !== undefined && TOKEN_CODES.has(this.code)) ||
      (this.subcode !== undefined && TOKEN_SUBCODES.has(this.subcode))
    )
  }

  get isRateLimited(): boolean {
    return this.httpStatus === 429 || (this.code !== undefined && RATE_LIMIT_CODES.has(this.code))
  }

  /** Message safe to show the user: Meta's own user-facing text when present. */
  get displayMessage(): string {
    if (this.isTokenExpired) {
      return 'Your WhatsApp access token has expired or was revoked. Reconnect WhatsApp in Settings → WhatsApp.'
    }
    if (this.isRateLimited) {
      return 'Meta is rate-limiting requests for this account. Wait a few minutes and try again.'
    }
    const detail = this.userMessage || this.message
    return this.userTitle && this.userTitle !== detail ? `${this.userTitle}: ${detail}` : detail
  }
}

interface GraphErrorBody {
  error?: {
    message?: string
    code?: number
    error_subcode?: number
    error_user_title?: string
    error_user_msg?: string
    fbtrace_id?: string
  }
}

async function toMetaError(res: Response): Promise<MetaApiError> {
  let body: GraphErrorBody = {}
  try {
    body = (await res.json()) as GraphErrorBody
  } catch {
    // not JSON
  }
  const e = body.error ?? {}
  return new MetaApiError({
    message: e.message || `Meta API error (HTTP ${res.status})`,
    httpStatus: res.status,
    code: e.code,
    subcode: e.error_subcode,
    userTitle: e.error_user_title,
    userMessage: e.error_user_msg,
    fbtraceId: e.fbtrace_id,
  })
}

// ── Transport with retry ────────────────────────────────────────────────────

/** Indirection so tests can skip real waiting. */
export const metaTiming = {
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}

const MAX_RETRIES = 3

async function graphRequest<T>(url: string, init: RequestInit): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await fetch(url, init)
    } catch (err) {
      if (attempt < MAX_RETRIES) {
        await metaTiming.sleep(1000 * 2 ** attempt)
        continue
      }
      throw new MetaApiError({
        message: `Could not reach Meta: ${err instanceof Error ? err.message : 'network error'}`,
        httpStatus: 0,
      })
    }

    if (res.ok) return (await res.json()) as T

    const error = await toMetaError(res)
    const retryable = error.isRateLimited || res.status >= 500
    if (retryable && attempt < MAX_RETRIES) {
      const retryAfter = Number(res.headers.get('retry-after'))
      const wait = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter, 60) * 1000
        : 1000 * 2 ** attempt
      await metaTiming.sleep(wait)
      continue
    }
    // Log without any part of the request (URL/headers carry no token, but
    // keep it to code + trace id anyway).
    console.error(
      `[meta-templates] HTTP ${error.httpStatus} code=${error.code ?? '-'} subcode=${error.subcode ?? '-'} trace=${error.fbtraceId ?? '-'}: ${error.message}`,
    )
    throw error
  }
}

function auth(accessToken: string): Record<string, string> {
  return { Authorization: `Bearer ${accessToken}` }
}

// ── Templates ───────────────────────────────────────────────────────────────

export interface MetaTemplate {
  id: string
  name: string
  language: string
  status: string
  category: string
  components?: MetaComponent[]
  rejected_reason?: string
  quality_score?: { score?: string; date?: number }
  sub_category?: string
}

const TEMPLATE_FIELDS =
  'id,name,language,status,category,components,rejected_reason,quality_score,sub_category'

/** Hard stop against a misbehaving `paging.next` loop (100 per page). */
export const TEMPLATE_PAGE_CAP = 50

export async function listMessageTemplates(args: {
  wabaId: string
  accessToken: string
  onPage?: (fetchedSoFar: number) => void
}): Promise<{ templates: MetaTemplate[]; truncated: boolean }> {
  const templates: MetaTemplate[] = []
  let next: string | null =
    `${META_API_BASE}/${encodeURIComponent(args.wabaId)}/message_templates?limit=100&fields=${TEMPLATE_FIELDS}`
  let pages = 0
  while (next && pages < TEMPLATE_PAGE_CAP) {
    pages++
    const body: { data?: MetaTemplate[]; paging?: { next?: string } } = await graphRequest(next, {
      headers: auth(args.accessToken),
    })
    templates.push(...(body.data ?? []))
    args.onPage?.(templates.length)
    next = body.paging?.next ?? null
  }
  return { templates, truncated: next !== null }
}

export interface CreateTemplatePayload {
  name: string
  language: string
  category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION'
  components: MetaComponent[]
}

export interface CreateTemplateResult {
  id: string
  status: string
  category: string
}

export async function createMessageTemplate(args: {
  wabaId: string
  accessToken: string
  payload: CreateTemplatePayload
}): Promise<CreateTemplateResult> {
  return graphRequest(`${META_API_BASE}/${encodeURIComponent(args.wabaId)}/message_templates`, {
    method: 'POST',
    headers: { ...auth(args.accessToken), 'Content-Type': 'application/json' },
    body: JSON.stringify(args.payload),
  })
}

/** Edit an existing template (allowed for APPROVED, REJECTED and PAUSED). */
export async function editMessageTemplate(args: {
  metaTemplateId: string
  accessToken: string
  components: MetaComponent[]
  category?: CreateTemplatePayload['category']
}): Promise<{ success: boolean }> {
  const body: Record<string, unknown> = { components: args.components }
  if (args.category) body.category = args.category
  return graphRequest(`${META_API_BASE}/${encodeURIComponent(args.metaTemplateId)}`, {
    method: 'POST',
    headers: { ...auth(args.accessToken), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/**
 * Delete one language version of a template (name + hsm_id). Deleting
 * without hsm_id would remove every language of that name.
 */
export async function deleteMessageTemplate(args: {
  wabaId: string
  accessToken: string
  name: string
  metaTemplateId: string
}): Promise<{ success: boolean }> {
  const qs = new URLSearchParams({ name: args.name, hsm_id: args.metaTemplateId })
  return graphRequest(
    `${META_API_BASE}/${encodeURIComponent(args.wabaId)}/message_templates?${qs.toString()}`,
    { method: 'DELETE', headers: auth(args.accessToken) },
  )
}

/** True when Meta says the template no longer exists (safe to drop locally). */
export function isTemplateNotFound(err: unknown): boolean {
  if (!(err instanceof MetaApiError)) return false
  if (err.httpStatus === 404) return true
  return err.code === 100 && /does not exist|not found|nonexisting/i.test(err.message)
}

// ── Media sample upload (header_handle) ─────────────────────────────────────

/**
 * The Meta App ID that issued this access token (GET /app). Used for the
 * resumable upload when META_APP_ID is not configured.
 */
export async function getAppIdForToken(accessToken: string): Promise<string> {
  const app: { id?: string } = await graphRequest(`${META_API_BASE}/app?fields=id`, {
    headers: auth(accessToken),
  })
  if (!app.id) throw new MetaApiError({ message: 'Meta did not return the app id for this token', httpStatus: 502 })
  return app.id
}

/**
 * Upload a sample media file with the Resumable Upload API and return the
 * handle Meta expects in `example.header_handle`. Requires the Meta App ID.
 */
export async function uploadTemplateMedia(args: {
  appId: string
  accessToken: string
  fileName: string
  fileType: string
  data: ArrayBuffer
}): Promise<string> {
  const qs = new URLSearchParams({
    file_name: args.fileName,
    file_length: String(args.data.byteLength),
    file_type: args.fileType,
  })
  const session: { id?: string } = await graphRequest(
    `${META_API_BASE}/${encodeURIComponent(args.appId)}/uploads?${qs.toString()}`,
    { method: 'POST', headers: auth(args.accessToken) },
  )
  if (!session.id) throw new MetaApiError({ message: 'Meta did not return an upload session', httpStatus: 502 })

  const uploaded: { h?: string } = await graphRequest(`${META_API_BASE}/${session.id}`, {
    method: 'POST',
    headers: { Authorization: `OAuth ${args.accessToken}`, file_offset: '0' },
    body: args.data,
  })
  if (!uploaded.h) throw new MetaApiError({ message: 'Meta did not return a media handle', httpStatus: 502 })
  return uploaded.h
}
