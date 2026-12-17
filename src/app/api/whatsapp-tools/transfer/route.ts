import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { decrypt } from '@/lib/whatsapp/encryption'

/**
 * POST /api/whatsapp-tools/transfer
 *
 * Uses Meta's official migrate_message_templates API to copy templates
 * from source WABA to destination WABA with APPROVED status preserved.
 *
 * Key facts (from Meta docs):
 *   - Both WABAs must be owned by the same Meta Business Manager.
 *   - Only APPROVED + GREEN/UNKNOWN quality templates are eligible.
 *   - Templates are granted the same status as their source counterparts.
 *   - Quality ratings are NOT duplicated — destination starts at UNKNOWN.
 *   - DO NOT pass template_ids — Meta's eligibility check for specific IDs
 *     is restricted to full WABA migrations between Solution Partners.
 *     Without template_ids, Meta migrates all eligible templates automatically.
 *   - Use page_number (zero-indexed) to paginate in batches of 500.
 *
 * Flow:
 *   1. Call migrate_message_templates WITHOUT template_ids.
 *      Meta migrates all eligible templates from source → destination.
 *   2. Cross-reference migrated/failed IDs against user-selected templates
 *      by fetching destination templates after migration.
 *   3. For selected templates not eligible for migration, optionally fall
 *      back to standard creation (requires Meta review).
 *
 * Ref: https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-migration
 */

const META_API_VERSION = process.env.META_API_VERSION ?? 'v21.0'
const META_API_BASE = `https://graph.facebook.com/${META_API_VERSION}`

interface TransferTemplateInput {
  id: string
  name: string
  category: string
  language: string
  status: string
  quality_score?: string
  components?: unknown[]
}

interface TransferRequestBody {
  use_connected_source?: boolean   // if true, use saved whatsapp_config as source
  source_access_token?: string
  source_waba_id?: string
  source_credential_type?: string
  destination_access_token: string
  destination_waba_id: string
  destination_credential_type?: string
  templates: TransferTemplateInput[]
  fallback_for_ineligible?: boolean
}

interface TemplateItemResult {
  id: string
  name: string
  language: string
  source_status: string
  quality_score: string
  migration_path: 'migrate_api' | 'standard_api' | 'skipped' | 'failed'
  transfer_status: 'migrated' | 'submitted' | 'skipped' | 'failed'
  destination_template_id?: string
  meta_review_status?: string
  error_message?: string
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

function isEligible(tpl: TransferTemplateInput): boolean {
  if (tpl.status?.toUpperCase() !== 'APPROVED') return false
  const qs = (tpl.quality_score ?? 'UNKNOWN').toUpperCase()
  return qs === 'GREEN' || qs === 'UNKNOWN'
}

interface MigrateApiResponse {
  migrated_templates: string[]
  failed_templates: Record<string, string>
}

/**
 * Call migrate_message_templates WITHOUT template_ids.
 * Meta migrates all eligible templates from source → destination.
 */
async function callMigrateApi(
  destToken: string,
  destWabaId: string,
  sourceWabaId: string,
  pageNumber = 0,
): Promise<MigrateApiResponse> {
  const url = `${META_API_BASE}/${destWabaId}/migrate_message_templates`

  const body: Record<string, unknown> = {
    source_waba_id: sourceWabaId,
    page_number: pageNumber,
  }

  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${destToken}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
    if (res.status === 429) {
      await sleep(3_000)
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${destToken}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      })
    }
  } catch (err) {
    throw new Error(`Network error: ${err instanceof Error ? err.message : String(err)}`)
  }

  if (!res.ok) {
    let errMsg = `Meta migrate API error ${res.status}`
    try {
      const errBody = await res.json()
      console.error('[transfer] migrate_message_templates error:', JSON.stringify(errBody))
      if (errBody?.error?.error_user_msg) errMsg = errBody.error.error_user_msg
      else if (errBody?.error?.message) errMsg = errBody.error.message
    } catch { /* non-JSON */ }
    throw new Error(errMsg)
  }

  const data = await res.json()
  console.log('[transfer] migrate_message_templates response:', JSON.stringify(data))
  return data as MigrateApiResponse
}

