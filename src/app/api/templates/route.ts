/**
 * GET  /api/templates  — list the workspace's templates with filters,
 *                         pagination, stats and filter facets.
 * POST /api/templates  — create a template from a builder draft.
 *                         Body: { draft, submit?: boolean }. With submit,
 *                         the template is sent to Meta for review.
 */
import { NextResponse } from 'next/server'
import { parseDraft } from '@/lib/templates/parse'
import { createTemplate, listQueryFromParams, listTemplates } from '@/lib/templates/service'
import { adminDb, contextLoader, currentWabaId, errorResponse, readJson, requireUser } from '@/lib/templates/http'

export async function GET(request: Request) {
  const auth = await requireUser()
  if (auth instanceof NextResponse) return auth
  try {
    const query = listQueryFromParams(new URL(request.url).searchParams)
    const result = await listTemplates(adminDb(), auth.userId, await currentWabaId(auth.userId), query)
    return NextResponse.json(result)
  } catch (err) {
    return errorResponse(err, 'Could not load templates')
  }
}

export async function POST(request: Request) {
  const auth = await requireUser()
  if (auth instanceof NextResponse) return auth
  try {
    const body = (await readJson(request)) as { draft?: unknown; submit?: unknown }
    const draft = parseDraft(body?.draft)
    const result = await createTemplate(adminDb(), auth.userId, draft, {
      submit: body?.submit === true,
      getContext: contextLoader(auth.userId),
    })
    return NextResponse.json(result, { status: 201 })
  } catch (err) {
    return errorResponse(err, 'Could not create the template')
  }
}
