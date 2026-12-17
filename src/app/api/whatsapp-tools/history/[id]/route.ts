import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

/**
 * GET /api/whatsapp-tools/history/[id]
 *
 * Returns a single transfer request with all its template items.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const supabase = await createClient()
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params

    // Fetch the parent request (RLS ensures ownership)
    const { data: transferRequest, error: reqErr } = await supabase
      .from('template_transfer_requests')
      .select('*')
      .eq('id', id)
      .eq('user_id', user.id)
      .single()

    if (reqErr || !transferRequest) {
      return NextResponse.json({ error: 'Transfer request not found' }, { status: 404 })
    }

    // Fetch all items for this request
    const { data: items, error: itemsErr } = await supabase
      .from('template_transfer_items')
      .select('*')
      .eq('request_id', id)
      .order('created_at', { ascending: true })

    if (itemsErr) {
      console.error('[history/[id]] Items fetch error:', itemsErr)
      return NextResponse.json({ error: 'Failed to fetch transfer items' }, { status: 500 })
    }

    return NextResponse.json({ request: transferRequest, items: items ?? [] })
  } catch (error) {
    console.error('[history/[id]] Unexpected error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Internal server error' },
      { status: 500 },
    )
  }
}
