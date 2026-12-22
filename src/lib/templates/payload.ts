/**
 * Convert between the builder's TemplateDraft and Meta's component format.
 *
 *   buildMetaPayload(draft)         → body for POST /{waba}/message_templates
 *   draftFromComponents(...)        → TemplateDraft for editing a stored row
 *   legacyColumns(components)       → flat columns broadcasts / inbox still read
 */
import type { CreateTemplatePayload } from '@/lib/whatsapp/template-api'
import { emptyDraft, toMetaCategory } from './constants'
import type {
  ButtonDraft,
  CardButtonDraft,
  MetaButton,
  MetaComponent,
  TemplateDraft,
  TemplateRow,
} from './types'
import { extractVariables, resizeExamples, variableCount } from './variables'

function metaButton(b: ButtonDraft | CardButtonDraft): MetaButton {
  switch (b.type) {
    case 'QUICK_REPLY':
      return { type: 'QUICK_REPLY', text: b.text.trim() }
    case 'PHONE_NUMBER':
      return { type: 'PHONE_NUMBER', text: b.text.trim(), phone_number: b.phone_number.replace(/[\s-]/g, '') }
    case 'URL': {
      const url = b.url.trim()
      const out: MetaButton = { type: 'URL', text: b.text.trim(), url }
      if (extractVariables(url).length) {
        // Meta wants the full example URL, i.e. the URL with {{1}} filled in.
        out.example = [url.replace('{{1}}', (b.example ?? '').trim())]
      }
      return out
    }
    case 'COPY_CODE':
      return { type: 'COPY_CODE', example: b.example.trim() }
  }
}

function bodyComponent(text: string, examples: string[]): MetaComponent {
  const n = variableCount(text)
  const c: MetaComponent = { type: 'BODY', text }
  if (n > 0) c.example = { body_text: [resizeExamples(examples, n).map((e) => e.trim())] }
  return c
}

/** Meta components for a (validated) draft. */
export function buildComponents(d: TemplateDraft): MetaComponent[] {
  if (d.templateType === 'otp') {
    const comps: MetaComponent[] = [
      { type: 'BODY', add_security_recommendation: d.otp.addSecurityRecommendation },
    ]
    if (d.otp.codeExpirationMinutes !== null) {
      comps.push({ type: 'FOOTER', code_expiration_minutes: d.otp.codeExpirationMinutes })
    }
    comps.push({
      type: 'BUTTONS',
      buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: d.otp.buttonText.trim() }],
    })
    return comps
  }

  if (d.carousel.enabled) {
    return [
      bodyComponent(d.body.text, d.body.examples),
      {
        type: 'CAROUSEL',
        cards: d.carousel.cards.map((card) => ({
          components: [
            { type: 'HEADER', format: d.carousel.format, example: { header_handle: [card.mediaHandle] } },
            bodyComponent(card.body, card.bodyExamples),
            { type: 'BUTTONS', buttons: card.buttons.map(metaButton) },
          ],
        })),
      },
    ]
  }

  const comps: MetaComponent[] = []
  const h = d.header
  if (h.format === 'TEXT' && h.text.trim()) {
    const c: MetaComponent = { type: 'HEADER', format: 'TEXT', text: h.text }
    if (extractVariables(h.text).length) c.example = { header_text: [h.textExample.trim()] }
    comps.push(c)
  } else if (h.format === 'IMAGE' || h.format === 'VIDEO' || h.format === 'DOCUMENT') {
    comps.push({ type: 'HEADER', format: h.format, example: { header_handle: [h.mediaHandle] } })
  }
  comps.push(bodyComponent(d.body.text, d.body.examples))
  if (d.footer.text.trim()) comps.push({ type: 'FOOTER', text: d.footer.text.trim() })
  if (d.buttons.length) comps.push({ type: 'BUTTONS', buttons: d.buttons.map(metaButton) })
  return comps
}

export function buildMetaPayload(d: TemplateDraft): CreateTemplatePayload {
  return {
    name: d.name,
    language: d.language,
    category: d.category,
    components: buildComponents(d),
  }
}

// ── Reverse: stored components → draft ──────────────────────────────────────

function draftButton(b: MetaButton): ButtonDraft | null {
  switch (b.type) {
    case 'QUICK_REPLY':
      return { type: 'QUICK_REPLY', text: b.text ?? '' }
    case 'PHONE_NUMBER':
      return { type: 'PHONE_NUMBER', text: b.text ?? '', phone_number: b.phone_number ?? '' }
    case 'URL': {
      const url = b.url ?? ''
      const exampleUrl = Array.isArray(b.example) ? b.example[0] : b.example
      let example = ''
      if (exampleUrl && url.includes('{{1}}')) {
        const prefix = url.slice(0, url.indexOf('{{1}}'))
        example = exampleUrl.startsWith(prefix) ? exampleUrl.slice(prefix.length) : exampleUrl
      }
      return { type: 'URL', text: b.text ?? '', url, example }
    }
    case 'COPY_CODE':
      return { type: 'COPY_CODE', example: (Array.isArray(b.example) ? b.example[0] : b.example) ?? '' }
    default:
      return null
  }
}

