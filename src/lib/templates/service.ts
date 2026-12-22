/**
 * Template module server logic, shared by the /api/templates routes.
 *
 * Every function takes the service-role client plus the authenticated
 * user's id and filters every query by user_id, so a request can only ever
 * read or change its own workspace's templates. The access token is
 * decrypted here and never returned.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/whatsapp/encryption'
import {
  MetaApiError,
  createMessageTemplate,
  deleteMessageTemplate,
  editMessageTemplate,
  isTemplateNotFound,
} from '@/lib/whatsapp/template-api'
import { canEdit, statusLabel, toDbCategory, toDbStatus } from './constants'

export { canEdit }
import { buildComponents, buildMetaPayload, draftFromRow, legacyColumns } from './payload'
import type { DbStatus, TemplateDraft, TemplateRow, ValidationIssue } from './types'
import { validateTemplate } from './validate'

export class TemplateError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly issues?: ValidationIssue[],
    /** Extra JSON returned to the client (e.g. the id of a saved draft). */
    readonly extra?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'TemplateError'
  }
}

export interface WhatsAppContext {
  wabaId: string
  accessToken: string
}

export type ContextLoader = () => Promise<WhatsAppContext>

/** The user's connected WABA + decrypted token, or a TemplateError. */
export async function loadWhatsAppContext(db: SupabaseClient, userId: string): Promise<WhatsAppContext> {
  const { data, error } = await db
    .from('whatsapp_config')
    .select('waba_id, access_token')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new TemplateError(500, 'Could not load your WhatsApp connection.')
  if (!data) throw new TemplateError(400, 'WhatsApp is not connected. Connect your WhatsApp Business account in Settings first.')
  if (!data.waba_id) throw new TemplateError(400, 'Your WhatsApp Business Account (WABA) ID is missing. Add it in Settings → WhatsApp.')
  let accessToken: string
  try {
    accessToken = decrypt(data.access_token)
  } catch {
    throw new TemplateError(400, 'Your saved WhatsApp access token could not be read. Reconnect WhatsApp in Settings.')
  }
  return { wabaId: data.waba_id, accessToken }
}

/** Map a Meta failure to a TemplateError with a user-safe message. */
export function metaFailure(err: unknown, action: string): TemplateError {
  if (err instanceof MetaApiError) {
    const status = err.isTokenExpired ? 400 : err.isRateLimited ? 429 : err.httpStatus >= 500 || err.httpStatus === 0 ? 502 : 422
    return new TemplateError(status, `${action} failed: ${err.displayMessage}`)
  }
  if (err instanceof TemplateError) return err
  return new TemplateError(500, `${action} failed.`)
}

/**
 * Turn a database write error into a TemplateError. A missing column or
 * constraint value almost always means migration 022 was not applied.
 */
export function dbFailure(error: { message?: string; code?: string } | null, action: string): TemplateError {
  const msg = error?.message ?? ''
  console.error(`[templates] ${action}:`, error?.code ?? '-', msg)
  if (
    error?.code === 'PGRST204' ||
    error?.code === '42703' ||
    /column .* (does not exist|of 'message_templates')|schema cache|message_templates_(status|template_type)_check/i.test(msg)
  ) {
    return new TemplateError(
      500,
      'The database is missing the template columns. Run supabase/migrations/022_template_management.sql in the Supabase SQL editor, then try again.',
    )
  }
  return new TemplateError(500, `${action}: ${msg || 'database error'}`)
}

function assertValid(draft: TemplateDraft) {
  const issues = validateTemplate(draft)
  if (issues.length) throw new TemplateError(422, issues[0].message, issues)
}

async function loadRow(db: SupabaseClient, userId: string, id: string): Promise<TemplateRow> {
  const { data, error } = await db
    .from('message_templates')
    .select('*')
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new TemplateError(500, 'Could not load the template.')
  // Same 404 for "missing" and "someone else's" so ids can't be probed.
  if (!data) throw new TemplateError(404, 'Template not found.')
  return data as TemplateRow
}

function contentColumns(draft: TemplateDraft) {
  const components = buildComponents(draft)
  return {
    name: draft.name,
    category: toDbCategory(draft.category),
    language: draft.language,
    template_type: draft.templateType,
    components,
    library_key: draft.libraryKey ?? null,
    ...legacyColumns(components),
  }
}

