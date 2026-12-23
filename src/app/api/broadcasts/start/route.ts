/**
 * POST /api/broadcasts/start
 *
 * Saves a broadcast: creates the broadcast row (status 'draft') and its
 * recipient rows, then returns the broadcast ID. Nothing is sent here —
 * the owner reviews the saved broadcast and starts it with
 * POST /api/broadcasts/[id]/launch.
 *
 * Body:
 *   {
 *     name: string
 *     template_name: string
 *     template_language: string
 *     template_variables: Record<string, VariableMapping>
 *     audience_filter: AudienceConfig
 *     contacts: Array<{ id: string; phone: string; name?: string; ... }>
 *     send_rate_per_sec: 40 | 60 | 80
 *     scheduled_at?: ISO string — applied when the broadcast is launched
 *   }
 */
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { parseScheduledAt } from '@/lib/broadcasts/schedule'
import { isSendRate, SEND_RATES } from '@/lib/broadcasts/send-rate'

const INSERT_BATCH = 200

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

    // Rate limit: max 5 campaign starts per minute per user
    const rl = checkRateLimit(`broadcast-start:${user.id}`, RATE_LIMITS.broadcast)
    if (!rl.success) return rateLimitResponse(rl)

    const body = await request.json()
    const {
      name,
      template_name,
      template_language,
      template_variables,
      header_media_url,
      header_media_type,
      audience_filter,
      contacts,
      scheduled_at,
      send_rate_per_sec,
    } = body

    const schedule = parseScheduledAt(scheduled_at)
    if (!schedule.ok) {
      return NextResponse.json({ error: schedule.error }, { status: 400 })
    }
    if (!isSendRate(send_rate_per_sec)) {
      return NextResponse.json(
        { error: `send_rate_per_sec must be one of ${SEND_RATES.join(', ')}` },
        { status: 400 },
      )
    }

    if (!name?.trim()) {
      return NextResponse.json({ error: 'name is required' }, { status: 400 })
    }
    if (!template_name) {
      return NextResponse.json({ error: 'template_name is required' }, { status: 400 })
    }
    if (!Array.isArray(contacts) || contacts.length === 0) {
      return NextResponse.json({ error: 'No contacts provided' }, { status: 400 })
    }

    // 1. Create broadcast row
    const { data: broadcast, error: bcErr } = await supabase
      .from('broadcasts')
      .insert({
        user_id: user.id,
        name: name.trim(),
        template_name,
        template_language: template_language ?? 'en_US',
        template_variables: template_variables ?? {},
        header_media_url: header_media_url ?? null,
        header_media_type: header_media_type ?? null,
        audience_filter: audience_filter ?? {},
        // Saved, not sent: the owner starts it from the broadcast page.
        status: 'draft',
        scheduled_at: schedule.scheduled ? schedule.at.toISOString() : null,
        send_rate_per_sec,
        total_recipients: contacts.length,
        sent_count: 0,
        delivered_count: 0,
        read_count: 0,
        replied_count: 0,
        failed_count: 0,
      })
      .select()
      .single()

    if (bcErr || !broadcast) {
      return NextResponse.json(
        { error: `Failed to create broadcast: ${bcErr?.message}` },
        { status: 500 },
      )
    }

    // 2. Insert recipient rows in batches — store phone+name so they
    // survive contact deletion (contact_id set NULL on DELETE SET NULL).
    const recipientRows = contacts.map((c: { id: string; phone?: string; name?: string }) => ({
      broadcast_id: broadcast.id,
      contact_id: c.id,
      contact_phone: c.phone ?? null,
      contact_name: c.name ?? null,
      status: 'pending',
    }))

    for (let i = 0; i < recipientRows.length; i += INSERT_BATCH) {
      const { error: recErr } = await supabase
        .from('broadcast_recipients')
        .insert(recipientRows.slice(i, i + INSERT_BATCH))

      if (recErr) {
        // Roll back broadcast row
        await supabase.from('broadcasts').delete().eq('id', broadcast.id)
        return NextResponse.json(
          { error: `Failed to insert recipients: ${recErr.message}` },
          { status: 500 },
        )
      }
    }

    return NextResponse.json({
      success: true,
      broadcastId: broadcast.id,
      status: 'draft',
      scheduledAt: schedule.scheduled ? schedule.at.toISOString() : null,
      sendRatePerSec: send_rate_per_sec,
      message: 'Broadcast saved. Start it from the broadcast page.',
      totalRecipients: contacts.length,
    })
  } catch (err) {
    console.error('[broadcasts/start] error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal error' },
      { status: 500 },
    )
  }
}