export function draftFromComponents(
  components: MetaComponent[],
  meta: { name: string; language: string; category: string; templateType?: string; libraryKey?: string },
): TemplateDraft {
  const d = emptyDraft()
  d.name = meta.name
  d.language = meta.language
  d.category = toMetaCategory(meta.category)
  d.libraryKey = meta.libraryKey

  const isOtp =
    meta.templateType === 'otp' ||
    components.some((c) => c.type === 'BUTTONS' && c.buttons?.some((b) => b.type === 'OTP'))
  if (isOtp) {
    d.templateType = 'otp'
    d.category = 'AUTHENTICATION'
    const body = components.find((c) => c.type === 'BODY')
    const footer = components.find((c) => c.type === 'FOOTER')
    const btn = components.find((c) => c.type === 'BUTTONS')?.buttons?.find((b) => b.type === 'OTP')
    d.otp = {
      addSecurityRecommendation: body?.add_security_recommendation ?? true,
      codeExpirationMinutes: footer?.code_expiration_minutes ?? null,
      buttonText: btn?.text ?? 'Copy code',
    }
    return d
  }

  for (const c of components) {
    if (c.type === 'HEADER') {
      const fmt = (c.format ?? 'TEXT').toUpperCase()
      if (fmt === 'TEXT') {
        d.header = { ...d.header, format: 'TEXT', text: c.text ?? '', textExample: c.example?.header_text?.[0] ?? '' }
      } else if (fmt === 'IMAGE' || fmt === 'VIDEO' || fmt === 'DOCUMENT') {
        d.header = { ...d.header, format: fmt, mediaHandle: c.example?.header_handle?.[0] ?? '' }
      }
    } else if (c.type === 'BODY') {
      d.body = { text: c.text ?? '', examples: resizeExamples(c.example?.body_text?.[0] ?? [], variableCount(c.text ?? '')) }
    } else if (c.type === 'FOOTER') {
      d.footer = { text: c.text ?? '' }
    } else if (c.type === 'BUTTONS') {
      d.buttons = (c.buttons ?? []).map(draftButton).filter((b): b is ButtonDraft => b !== null)
    } else if (c.type === 'CAROUSEL') {
      const cards = c.cards ?? []
      const fmt = cards[0]?.components.find((x) => x.type === 'HEADER')?.format?.toUpperCase()
      d.carousel = {
        enabled: true,
        format: fmt === 'VIDEO' ? 'VIDEO' : 'IMAGE',
        cards: cards.map((card) => {
          const head = card.components.find((x) => x.type === 'HEADER')
          const body = card.components.find((x) => x.type === 'BODY')
          const btns = card.components.find((x) => x.type === 'BUTTONS')?.buttons ?? []
          return {
            mediaHandle: head?.example?.header_handle?.[0] ?? '',
            body: body?.text ?? '',
            bodyExamples: resizeExamples(body?.example?.body_text?.[0] ?? [], variableCount(body?.text ?? '')),
            buttons: btns
              .map(draftButton)
              .filter((b): b is CardButtonDraft => !!b && b.type !== 'COPY_CODE'),
          }
        }),
      }
    }
  }
  return d
}

/** Components for a row; rebuilds them from legacy columns when missing. */
export function rowComponents(row: Pick<TemplateRow, 'components' | 'header_type' | 'header_content' | 'body_text' | 'footer_text' | 'buttons'>): MetaComponent[] {
  if (Array.isArray(row.components) && row.components.length) return row.components
  const comps: MetaComponent[] = []
  const ht = (row.header_type ?? '').toUpperCase()
  if (ht === 'TEXT' && row.header_content) comps.push({ type: 'HEADER', format: 'TEXT', text: row.header_content })
  else if (ht === 'IMAGE' || ht === 'VIDEO' || ht === 'DOCUMENT') comps.push({ type: 'HEADER', format: ht })
  comps.push({ type: 'BODY', text: row.body_text ?? '' })
  if (row.footer_text) comps.push({ type: 'FOOTER', text: row.footer_text })
  if (Array.isArray(row.buttons) && row.buttons.length) comps.push({ type: 'BUTTONS', buttons: row.buttons as MetaButton[] })
  return comps
}

export function draftFromRow(row: TemplateRow): TemplateDraft {
  return draftFromComponents(rowComponents(row), {
    name: row.name,
    language: row.language ?? 'en',
    category: row.category,
    templateType: row.template_type,
    libraryKey: row.library_key ?? undefined,
  })
}

/**
 * Flat columns kept for broadcasts / inbox: header_type, header_content,
 * body_text, footer_text, buttons.
 */
export function legacyColumns(components: MetaComponent[]): {
  header_type: 'text' | 'image' | 'video' | 'document' | null
  header_content: string | null
  body_text: string
  footer_text: string | null
  buttons: MetaButton[] | null
} {
  const header = components.find((c) => c.type === 'HEADER')
  const body = components.find((c) => c.type === 'BODY')
  const footer = components.find((c) => c.type === 'FOOTER')
  const buttons = components.find((c) => c.type === 'BUTTONS')
  const fmt = header?.format?.toLowerCase()
  const isOtp = buttons?.buttons?.some((b) => b.type === 'OTP')
  return {
    header_type: fmt === 'text' || fmt === 'image' || fmt === 'video' || fmt === 'document' ? fmt : null,
    header_content: header?.text ?? null,
    body_text: body?.text ?? (isOtp ? '{{1}} is your verification code.' : ''),
    footer_text: footer?.text ?? (footer?.code_expiration_minutes ? `This code expires in ${footer.code_expiration_minutes} minutes.` : null),
    buttons: buttons?.buttons?.length ? buttons.buttons : null,
  }
}