// ── Read ────────────────────────────────────────────────────────────────────

export interface ListQuery {
  search?: string
  category?: string
  language?: string
  channel?: string
  tab?: 'all' | 'approved' | 'review' | 'rejected'
  page?: number
  pageSize?: number
  /** Return every matching row (export). */
  all?: boolean
}

/** Parse list filters from URL search params (shared by list + export). */
export function listQueryFromParams(sp: URLSearchParams): ListQuery {
  const tab = sp.get('tab')
  return {
    search: (sp.get('search') ?? '').slice(0, 200),
    category: sp.get('category') ?? 'all',
    language: sp.get('language') ?? 'all',
    channel: sp.get('channel') ?? 'all',
    tab: tab === 'approved' || tab === 'review' || tab === 'rejected' ? tab : 'all',
    page: Number(sp.get('page')) || 1,
    pageSize: Number(sp.get('pageSize')) || 20,
  }
}

export interface ListResult {
  rows: TemplateRow[]
  total: number
  page: number
  pageSize: number
  stats: { total: number; approved: number; inReview: number; rejected: number }
  facets: { languages: string[]; categories: string[] }
  wabaId: string | null
}

const TAB_STATUS: Record<string, DbStatus[]> = {
  approved: ['Approved'],
  review: ['Pending'],
  rejected: ['Rejected'],
}

/**
 * The user's templates for their current WABA (plus local drafts).
 * Filtering is done in memory: template counts per WABA are small (Meta
 * caps a WABA at a few thousand) and search must match body text too.
 */
export async function listTemplates(
  db: SupabaseClient,
  userId: string,
  wabaId: string | null,
  q: ListQuery,
): Promise<ListResult> {
  const { data, error } = await db
    .from('message_templates')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(5000)
  if (error) throw dbFailure(error, 'Could not load templates')

  const scoped = ((data ?? []) as TemplateRow[]).filter((r) => !wabaId || !r.waba_id || r.waba_id === wabaId)

  const stats = {
    total: scoped.length,
    approved: scoped.filter((r) => r.status === 'Approved').length,
    inReview: scoped.filter((r) => r.status === 'Pending').length,
    rejected: scoped.filter((r) => r.status === 'Rejected').length,
  }
  const facets = {
    languages: [...new Set(scoped.map((r) => r.language ?? '').filter(Boolean))].sort(),
    categories: [...new Set(scoped.map((r) => r.category))].sort(),
  }

  const search = (q.search ?? '').trim().toLowerCase()
  let rows = scoped
  if (q.channel && q.channel !== 'all' && q.channel !== 'whatsapp') rows = []
  if (q.category && q.category !== 'all') rows = rows.filter((r) => r.category.toLowerCase() === q.category!.toLowerCase())
  if (q.language && q.language !== 'all') rows = rows.filter((r) => r.language === q.language)
  if (q.tab && q.tab !== 'all') rows = rows.filter((r) => TAB_STATUS[q.tab!]?.includes(r.status))
  if (search) {
    rows = rows.filter((r) =>
      [r.name, r.body_text, r.header_content, r.footer_text, r.category].some((s) => (s ?? '').toLowerCase().includes(search)),
    )
  }

  if (q.all) {
    return { rows, total: rows.length, page: 1, pageSize: rows.length, stats, facets, wabaId }
  }
  const pageSize = Math.min(Math.max(Number(q.pageSize) || 20, 1), 100)
  const pages = Math.max(1, Math.ceil(rows.length / pageSize))
  const page = Math.min(Math.max(Number(q.page) || 1, 1), pages)
  return {
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
    total: rows.length,
    page,
    pageSize,
    stats,
    facets,
    wabaId,
  }
}

export async function getTemplate(db: SupabaseClient, userId: string, id: string) {
  const row = await loadRow(db, userId, id)
  return { row, draft: draftFromRow(row), editable: canEdit(row) }
}

// ── Create / submit ─────────────────────────────────────────────────────────

