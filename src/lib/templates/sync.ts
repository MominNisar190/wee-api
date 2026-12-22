/**
 * Sync message templates from Meta into message_templates.
 *
 * Idempotent: rows are matched by Meta template id first, then (for rows
 * created by the older sync, which stored no id) by name + language. A
 * second run with no changes on Meta inserts and updates nothing.
 *
 * Isolation: only rows of this user, and of this WABA (or legacy rows with
 * no WABA yet), are matched or changed.
 *
 * Drafts are never overwritten: a local Draft that shares a name and
 * language with a Meta template is reported in `skippedDrafts` instead.
 *
 * Templates removed on Meta are marked Disabled (only when the full list
 * was fetched, so a truncated fetch can never disable live templates).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { listMessageTemplates, type MetaTemplate } from '@/lib/whatsapp/template-api'
import { toDbCategory, toDbStatus } from './constants'
import { legacyColumns } from './payload'
import type { MetaComponent } from './types'

export type SyncProgress =
  | { phase: 'fetch'; fetched: number }
  | { phase: 'save'; processed: number; total: number }

export interface SyncResult {
  total: number
  inserted: number
  updated: number
  unchanged: number
  removed: number
  failed: number
  skippedDrafts: { name: string; language: string }[]
  errors: { name: string; language: string; message: string }[]
  truncated: boolean
  syncedAt: string
}

interface LocalRow {
  id: string
  name: string
  language: string | null
  status: string
  meta_template_id: string | null
  waba_id: string | null
  [k: string]: unknown
}

const COMPARE_FIELDS = [
  'name', 'language', 'category', 'status', 'meta_status', 'template_type', 'components',
  'rejection_reason', 'quality_score', 'header_type', 'header_content', 'body_text',
  'footer_text', 'buttons', 'waba_id', 'meta_template_id',
] as const

/** JSON with sorted keys — jsonb does not preserve key order. */
function stable(v: unknown): string {
  if (v === undefined || v === null) return 'null'
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (typeof v === 'object') {
    return `{${Object.keys(v as object)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v)
}

function same(a: unknown, b: unknown): boolean {
  return stable(a) === stable(b)
}

export function rowFromMeta(t: MetaTemplate, wabaId: string, syncedAt: string) {
  const components = (t.components ?? []) as MetaComponent[]
  const isOtp = components.some((c) => c.type === 'BUTTONS' && c.buttons?.some((b) => b.type === 'OTP'))
  const rejected = t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : null
  return {
    name: t.name,
    language: t.language,
    category: toDbCategory(t.category),
    status: toDbStatus(t.status),
    meta_status: (t.status ?? '').toUpperCase() || null,
    template_type: isOtp ? 'otp' : 'standard',
    components,
    rejection_reason: rejected,
    quality_score: t.quality_score?.score ?? null,
    waba_id: wabaId,
    meta_template_id: t.id,
    ...legacyColumns(components),
    last_synced_at: syncedAt,
  }
}

export async function syncTemplates(args: {
  db: SupabaseClient
  userId: string
  wabaId: string
  accessToken: string
  onProgress?: (p: SyncProgress) => void
}): Promise<SyncResult> {
  const { db, userId, wabaId } = args
  const syncedAt = new Date().toISOString()

  const { templates, truncated } = await listMessageTemplates({
    wabaId,
    accessToken: args.accessToken,
    onPage: (fetched) => args.onProgress?.({ phase: 'fetch', fetched }),
  })

  const { data: localData, error: localErr } = await db
    .from('message_templates')
    .select('*')
    .eq('user_id', userId)
  if (localErr) throw new Error(`Could not load local templates: ${localErr.message}`)
  const local = ((localData ?? []) as LocalRow[]).filter((r) => r.waba_id === null || r.waba_id === wabaId)

  const byMetaId = new Map(local.filter((r) => r.meta_template_id).map((r) => [r.meta_template_id!, r]))
  const unlinked = local.filter((r) => !r.meta_template_id)
  const claimed = new Set<string>()

  const result: SyncResult = {
    total: templates.length, inserted: 0, updated: 0, unchanged: 0, removed: 0, failed: 0,
    skippedDrafts: [], errors: [], truncated, syncedAt,
  }

  let processed = 0
  for (const t of templates) {
    processed++
    args.onProgress?.({ phase: 'save', processed, total: templates.length })
    const row = rowFromMeta(t, wabaId, syncedAt)
    try {
      let match = byMetaId.get(t.id)
      if (!match) {
        const candidates = unlinked.filter(
          (r) => !claimed.has(r.id) && r.name === t.name && (r.language ?? '') === t.language,
        )
        const draft = candidates.find((r) => r.status === 'Draft')
        match = candidates.find((r) => r.status !== 'Draft')
        if (!match && draft) {
          result.skippedDrafts.push({ name: t.name, language: t.language })
          continue
        }
      }

      if (match) {
        claimed.add(match.id)
        const changed = COMPARE_FIELDS.some((f) => !same(match![f], (row as Record<string, unknown>)[f]))
        const { error } = await db
          .from('message_templates')
          .update(changed ? { ...row, updated_at: syncedAt } : { last_synced_at: syncedAt })
          .eq('id', match.id)
          .eq('user_id', userId)
        if (error) throw new Error(error.message)
        if (changed) result.updated++
        else result.unchanged++
      } else {
        const { error } = await db
          .from('message_templates')
          .insert({ ...row, user_id: userId, created_at: syncedAt, updated_at: syncedAt })
        if (error) throw new Error(error.message)
        result.inserted++
      }
    } catch (err) {
      result.failed++
      result.errors.push({ name: t.name, language: t.language, message: err instanceof Error ? err.message : String(err) })
    }
  }

  if (!truncated) {
    const seen = new Set(templates.map((t) => t.id))
    const gone = local.filter(
      (r) => r.meta_template_id && r.waba_id === wabaId && !seen.has(r.meta_template_id) && r.status !== 'Disabled',
    )
    for (const r of gone) {
      const { error } = await db
        .from('message_templates')
        .update({ status: 'Disabled', meta_status: 'DELETED', last_synced_at: syncedAt, updated_at: syncedAt })
        .eq('id', r.id)
        .eq('user_id', userId)
      if (error) {
        result.failed++
        result.errors.push({ name: r.name, language: r.language ?? '', message: error.message })
      } else {
        result.removed++
      }
    }
  }

  return result
}
