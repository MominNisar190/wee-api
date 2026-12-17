import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

/**
 * POST /api/whatsapp-tools/validate
 *
 * Validates that a given access_token + waba_id pair is functional by
 * performing a lightweight Meta API call (fetching WABA metadata).
 *
 * Body: { access_token: string, waba_id: string }
 *
 * Returns: { valid: true, waba_name?: string } | { valid: false, error: string }
 */

const META_API_VERSION = process.env.META_API_VERSION ?? 'v21.0'
const META_API_BASE = `https://graph.facebook.com/${META_API_VERSION}`

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    let body: { access_token?: string; waba_id?: string }
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
    }

    const { access_token, waba_id } = body

    if (!access_token?.trim() || !waba_id?.trim()) {
      return NextResponse.json(
        { valid: false, error: 'access_token and waba_id are required' },
        { status: 400 },
      )
    }

    // Lightweight probe: fetch WABA metadata
    let metaRes: Response
    try {
      metaRes = await fetch(
        `${META_API_BASE}/${waba_id.trim()}?fields=id,name,currency`,
        {
          headers: { Authorization: `Bearer ${access_token.trim()}` },
          signal: AbortSignal.timeout(10_000),
        },
      )
    } catch (fetchErr) {
      const msg = fetchErr instanceof Error ? fetchErr.message : 'Network error'
      return NextResponse.json({ valid: false, error: `Network error: ${msg}` })
    }

    if (!metaRes.ok) {
      let errMsg = `Meta API error ${metaRes.status}`
      try {
        const errBody = await metaRes.json()
        if (errBody?.error?.message) errMsg = errBody.error.message
      } catch { /* non-JSON */ }
      return NextResponse.json({ valid: false, error: errMsg })
    }

    const data = await metaRes.json()
    return NextResponse.json({ valid: true, waba_name: data?.name ?? null })
  } catch (error) {
    console.error('[whatsapp-tools/validate] Unexpected error:', error)
    return NextResponse.json(
      { valid: false, error: error instanceof Error ? error.message : 'Internal server error' },
      { status: 500 },
    )
  }
}
