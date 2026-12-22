/**
 * GET    /api/templates/[id]  — template, editable draft and submission details
 * PATCH  /api/templates/[id]  — save a draft, or edit a submitted template on Meta
 * DELETE /api/templates/[id]  — delete on Meta (when submitted) and locally
 */
import { NextResponse } from 'next/server'
import { parseDraft } from '@/lib/templates/parse'
import { deleteTemplates, getTemplate, updateTemplate } from '@/lib/templates/service'
import { adminDb, contextLoader, errorResponse, isUuid, readJson, requireUser } from '@/lib/templates/http'

type Ctx = { params: Promise<{ id: string }> }

export async function GET(_request: Request, { params }: Ctx) {
  const auth = await requireUser()
  if (auth instanceof NextResponse) return auth
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Template not found.' }, { status: 404 })
  try {
    return NextResponse.json(await getTemplate(adminDb(), auth.userId, id))
  } catch (err) {
    return errorResponse(err, 'Could not load the template')
  }
}

export async function PATCH(request: Request, { params }: Ctx) {
  const auth = await requireUser()
  if (auth instanceof NextResponse) return auth
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Template not found.' }, { status: 404 })
  try {
    const body = (await readJson(request)) as { draft?: unknown }
    const result = await updateTemplate(adminDb(), auth.userId, id, parseDraft(body?.draft), contextLoader(auth.userId))
    return NextResponse.json(result)
  } catch (err) {
    return errorResponse(err, 'Could not update the template')
  }
}

export async function DELETE(_request: Request, { params }: Ctx) {
  const auth = await requireUser()
  if (auth instanceof NextResponse) return auth
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Template not found.' }, { status: 404 })
  try {
    const result = await deleteTemplates(adminDb(), auth.userId, [id], contextLoader(auth.userId))
    if (result.failed.length) {
      const f = result.failed[0]
      const status = f.error === 'Template not found.' ? 404 : 502
      return NextResponse.json({ error: f.error, ...result }, { status })
    }
    return NextResponse.json(result)
  } catch (err) {
    return errorResponse(err, 'Could not delete the template')
  }
}