export async function createTemplate(
  db: SupabaseClient,
  userId: string,
  draft: TemplateDraft,
  opts: { submit: boolean; getContext: ContextLoader },
): Promise<{ row: TemplateRow; submitted: boolean }> {
  assertValid(draft)
  // Load the connection before writing anything, so a submit with no
  // connection does not leave a stray draft behind.
  const ctx = opts.submit ? await opts.getContext() : null
  const { data, error } = await db
    .from('message_templates')
    .insert({ ...contentColumns(draft), user_id: userId, status: 'Draft', updated_at: new Date().toISOString() })
    .select('*')
    .single()
  if (error || !data) throw dbFailure(error, 'Could not save the template')
  if (!ctx) return { row: data as TemplateRow, submitted: false }
  try {
    const row = await submitRow(db, userId, data as TemplateRow, ctx)
    return { row, submitted: true }
  } catch (err) {
    // The draft is kept; tell the client its id so a retry reuses it.
    const e = err instanceof TemplateError ? err : metaFailure(err, 'Submission to Meta')
    throw new TemplateError(e.status, e.message, e.issues, { templateId: (data as TemplateRow).id })
  }
}

export async function submitTemplate(
  db: SupabaseClient,
  userId: string,
  id: string,
  getContext: ContextLoader,
): Promise<TemplateRow> {
  const row = await loadRow(db, userId, id)
  if (row.meta_template_id || row.status !== 'Draft') {
    throw new TemplateError(409, `This template was already submitted (status: ${statusLabel(row.status)}). Use Sync to refresh its status.`)
  }
  assertValid(draftFromRow(row))
  return submitRow(db, userId, row, await getContext())
}

async function submitRow(db: SupabaseClient, userId: string, row: TemplateRow, ctx: WhatsAppContext): Promise<TemplateRow> {
  // Meta enforces unique (name, language) per WABA; fail early with a clear message.
  const { data: clash } = await db
    .from('message_templates')
    .select('id')
    .eq('user_id', userId)
    .eq('waba_id', ctx.wabaId)
    .eq('name', row.name)
    .eq('language', row.language ?? '')
    .neq('id', row.id)
    .limit(1)
  if (Array.isArray(clash) && clash.length) {
    throw new TemplateError(409, `A template named "${row.name}" in this language already exists on your WhatsApp account. Choose another name.`)
  }

  const payload = buildMetaPayload(draftFromRow(row))
  const now = new Date().toISOString()
  try {
    const res = await createMessageTemplate({ wabaId: ctx.wabaId, accessToken: ctx.accessToken, payload })
    const { data, error } = await db
      .from('message_templates')
      .update({
        meta_template_id: res.id,
        waba_id: ctx.wabaId,
        // Status comes from Meta's response (normally PENDING). Never set locally.
        status: toDbStatus(res.status),
        meta_status: (res.status ?? 'PENDING').toUpperCase(),
        category: res.category ? toDbCategory(res.category) : row.category,
        submission_response: { ok: true, response: res, submitted_at: now },
        submitted_at: now,
        rejection_reason: null,
        updated_at: now,
      })
      .eq('id', row.id)
      .eq('user_id', userId)
      .select('*')
      .single()
    if (error || !data) {
      throw new TemplateError(500, `Submitted to Meta (id ${res.id}) but the local record could not be updated. Run Sync to recover it.`)
    }
    return data as TemplateRow
  } catch (err) {
    if (err instanceof TemplateError) throw err
    const failure = metaFailure(err, 'Submission to Meta')
    const meta = err instanceof MetaApiError
      ? { code: err.code ?? null, subcode: err.subcode ?? null, message: err.displayMessage, trace: err.fbtraceId ?? null }
      : { message: failure.message }
    await db
      .from('message_templates')
      .update({ submission_response: { ok: false, error: meta, attempted_at: now }, updated_at: now })
      .eq('id', row.id)
      .eq('user_id', userId)
    throw failure
  }
}

// ── Update ──────────────────────────────────────────────────────────────────

