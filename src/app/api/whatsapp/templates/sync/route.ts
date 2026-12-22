/**
 * POST /api/whatsapp/templates/sync — pull every template of the connected
 * WABA from Meta into message_templates (see src/lib/templates/sync.ts for
 * the matching, draft-protection and idempotency rules).
 *
 * Response:
 *   default      JSON SyncResult
 *   ?stream=1    NDJSON: {type:'progress',…} lines, then {type:'done',result}
 *                or {type:'error',error}. Lets the UI show live progress.
 *
 * Auth: session user; reads/writes go through the service role filtered by
 * that user's id. The access token never leaves the server.
 */
import { NextResponse } from 'next/server'
import { syncTemplates, type SyncProgress } from '@/lib/templates/sync'
import { metaFailure } from '@/lib/templates/service'
import { adminDb, contextLoader, errorResponse, requireUser } from '@/lib/templates/http'

export async function POST(request: Request) {
  const auth = await requireUser()
  if (auth instanceof NextResponse) return auth

  let ctx
  try {
    ctx = await contextLoader(auth.userId)()
  } catch (err) {
    return errorResponse(err, 'Could not load your WhatsApp connection')
  }

  const run = (onProgress?: (p: SyncProgress) => void) =>
    syncTemplates({ db: adminDb(), userId: auth.userId, wabaId: ctx.wabaId, accessToken: ctx.accessToken, onProgress })

  if (new URL(request.url).searchParams.get('stream') !== '1') {
    try {
      return NextResponse.json(await run())
    } catch (err) {
      return errorResponse(metaFailure(err, 'Sync with WhatsApp'))
    }
  }

  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (obj: unknown) => controller.enqueue(encoder.encode(JSON.stringify(obj) + '\n'))
      try {
        const result = await run((p) => send({ type: 'progress', ...p }))
        send({ type: 'done', result })
      } catch (err) {
        const failure = metaFailure(err, 'Sync with WhatsApp')
        send({ type: 'error', error: failure.message, status: failure.status })
      } finally {
        controller.close()
      }
    },
  })
  return new Response(stream, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}