/**
 * Fetch destination WABA templates — returns map of name__language → {id, status}
 */
async function fetchDestMap(
  destToken: string,
  destWabaId: string,
): Promise<Map<string, { id: string; status: string }>> {
  const map = new Map<string, { id: string; status: string }>()
  try {
    let nextUrl: string | null =
      `${META_API_BASE}/${destWabaId}/message_templates?limit=200&fields=id,name,language,status`
    while (nextUrl) {
      const res: Response = await fetch(nextUrl, {
        headers: { Authorization: `Bearer ${destToken}` },
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) break
      const data: { data?: { name: string; language: string; id: string; status: string }[]; paging?: { next?: string } } = await res.json()
      for (const t of data?.data ?? []) {
        map.set(`${t.name}__${t.language}`, { id: t.id, status: t.status })
      }
      nextUrl = data?.paging?.next ?? null
    }
  } catch { /* non-fatal */ }
  return map
}

/**
 * Fallback: standard template creation for ineligible templates.
 */
async function createTemplateStandard(
  destToken: string,
  destWabaId: string,
  tpl: TransferTemplateInput,
): Promise<TemplateItemResult> {
  const doReq = async () =>
    fetch(`${META_API_BASE}/${destWabaId}/message_templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${destToken}` },
      body: JSON.stringify({
        name: tpl.name,
        category: tpl.category.toUpperCase(),
        language: tpl.language,
        components: tpl.components ?? [],
      }),
      signal: AbortSignal.timeout(15_000),
    })

  let res: Response
  try {
    res = await doReq()
    if (res.status === 429) { await sleep(2_000); res = await doReq() }
  } catch (err) {
    return {
      id: tpl.id, name: tpl.name, language: tpl.language,
      source_status: tpl.status, quality_score: tpl.quality_score ?? 'UNKNOWN',
      migration_path: 'failed', transfer_status: 'failed',
      error_message: err instanceof Error ? err.message : 'Network error',
    }
  }

  if (!res.ok) {
    let errMsg = `Meta API error ${res.status}`
    try {
      const errBody = await res.json()
      if (errBody?.error?.message) errMsg = errBody.error.message
      if (
        errBody?.error?.error_subcode === 136005 ||
        errBody?.error?.code === 136005 ||
        (errMsg).toLowerCase().includes('already exists')
      ) {
        return {
          id: tpl.id, name: tpl.name, language: tpl.language,
          source_status: tpl.status, quality_score: tpl.quality_score ?? 'UNKNOWN',
          migration_path: 'skipped', transfer_status: 'skipped',
          error_message: 'Already exists in destination account',
        }
      }
    } catch { /* non-JSON */ }
    return {
      id: tpl.id, name: tpl.name, language: tpl.language,
      source_status: tpl.status, quality_score: tpl.quality_score ?? 'UNKNOWN',
      migration_path: 'failed', transfer_status: 'failed',
      error_message: errMsg,
    }
  }

  const data = await res.json()
  return {
    id: tpl.id, name: tpl.name, language: tpl.language,
    source_status: tpl.status, quality_score: tpl.quality_score ?? 'UNKNOWN',
    migration_path: 'standard_api', transfer_status: 'submitted',
    destination_template_id: data?.id,
    meta_review_status: data?.status ?? 'PENDING',
  }
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    let body: TransferRequestBody
    try { body = await request.json() }
    catch { return NextResponse.json({ error: 'Invalid request body' }, { status: 400 }) }

    const {
      use_connected_source = false,
      source_credential_type = 'self_token',
      destination_access_token, destination_waba_id,
      destination_credential_type = 'self_token',
      templates,
      fallback_for_ineligible = false,
    } = body

    // ── Resolve source credentials ────────────────────────────────────────────
    let source_access_token: string
    let source_waba_id: string

    if (use_connected_source) {
      // Load the saved token from whatsapp_config — never expose to frontend
      const { data: config, error: configError } = await supabase
        .from('whatsapp_config')
        .select('waba_id, access_token')
        .eq('user_id', user.id)
        .single()

      if (configError || !config || !config.waba_id) {
        return NextResponse.json(
          { error: 'No connected WhatsApp account found. Connect your account in Settings first.' },
          { status: 400 },
        )
      }

      try {
        source_access_token = decrypt(config.access_token)
      } catch {
        return NextResponse.json(
          { error: 'Connected account token is corrupted. Re-save your WhatsApp config in Settings.' },
          { status: 400 },
        )
      }
      source_waba_id = config.waba_id
    } else {
      if (!body.source_access_token?.trim())
        return NextResponse.json({ error: 'source_access_token is required' }, { status: 400 })
      if (!body.source_waba_id?.trim())
        return NextResponse.json({ error: 'source_waba_id is required' }, { status: 400 })
      source_access_token = body.source_access_token.trim()
      source_waba_id = body.source_waba_id.trim()
    }
    if (!destination_access_token?.trim())
      return NextResponse.json({ error: 'destination_access_token is required' }, { status: 400 })
    if (!destination_waba_id?.trim())
      return NextResponse.json({ error: 'destination_waba_id is required' }, { status: 400 })
    if (!Array.isArray(templates) || templates.length === 0)
      return NextResponse.json({ error: 'At least one template must be selected' }, { status: 400 })

    // Create DB record
    const { data: transferRequest, error: insertErr } = await supabase
      .from('template_transfer_requests')
      .insert({
        user_id: user.id,
        source_waba_id: source_waba_id.trim(),
        source_credential_type,
        destination_waba_id: destination_waba_id.trim(),
        destination_credential_type,
        total_templates: templates.length,
        status: 'in_progress',
      })
      .select('id')
      .single()

    if (insertErr || !transferRequest) {
      console.error('[transfer] Failed to create transfer request:', insertErr)
      return NextResponse.json({ error: 'Failed to initialise transfer record' }, { status: 500 })
    }

    const requestId = transferRequest.id
    const results: TemplateItemResult[] = []

    const eligible   = templates.filter(isEligible)
    const ineligible = templates.filter((t) => !isEligible(t))

    // ── Step 1: Snapshot destination BEFORE migration ─────────────────────────
    const destBefore = await fetchDestMap(destination_access_token.trim(), destination_waba_id.trim())

    // ── Step 2: Call migrate API (no template_ids — Meta picks all eligible) ──
    let migrateError: string | null = null
    let migratedTemplateIds: string[] = []
    let failedTemplates: Record<string, string> = {}

    if (eligible.length > 0) {
      try {
        // Calculate how many pages needed (500 per page)
        const totalPages = Math.ceil(eligible.length / 500)
        for (let page = 0; page < totalPages; page++) {
          const res = await callMigrateApi(
            destination_access_token.trim(),
            destination_waba_id.trim(),
            source_waba_id.trim(),
            page,
          )
          migratedTemplateIds = [...migratedTemplateIds, ...(res.migrated_templates ?? [])]
          failedTemplates = { ...failedTemplates, ...(res.failed_templates ?? {}) }
        }
      } catch (err) {
        migrateError = err instanceof Error ? err.message : 'Migration API error'
      }
    }

    // ── Step 3: Snapshot destination AFTER migration ──────────────────────────
    // Give Meta 2 seconds to settle before fetching
    if (eligible.length > 0 && !migrateError) {
      await sleep(2_000)
    }
    const destAfter = await fetchDestMap(destination_access_token.trim(), destination_waba_id.trim())

    // ── Step 4: Map results for each selected eligible template ───────────────
    for (const tpl of eligible) {
      const key = `${tpl.name}__${tpl.language}`
      const afterEntry  = destAfter.get(key)
      const beforeEntry = destBefore.get(key)

      if (migrateError) {
        results.push({
          id: tpl.id, name: tpl.name, language: tpl.language,
          source_status: tpl.status, quality_score: tpl.quality_score ?? 'UNKNOWN',
          migration_path: 'failed', transfer_status: 'failed',
          error_message: migrateError,
        })
      } else if (afterEntry && !beforeEntry) {
        // Template appeared in destination after migration — success
        results.push({
          id: tpl.id, name: tpl.name, language: tpl.language,
          source_status: tpl.status, quality_score: tpl.quality_score ?? 'UNKNOWN',
          migration_path: 'migrate_api', transfer_status: 'migrated',
          destination_template_id: afterEntry.id,
          meta_review_status: afterEntry.status,
        })
      } else if (afterEntry && beforeEntry) {
        // Already existed before — skipped by Meta (already in destination)
        results.push({
          id: tpl.id, name: tpl.name, language: tpl.language,
          source_status: tpl.status, quality_score: tpl.quality_score ?? 'UNKNOWN',
          migration_path: 'skipped', transfer_status: 'skipped',
          destination_template_id: afterEntry.id,
          meta_review_status: afterEntry.status,
          error_message: 'Already exists in destination account',
        })
      } else {
        // Not found in destination after migration — check failed_templates
        // failed_templates uses source template IDs as keys
        const failReason = failedTemplates[tpl.id]
        results.push({
          id: tpl.id, name: tpl.name, language: tpl.language,
          source_status: tpl.status, quality_score: tpl.quality_score ?? 'UNKNOWN',
          migration_path: 'failed', transfer_status: 'failed',
          error_message: failReason ?? 'Not found in destination after migration',
        })
      }
    }

    // ── Step 5: Handle ineligible templates ───────────────────────────────────
    for (const tpl of ineligible) {
      if (!fallback_for_ineligible) {
        results.push({
          id: tpl.id, name: tpl.name, language: tpl.language,
          source_status: tpl.status, quality_score: tpl.quality_score ?? 'UNKNOWN',
          migration_path: 'skipped', transfer_status: 'skipped',
          error_message: `Not eligible: requires APPROVED + GREEN/UNKNOWN quality. Got status=${tpl.status}, quality=${tpl.quality_score ?? 'UNKNOWN'}`,
        })
      } else {
        const r = await createTemplateStandard(
          destination_access_token.trim(), destination_waba_id.trim(), tpl,
        )
        results.push(r)
      }
    }

    // ── Step 6: Persist items ─────────────────────────────────────────────────
    for (const result of results) {
      const tpl = templates.find((t) => t.id === result.id)
      await supabase.from('template_transfer_items').insert({
        request_id: requestId,
        user_id: user.id,
        template_name: result.name,
        template_category: tpl?.category ?? '',
        template_language: result.language,
        template_status: result.source_status,
        transfer_status: result.transfer_status === 'migrated' ? 'submitted' : result.transfer_status,
        destination_template_id: result.destination_template_id ?? null,
        meta_review_status: result.meta_review_status ?? null,
        error_message: result.error_message ?? null,
      })
    }

    // ── Step 7: Aggregates ────────────────────────────────────────────────────
    const migratedCount = results.filter((r) => r.transfer_status === 'migrated').length
    const submittedCount = results.filter((r) => r.transfer_status === 'submitted').length
    const failedCount   = results.filter((r) => r.transfer_status === 'failed').length
    const skippedCount  = results.filter((r) => r.transfer_status === 'skipped').length
    const successCount  = migratedCount + submittedCount

    let overallStatus: 'completed' | 'partial' | 'failed'
    if (failedCount === 0 && skippedCount === 0) overallStatus = 'completed'
    else if (successCount > 0) overallStatus = 'partial'
    else overallStatus = 'failed'

    await supabase.from('template_transfer_requests').update({
      successful_count: successCount,
      failed_count: failedCount,
      pending_count: skippedCount,
      status: overallStatus,
    }).eq('id', requestId)

    return NextResponse.json({
      request_id: requestId,
      total: templates.length,
      migrated: migratedCount,
      submitted: submittedCount,
      failed: failedCount,
      skipped: skippedCount,
      successful: successCount,
      eligible_count: eligible.length,
      ineligible_count: ineligible.length,
      status: overallStatus,
      meta_limitation_note: migratedCount > 0
        ? 'Templates migrated via Meta\'s official Migration API. Approved status is preserved. Quality rating starts at UNKNOWN and is re-evaluated after 24 hours.'
        : ineligible.length > 0
        ? `${ineligible.length} template(s) were not eligible for migration (require APPROVED + GREEN/UNKNOWN quality).`
        : null,
      results,
    })
  } catch (error) {
    console.error('[whatsapp-tools/transfer] Unexpected error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Internal server error' },
      { status: 500 },
    )
  }
}
