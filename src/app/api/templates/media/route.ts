/**
 * POST /api/templates/media — multipart { file, format: IMAGE|VIDEO|DOCUMENT }.
 * Uploads a sample header file to Meta (Resumable Upload API) and returns
 * the handle used in example.header_handle. Uses META_APP_ID when set,
 * otherwise the app that issued the connected access token.
 */
import { NextResponse } from 'next/server'
import { MEDIA_RULES } from '@/lib/templates/constants'
import { TemplateError, metaFailure } from '@/lib/templates/service'
import { contextLoader, errorResponse, requireUser } from '@/lib/templates/http'
import { getAppIdForToken, uploadTemplateMedia } from '@/lib/whatsapp/template-api'

export async function POST(request: Request) {
  const auth = await requireUser()
  if (auth instanceof NextResponse) return auth
  try {
    let form: FormData
    try {
      form = await request.formData()
    } catch {
      throw new TemplateError(400, 'Send the file as multipart/form-data.')
    }
    const format = String(form.get('format') ?? '').toUpperCase() as keyof typeof MEDIA_RULES
    const rule = MEDIA_RULES[format]
    if (!rule) throw new TemplateError(400, 'format must be IMAGE, VIDEO or DOCUMENT.')
    const file = form.get('file')
    if (!(file instanceof File)) throw new TemplateError(400, 'Choose a file to upload.')
    if (!(rule.mime as readonly string[]).includes(file.type)) throw new TemplateError(400, `Unsupported file type. Use ${rule.label}.`)
    if (file.size === 0 || file.size > rule.maxBytes) throw new TemplateError(400, `File is too large. Use ${rule.label}.`)

    const ctx = await contextLoader(auth.userId)()
    try {
      // META_APP_ID is optional: otherwise use the app that issued the token.
      const appId = process.env.META_APP_ID || (await getAppIdForToken(ctx.accessToken))
      const handle = await uploadTemplateMedia({
        appId,
        accessToken: ctx.accessToken,
        fileName: file.name.replace(/[^\w.\-]/g, '_').slice(0, 100) || 'sample',
        fileType: file.type,
        data: await file.arrayBuffer(),
      })
      return NextResponse.json({ handle })
    } catch (err) {
      throw metaFailure(err, 'Uploading the sample to Meta')
    }
  } catch (err) {
    return errorResponse(err, 'Could not upload the sample')
  }
}
