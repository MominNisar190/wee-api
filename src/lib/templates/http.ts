/**
 * Shared helpers for the /api/templates route handlers.
 *
 * Auth: the session is read with the user's cookie client
 * (supabase.auth.getUser()), then all data access goes through the
 * service-role client with an explicit user_id filter. The service role is
 * needed because status / Meta fields are write-protected for the
 * `authenticated` role by the message_templates_guard trigger (mig. 022).
 */
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { TemplateError, loadWhatsAppContext, type ContextLoader } from './service'

export async function requireUser(): Promise<{ userId: string } | NextResponse> {
  const supabase = await createClient()
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser()
  if (error || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return { userId: user.id }
}

export function adminDb() {
  return supabaseAdmin()
}

/** The user's current WABA id, or null when WhatsApp isn't connected. */
export async function currentWabaId(userId: string): Promise<string | null> {
  const { data } = await adminDb().from('whatsapp_config').select('waba_id').eq('user_id', userId).maybeSingle()
  return (data?.waba_id as string | undefined) ?? null
}

export function contextLoader(userId: string): ContextLoader {
  let cached: ReturnType<ContextLoader> | null = null
  return () => (cached ??= loadWhatsAppContext(adminDb(), userId))
}

export function errorResponse(err: unknown, fallback = 'Something went wrong'): NextResponse {
  if (err instanceof TemplateError) {
    return NextResponse.json({ ...err.extra, error: err.message, issues: err.issues ?? undefined }, { status: err.status })
  }
  console.error('[templates]', err instanceof Error ? err.message : err)
  return NextResponse.json({ error: fallback }, { status: 500 })
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v)
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    throw new TemplateError(400, 'Invalid JSON body.')
  }
}
