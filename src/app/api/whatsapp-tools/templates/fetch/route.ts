import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { decrypt } from '@/lib/whatsapp/encryption'

/**
 * POST /api/whatsapp-tools/templates/fetch
 *
 * Fetches WhatsApp message templates from a source WABA.
 *
 * Body:
 *   { use_connected_source: true }
 *   OR
 *   { access_token: string, waba_id: string }
 */

const META_API_VERSION = process.env.META_API_VERSION ?? 'v21.0'
const META_API_BASE = `https://graph.facebook.com/${META_API_VERSION}`
const PAGE_CAP = 20

export interface MetaTemplateComponent {
  type: string
  format?: string
  text?: string
  buttons?: MetaTemplateButton[]
  example?: Record<string, unknown>
}

export interface MetaTemplateButton {
  type: string
  text?: string
  url?: string
  phone_number?: string
}

export interface MetaTemplate {
  id: string
  name: string
  language: string
  status: string
  category: string
  components?: MetaTemplateComponent[]
  quality_score?: { score: string }
  rejected_reason?: string
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    let body: { use_connected_source?: boolean; access_token?: string; waba_id?: string }
    try { body = await request.json() }
    catch { return NextResponse.json({ error: 'Invalid request body' }, { status: 400 }) }

    let access_token: string
    let waba_id: string

    if (body.use_connected_source) {
      const { data: config, error: configError } = await supabase
        .from('whatsapp_config')
        .select('waba_id, access_token')
        .eq('user_id', user.id)
        .single()

      if (configError || !config || !config.waba_id) {
        return NextResponse.json(
          { error: 'No connected WhatsApp account found. Connect in Settings first.' },
          { status: 400 },
        )
      }
      try {
        access_token = decrypt(config.access_token)
      } catch {
        return NextResponse.json(
          { error: 'Connected account token is corrupted. Re-save in Settings.' },
          { status: 400 },
        )
      }
      waba_id = config.waba_id
    } else {
      if (!body.access_token?.trim())
        return NextResponse.json({ error: 'access_token is required' }, { status: 400 })
      if (!body.waba_id?.trim())
        return NextResponse.json({ error: 'waba_id is required' }, { status: 400 })
      access_token = body.access_token.trim()
      waba_id = body.waba_id.trim()
    }

    // Paginate through all templates
    const templates: MetaTemplate[] = []
    let nextUrl: string | null =
      `${META_API_BASE}/${waba_id}/message_templates` +
      `?limit=100&fields=id,name,language,status,category,components,quality_score,rejected_reason`
    let pageCount = 0

    while (nextUrl && pageCount < PAGE_CAP) {
      pageCount++
      let metaRes: Response
      try {
        metaRes = await fetch(nextUrl, {
          headers: { Authorization: `Bearer ${access_token}` },
          signal: AbortSignal.timeout(10_000),
        })
      } catch (fetchErr) {
        return NextResponse.json(
          { error: `Failed to reach Meta API: ${fetchErr instanceof Error ? fetchErr.message : 'Network error'}` },
          { status: 502 },
        )
      }

      if (!metaRes.ok) {
        let metaErrMsg = `Meta API error ${metaRes.status}`
        try {
          const errBody = await metaRes.json()
          if (errBody?.error?.message) metaErrMsg = errBody.error.message
        } catch { /* non-JSON */ }
        const status = metaRes.status === 400 || metaRes.status === 401 ? 400 : 502
        return NextResponse.json({ error: metaErrMsg }, { status })
      }

      const metaBody: { data?: MetaTemplate[]; paging?: { next?: string } } = await metaRes.json()
      if (metaBody.data) templates.push(...metaBody.data)
      nextUrl = metaBody.paging?.next ?? null
    }

    return NextResponse.json({
      templates,
      total: templates.length,
      truncated: pageCount >= PAGE_CAP && nextUrl !== null,
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Internal server error' },
      { status: 500 },
    )
  }
}