export async function updateTemplate(
  db: SupabaseClient,
  userId: string,
  id: string,
  draft: TemplateDraft,
  getContext: ContextLoader,
): Promise<{ row: TemplateRow; resubmitted: boolean }> {
  const row = await loadRow(db, userId, id)
  if (!canEdit(row)) {
    throw new TemplateError(409, `A template that is ${statusLabel(row.status).toLowerCase()} cannot be edited.`)
  }
  assertValid(draft)
  const now = new Date().toISOString()

  if (!row.meta_template_id) {
    const { data, error } = await db
      .from('message_templates')
      .update({ ...contentColumns(draft), updated_at: now })
      .eq('id', id)
      .eq('user_id', userId)
      .select('*')
      .single()
    if (error || !data) throw dbFailure(error, 'Could not save the template')
    return { row: data as TemplateRow, resubmitted: false }
  }

  // Submitted template: Meta allows editing components (and the category
  // while not approved); name and language are fixed.
  if (draft.name !== row.name || draft.language !== row.language) {
    throw new TemplateError(422, 'The name and language of a submitted template cannot be changed.')
  }
  const categoryChanged = toDbCategory(draft.category) !== row.category
  if (categoryChanged && row.status === 'Approved') {
    throw new TemplateError(422, 'The category of an approved template cannot be changed.')
  }
  const ctx = await getContext()
  const components = buildComponents(draft)
  try {
    await editMessageTemplate({
      metaTemplateId: row.meta_template_id,
      accessToken: ctx.accessToken,
      components,
      category: categoryChanged ? draft.category : undefined,
    })
  } catch (err) {
    throw metaFailure(err, 'Editing on Meta')
  }
  const { data, error } = await db
    .from('message_templates')
    .update({
      ...contentColumns(draft),
      // An edited template goes back to Meta review.
      status: 'Pending',
      meta_status: 'PENDING',
      rejection_reason: null,
      submission_response: { ok: true, edited_at: now },
      submitted_at: now,
      updated_at: now,
    })
    .eq('id', id)
    .eq('user_id', userId)
    .select('*')
    .single()
  if (error || !data) throw new TemplateError(500, 'Edited on Meta but the local record could not be updated. Run Sync.')
  return { row: data as TemplateRow, resubmitted: true }
}

// ── Delete ──────────────────────────────────────────────────────────────────

export interface DeleteResult {
  deleted: string[]
  failed: { id: string; name: string; error: string }[]
}

export async function deleteTemplates(
  db: SupabaseClient,
  userId: string,
  ids: string[],
  getContext: ContextLoader,
): Promise<DeleteResult> {
  const unique = [...new Set(ids)].slice(0, 200)
  const { data, error } = await db
    .from('message_templates')
    .select('*')
    .eq('user_id', userId)
    .in('id', unique)
  if (error) throw new TemplateError(500, 'Could not load the templates to delete.')
  const rows = (data ?? []) as TemplateRow[]
  const result: DeleteResult = { deleted: [], failed: [] }

  // ids that don't belong to this user are reported as not found.
  const found = new Set(rows.map((r) => r.id))
  for (const id of unique) if (!found.has(id)) result.failed.push({ id, name: '', error: 'Template not found.' })

  let ctx: WhatsAppContext | null = null
  for (const row of rows) {
    try {
      if (row.meta_template_id) {
        ctx ??= await getContext()
        if (row.waba_id && row.waba_id !== ctx.wabaId) {
          throw new TemplateError(409, 'This template belongs to a WhatsApp account that is no longer connected.')
        }
        try {
          await deleteMessageTemplate({
            wabaId: ctx.wabaId,
            accessToken: ctx.accessToken,
            name: row.name,
            metaTemplateId: row.meta_template_id,
          })
        } catch (err) {
          if (!isTemplateNotFound(err)) throw metaFailure(err, 'Deleting on Meta')
        }
      }
      const { error: delErr } = await db.from('message_templates').delete().eq('id', row.id).eq('user_id', userId)
      if (delErr) throw new TemplateError(500, 'Could not delete the local record.')
      result.deleted.push(row.id)
    } catch (err) {
      result.failed.push({ id: row.id, name: row.name, error: err instanceof Error ? err.message : 'Delete failed.' })
    }
  }
  return result
}

// ── Export ──────────────────────────────────────────────────────────────────

/** Prevent spreadsheet formula injection in exported cells. */
function csvCell(v: unknown): string {
  let s = v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function toCsv(rows: TemplateRow[]): string {
  const cols = [
    'name', 'category', 'language', 'status', 'meta_status', 'template_type', 'header_type',
    'header_content', 'body_text', 'footer_text', 'buttons', 'meta_template_id', 'waba_id',
    'rejection_reason', 'quality_score', 'created_at', 'last_synced_at',
  ] as const
  const lines = [cols.join(',')]
  for (const r of rows) lines.push(cols.map((c) => csvCell(r[c])).join(','))
  return lines.join('\r\n') + '\r\n'
}
