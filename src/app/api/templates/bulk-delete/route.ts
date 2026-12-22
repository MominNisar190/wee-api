/**
 * POST /api/templates/bulk-delete — body { ids: string[] } (max 200).
 * Deletes each template on Meta (when submitted) and locally; reports
 * per-template failures instead of stopping at the first one.
 */
import { NextResponse } from 'next/server'
import { deleteTemplates } from '@/lib/templates/service'
import { adminDb, contextLoader, errorResponse, isUuid, readJson, requireUser } from '@/lib/templates/http'

export async function POST(request: Request) {
  const auth = await requireUser()
  if (auth instanceof NextResponse) return auth
  try {
    const body = (await readJson(request)) as { ids?: unknown }
    const ids = Array.isArray(body?.ids) ? body.ids.filter(isUuid) : []
    if (ids.length === 0) return NextResponse.json({ error: 'Select at least one template.' }, { status: 400 })
    if (ids.length > 200) return NextResponse.json({ error: 'Delete at most 200 templates at a time.' }, { status: 400 })
    return NextResponse.json(await deleteTemplates(adminDb(), auth.userId, ids, contextLoader(auth.userId)))
  } catch (err) {
    return errorResponse(err, 'Could not delete templates')
  }
}
