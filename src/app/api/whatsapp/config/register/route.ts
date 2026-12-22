/**
 * POST /api/whatsapp/config/register — body { pin?: "123456" }
 *
 * Registers the saved phone number with the WhatsApp Cloud API and
 * subscribes the app to the WABA's webhooks, using the stored (encrypted)
 * access token. Lets an already-connected user fix "#133010 Account not
 * registered" without re-entering their token.
 */
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { decrypt } from '@/lib/whatsapp/encryption'
import { ensureCloudApiReady, isValidPin } from '@/lib/whatsapp/onboarding'

export async function POST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let pin: string | null = null
  try {
    const body = (await request.json().catch(() => ({}))) as { pin?: unknown }
    if (body.pin !== undefined && body.pin !== null && body.pin !== '') {
      if (!isValidPin(body.pin)) {
        return NextResponse.json({ error: 'The two-step verification PIN must be exactly 6 digits.' }, { status: 400 })
      }
      pin = body.pin
    }
  } catch {
    // no body — register with a generated PIN
  }

  // RLS scopes this to the caller's own row.
  const { data: config, error } = await supabase
    .from('whatsapp_config')
    .select('phone_number_id, waba_id, access_token')
    .eq('user_id', user.id)
    .maybeSingle()
  if (error) return NextResponse.json({ error: 'Could not load your WhatsApp configuration.' }, { status: 500 })
  if (!config) return NextResponse.json({ error: 'Save your WhatsApp configuration first.' }, { status: 400 })

  let accessToken: string
  try {
    accessToken = decrypt(config.access_token)
  } catch {
    return NextResponse.json(
      { error: 'The saved access token cannot be read. Reset the configuration and save it again.' },
      { status: 400 },
    )
  }

  const onboarding = await ensureCloudApiReady({
    phoneNumberId: config.phone_number_id,
    wabaId: config.waba_id,
    accessToken,
    pin,
  })

  const ok = onboarding.phone.outcome === 'registered' || onboarding.phone.outcome === 'already_connected'
  return NextResponse.json({ success: ok, onboarding }, { status: ok ? 200 : 422 })
}
