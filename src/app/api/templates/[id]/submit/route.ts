/**
 * POST /api/templates/[id]/submit — submit a saved draft to Meta for review.
 */
import { NextResponse } from 'next/server'
import { submitTemplate } from '@/lib/templates/service'
import { adminDb, contextLoader, errorResponse, isUuid, requireUser } from '@/lib/templates/http'

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireUser()
  if (auth instanceof NextResponse) return auth
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Template not found.' }, { status: 404 })
  try {
    const row = await submitTemplate(adminDb(), auth.userId, id, contextLoader(auth.userId))
    return NextResponse.json({ row, submitted: true })
  } catch (err) {
    return errorResponse(err, 'Could not submit the template')
  }
}
