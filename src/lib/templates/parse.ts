/**
 * Turn untrusted JSON from a request into a well-typed TemplateDraft.
 * Unknown fields are dropped, strings are capped, arrays are bounded.
 * Business rules are checked afterwards by validateTemplate().
 */
import { emptyDraft } from './constants'
import type { ButtonDraft, CardButtonDraft, CarouselCardDraft, TemplateDraft } from './types'

const str = (v: unknown, max = 4096): string => (typeof v === 'string' ? v.slice(0, max) : '')
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : [])

function parseButton(v: unknown): ButtonDraft | null {
  const b = obj(v)
  switch (b.type) {
    case 'QUICK_REPLY':
      return { type: 'QUICK_REPLY', text: str(b.text, 100) }
    case 'URL':
      return { type: 'URL', text: str(b.text, 100), url: str(b.url, 2100), example: str(b.example, 500) }
    case 'PHONE_NUMBER':
      return { type: 'PHONE_NUMBER', text: str(b.text, 100), phone_number: str(b.phone_number, 40) }
    case 'COPY_CODE':
      return { type: 'COPY_CODE', example: str(b.example, 50) }
    default:
      return null
  }
}

export function parseDraft(input: unknown): TemplateDraft {
  const i = obj(input)
  const d = emptyDraft()
  d.name = str(i.name, 600).trim()
  const cat = str(i.category).toUpperCase()
  d.category = cat === 'UTILITY' || cat === 'AUTHENTICATION' ? cat : cat === 'MARKETING' ? 'MARKETING' : ('' as never)
  d.language = str(i.language, 20)
  d.templateType = i.templateType === 'otp' ? 'otp' : 'standard'
  d.libraryKey = str(i.libraryKey, 100) || undefined

  const h = obj(i.header)
  const fmt = str(h.format).toUpperCase()
  d.header = {
    format: (['NONE', 'TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT'].includes(fmt) ? fmt : 'NONE') as TemplateDraft['header']['format'],
    text: str(h.text, 200),
    textExample: str(h.textExample, 500),
    mediaHandle: str(h.mediaHandle, 2000),
  }

  const body = obj(i.body)
  d.body = { text: str(body.text, 2000), examples: arr(body.examples, 50).map((e) => str(e, 500)) }
  d.footer = { text: str(obj(i.footer).text, 200) }
  d.buttons = arr(i.buttons, 20).map(parseButton).filter((b): b is ButtonDraft => b !== null)

  const c = obj(i.carousel)
  d.carousel = {
    enabled: c.enabled === true,
    format: str(c.format).toUpperCase() === 'VIDEO' ? 'VIDEO' : 'IMAGE',
    cards: arr(c.cards, 12).map((raw): CarouselCardDraft => {
      const card = obj(raw)
      return {
        mediaHandle: str(card.mediaHandle, 2000),
        body: str(card.body, 400),
        bodyExamples: arr(card.bodyExamples, 20).map((e) => str(e, 500)),
        buttons: arr(card.buttons, 4)
          .map(parseButton)
          .filter((b): b is CardButtonDraft => !!b && b.type !== 'COPY_CODE'),
      }
    }),
  }

  const o = obj(i.otp)
  const exp = o.codeExpirationMinutes
  d.otp = {
    addSecurityRecommendation: o.addSecurityRecommendation !== false,
    codeExpirationMinutes: exp === null ? null : typeof exp === 'number' ? exp : 10,
    buttonText: str(o.buttonText, 100) || 'Copy code',
  }
  return d
}
