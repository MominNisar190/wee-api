/**
 * POST /api/uploads/media
 *
 * Accepts a multipart/form-data request with a single "file" field.
 * Uploads it to the `broadcast-media` Supabase Storage bucket and
 * returns the permanent public URL that Meta can fetch when sending
 * template messages with image/video/document headers.
 *
 * Bucket must be public (or have a public policy) so Meta can reach it.
 * Create it in Supabase Dashboard → Storage → New bucket:
 *   Name: broadcast-media
 *   Public: ✓
 */
import { NextResponse } from 'next/server'
import { createClient as createServerClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'

const BUCKET = 'broadcast-media'
const MAX_SIZE_BYTES = 16 * 1024 * 1024 // 16 MB — Meta's max for images/docs

const ALLOWED_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
}

function adminClient() {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
  )
}

export async function POST(request: Request) {
  // Auth check
  const supabase = await createClient()
  const { data: { user }, error: authErr } = await supabase.auth.getUser()
  if (authErr || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return NextResponse.json({ error: 'Invalid form data' }, { status: 400 })
  }

  const file = formData.get('file')
  if (!file || !(file instanceof File)) {
    return NextResponse.json({ error: 'No file provided' }, { status: 400 })
  }

  if (file.size > MAX_SIZE_BYTES) {
    return NextResponse.json(
      { error: `File too large. Maximum size is ${MAX_SIZE_BYTES / 1024 / 1024} MB.` },
      { status: 413 },
    )
  }

  const ext = ALLOWED_MIME[file.type]
  if (!ext) {
    return NextResponse.json(
      { error: `Unsupported file type: ${file.type}` },
      { status: 415 },
    )
  }

  const arrayBuffer = await file.arrayBuffer()
  const buffer = Buffer.from(arrayBuffer)

  // Unique path: userId/timestamp-random.ext — avoids collisions
  const timestamp = Date.now()
  const rand = Math.random().toString(36).slice(2, 8)
  const path = `${user.id}/${timestamp}-${rand}.${ext}`

  const admin = adminClient()
  // Auto-create the bucket if it doesn't exist yet
  const { data: buckets } = await admin.storage.listBuckets()
  const bucketExists = buckets?.some((b) => b.name === BUCKET)
  if (!bucketExists) {
    const { error: createErr } = await admin.storage.createBucket(BUCKET, {
      public: true,
      fileSizeLimit: MAX_SIZE_BYTES,
      allowedMimeTypes: Object.keys(ALLOWED_MIME),
    })
    if (createErr) {
      console.error('[uploads/media] bucket create error:', createErr.message)
      return NextResponse.json(
        { error: `Storage setup failed: ${createErr.message}` },
        { status: 500 },
      )
    }
    console.log(`[uploads/media] created bucket "${BUCKET}"`)
  }

  const { error: uploadErr } = await admin.storage
    .from(BUCKET)
    .upload(path, buffer, {
      contentType: file.type,
      upsert: false,
    })

  if (uploadErr) {
    console.error('[uploads/media] upload error:', uploadErr.message)
    return NextResponse.json(
      { error: `Upload failed: ${uploadErr.message}` },
      { status: 500 },
    )
  }

  // Get permanent public URL
  const { data: urlData } = admin.storage.from(BUCKET).getPublicUrl(path)

  return NextResponse.json({
    url: urlData.publicUrl,
    path,
    mimeType: file.type,
    size: file.size,
  })
}
