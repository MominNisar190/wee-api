/**
 * GET /api/templates/export?format=csv|json&ids=a,b&… — download the
 * workspace's templates (same filters as the list, or an explicit id list).
 */
import { NextResponse } from 'next/server'
import { listQueryFromParams, listTemplates, toCsv } from '@/lib/templates/service'
import { adminDb, currentWabaId, errorResponse, isUuid, requireUser } from '@/lib/templates/http'

export async function GET(request: Request) {
  const auth = await requireUser()
  if (auth instanceof NextResponse) return auth
  try {
    const sp = new URL(request.url).searchParams
    const result = await listTemplates(adminDb(), auth.userId, await currentWabaId(auth.userId), {
      ...listQueryFromParams(sp),
      all: true,
    })
    const ids = (sp.get('ids') ?? '').split(',').filter(isUuid)
    const rows = ids.length ? result.rows.filter((r) => ids.includes(r.id)) : result.rows

    const stamp = new Date().toISOString().slice(0, 10)
    if (sp.get('format') === 'json') {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const out = rows.map(({ submission_response, ...r }) => r)
      return new NextResponse(JSON.stringify(out, null, 2), {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="templates-${stamp}.json"`,
        },
      })
    }
    return new NextResponse('\uFEFF' + toCsv(rows), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="templates-${stamp}.csv"`,
      },
    })
  } catch (err) {
    return errorResponse(err, 'Could not export templates')
  }
}
