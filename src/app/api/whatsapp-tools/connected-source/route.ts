import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { decrypt } from '@/lib/whatsapp/encryption'

/**
 * GET /api/whatsapp-tools/connected-source
 *
 * Returns the connected WhatsApp account's WABA ID for use as the
 * transfer source. The access token is NEVER returned to the frontend —
 * it stays server-side only.
 *
 * Response: { waba_id: string, phone_number_id: string, connected: true }
 *           { connected: false, error: string }
 */
export async function GET() {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { data: config, error: configError } = await supabase
      .from('whatsapp_config')
      .select('waba_id, phone_number_id, access_token, status')
      .eq('user_id', user.id)
      .single()

    if (configError || !config) {
      return NextResponse.json({ connected: false, error: 'No WhatsApp account connected' })
    }

    if (config.status !== 'connected') {
      return NextResponse.json({ connected: false, error: 'WhatsApp account is not connected' })
    }

    if (!config.waba_id) {
      return NextResponse.json({ connected: false, error: 'WABA ID not set in connected account' })
    }

    // Verify token is decryptable — don't expose it
    try {
      decrypt(config.access_token)
    } catch {
      return NextResponse.json({ connected: false, error: 'Connected account token is corrupted — re-save in Settings' })
    }

    return NextResponse.json({
      connected: true,
      waba_id: config.waba_id,
      phone_number_id: config.phone_number_id,
    })
  } catch (error) {
    return NextResponse.json(
      { connected: false, error: error instanceof Error ? error.message : 'Internal server error' },
      { status: 500 },
    )
  }
}
