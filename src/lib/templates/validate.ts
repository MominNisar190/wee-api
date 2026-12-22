/**
 * Validate a template draft against Meta's template rules before it is
 * saved or submitted. Returns every problem found (empty array = valid).
 *
 * Rules implemented (WhatsApp Business Management API, message templates):
 *   - name: lowercase letters, digits, underscores; ≤ 512 chars
 *   - language: a Meta-supported code
 *   - header: TEXT ≤ 60 chars with at most one variable; media needs a sample
 *   - body: required, ≤ 1024 chars, variables {{1}}..{{n}} in sequence,
 *     not at the start/end, each with an example, not mostly variables
 *   - footer: ≤ 60 chars, no variables
 *   - buttons: ≤ 10 total, ≤ 2 URL, ≤ 1 phone, ≤ 1 copy-code; quick replies
 *     grouped together; label ≤ 25 chars; URL may end with one {{1}}
 *   - authentication: OTP type only, fixed body, one copy-code OTP button,
 *     no header/media, expiry 1–90 minutes
 *   - carousel: marketing only, 2–10 cards, same media type on every card,
 *     each card ≤ 160 chars body, 1–2 buttons, identical button layout
 *     across cards, no top-level header/footer/buttons
 */
import { LANGUAGE_CODES, LIMITS } from './constants'
import type { ButtonDraft, CardButtonDraft, TemplateDraft, ValidationIssue } from './types'
import { extractVariables, plainWordCount, variableCount, variableProblems } from './variables'

const NAME_RE = /^[a-z0-9_]+$/
const PHONE_RE = /^\+?[1-9]\d{6,18}$/

export function validateTemplate(d: TemplateDraft): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const add = (field: string, message: string) => issues.push({ field, message })

  // ── Basics ─────────────────────────────────────────────────────────────
  const name = d.name ?? ''
  if (!name.trim()) add('name', 'Template name is required.')
  else if (!NAME_RE.test(name)) add('name', 'Use only lowercase letters, numbers and underscores (no spaces).')
  else if (name.length > LIMITS.NAME_MAX) add('name', `Name must be at most ${LIMITS.NAME_MAX} characters.`)

  if (!['MARKETING', 'UTILITY', 'AUTHENTICATION'].includes(d.category)) add('category', 'Choose a category.')
  if (!LANGUAGE_CODES.has(d.language)) add('language', 'Choose a language supported by Meta.')

  // ── Authentication / OTP ───────────────────────────────────────────────
  if (d.templateType === 'otp' || d.category === 'AUTHENTICATION') {
    if (d.templateType !== 'otp') add('templateType', 'Authentication templates must use the OTP template type.')
    if (d.category !== 'AUTHENTICATION') add('category', 'OTP templates must use the Authentication category.')
    if (d.carousel.enabled) add('carousel', 'Carousel is not available for authentication templates.')
    const exp = d.otp.codeExpirationMinutes
    if (exp !== null && (!Number.isInteger(exp) || exp < LIMITS.OTP_EXPIRY_MIN || exp > LIMITS.OTP_EXPIRY_MAX)) {
      add('otp.codeExpirationMinutes', `Code expiry must be between ${LIMITS.OTP_EXPIRY_MIN} and ${LIMITS.OTP_EXPIRY_MAX} minutes.`)
    }
    const bt = d.otp.buttonText.trim()
    if (!bt) add('otp.buttonText', 'Copy-code button text is required.')
    else if (bt.length > LIMITS.BUTTON_TEXT_MAX) add('otp.buttonText', `Button text must be at most ${LIMITS.BUTTON_TEXT_MAX} characters.`)
    // Meta generates header-less body/footer for authentication; nothing else is allowed.
    return issues
  }

  // ── Carousel ───────────────────────────────────────────────────────────
  if (d.carousel.enabled) {
    validateBody(d, add)
    if (d.category !== 'MARKETING') add('category', 'Carousel templates must use the Marketing category.')
    if (d.header.format !== 'NONE') add('header.format', 'Carousel templates cannot have a message header — each card has its own media.')
    if (d.footer.text.trim()) add('footer.text', 'Carousel templates cannot have a footer.')
    if (d.buttons.length) add('buttons', 'Carousel templates cannot have message-level buttons — add buttons to the cards.')
    validateCarousel(d, add)
    return issues
  }

  // ── Header ─────────────────────────────────────────────────────────────
  const h = d.header
  if (h.format === 'TEXT') {
    const text = h.text ?? ''
    if (!text.trim()) add('header.text', 'Header text is required (or choose None).')
    if (text.length > LIMITS.HEADER_TEXT_MAX) add('header.text', `Header must be at most ${LIMITS.HEADER_TEXT_MAX} characters.`)
    const vars = extractVariables(text)
    if (vars.length > 1 || variableCount(text) > 1) add('header.text', 'The header can contain only one variable, {{1}}.')
    for (const p of variableProblems(text, { allowEdges: true })) add('header.text', p)
    if (vars.length && !h.textExample.trim()) add('header.textExample', 'Add an example value for the header variable.')
  } else if (h.format === 'IMAGE' || h.format === 'VIDEO' || h.format === 'DOCUMENT') {
    if (!h.mediaHandle) add('header.media', `Upload a sample ${h.format.toLowerCase()} — Meta requires one to review media templates.`)
  }

  // ── Body ───────────────────────────────────────────────────────────────
  validateBody(d, add)

  // ── Footer ─────────────────────────────────────────────────────────────
  const footer = d.footer.text ?? ''
  if (footer.length > LIMITS.FOOTER_MAX) add('footer.text', `Footer must be at most ${LIMITS.FOOTER_MAX} characters.`)
  if (/\{\{/.test(footer)) add('footer.text', 'The footer cannot contain variables.')

  // ── Buttons ────────────────────────────────────────────────────────────
  validateButtons(d.buttons, 'buttons', add, { allowCopyCode: d.category === 'MARKETING', max: LIMITS.BUTTONS_MAX })

  return issues
}

function validateBody(d: TemplateDraft, add: (f: string, m: string) => void) {
  const text = d.body.text ?? ''
  if (!text.trim()) {
    add('body.text', 'Body text is required.')
    return
  }
  if (text.length > LIMITS.BODY_MAX) add('body.text', `Body must be at most ${LIMITS.BODY_MAX} characters.`)
  for (const p of variableProblems(text)) add('body.text', p)
  const count = variableCount(text)
  if (count > 0 && plainWordCount(text) < count * 2) {
    add('body.text', 'Too many variables for the amount of text — Meta rejects templates that are mostly variables.')
  }
  for (let i = 0; i < count; i++) {
    const ex = d.body.examples[i] ?? ''
    if (!ex.trim()) add(`body.examples.${i}`, `Add an example value for {{${i + 1}}}.`)
    else if (ex.length > LIMITS.VARIABLE_EXAMPLE_MAX) add(`body.examples.${i}`, `Example for {{${i + 1}}} is too long.`)
  }
}

function validateButtons(
  buttons: (ButtonDraft | CardButtonDraft)[],
  base: string,
  add: (f: string, m: string) => void,
  opts: { allowCopyCode: boolean; max: number },
) {
  if (buttons.length > opts.max) add(base, `At most ${opts.max} buttons are allowed.`)
  const count = (t: string) => buttons.filter((b) => b.type === t).length
  if (count('URL') > LIMITS.URL_BUTTONS_MAX) add(base, `At most ${LIMITS.URL_BUTTONS_MAX} website buttons are allowed.`)
  if (count('PHONE_NUMBER') > LIMITS.PHONE_BUTTONS_MAX) add(base, 'Only one phone-number button is allowed.')
  if (count('COPY_CODE') > LIMITS.COPY_CODE_BUTTONS_MAX) add(base, 'Only one copy-code button is allowed.')
  if (!opts.allowCopyCode && count('COPY_CODE') > 0) add(base, 'Copy-offer-code buttons are only available for Marketing templates.')

  // Meta requires quick replies to be grouped together (not interleaved with CTAs).
  const kinds = buttons.map((b) => (b.type === 'QUICK_REPLY' ? 'Q' : 'C')).join('')
  if (/Q+C+Q|C+Q+C/.test(kinds)) add(base, 'Keep quick-reply buttons together — they cannot be mixed between other buttons.')

  const labels = new Set<string>()
  buttons.forEach((b, i) => {
    const f = `${base}.${i}`
    if (b.type !== 'COPY_CODE') {
      const text = (b.text ?? '').trim()
      if (!text) add(`${f}.text`, 'Button text is required.')
      else if (text.length > LIMITS.BUTTON_TEXT_MAX) add(`${f}.text`, `Button text must be at most ${LIMITS.BUTTON_TEXT_MAX} characters.`)
      if (/\{\{/.test(text)) add(`${f}.text`, 'Button text cannot contain variables.')
      const key = text.toLowerCase()
      if (text && labels.has(key)) add(`${f}.text`, 'Button labels must be unique.')
      labels.add(key)
    }
    if (b.type === 'URL') {
      const url = (b.url ?? '').trim()
      if (!/^https?:\/\/[^\s]+\.[^\s]+/i.test(url)) add(`${f}.url`, 'Enter a full website URL starting with https://')
      else if (url.length > LIMITS.URL_MAX) add(`${f}.url`, 'URL is too long.')
      const vars = extractVariables(url)
      if (vars.length > 1 || (vars.length === 1 && vars[0] !== 1)) add(`${f}.url`, 'A URL can contain only one variable, {{1}}.')
      if (vars.length === 1 && !/\{\{1\}\}$/.test(url)) add(`${f}.url`, 'The URL variable {{1}} must be at the end of the URL.')
      if (vars.length === 1 && !(b.example ?? '').trim()) add(`${f}.example`, 'Add an example value for the URL variable.')
    }
    if (b.type === 'PHONE_NUMBER') {
      const phone = (b.phone_number ?? '').replace(/[\s-]/g, '')
      if (!PHONE_RE.test(phone)) add(`${f}.phone_number`, 'Enter the phone number with country code, e.g. +919876543210.')
    }
    if (b.type === 'COPY_CODE') {
      const ex = (b.example ?? '').trim()
      if (!ex) add(`${f}.example`, 'Enter the offer code.')
      else if (ex.length > LIMITS.COPY_CODE_MAX) add(`${f}.example`, `Offer code must be at most ${LIMITS.COPY_CODE_MAX} characters.`)
      else if (/\s/.test(ex)) add(`${f}.example`, 'Offer code cannot contain spaces.')
    }
  })
}

function validateCarousel(d: TemplateDraft, add: (f: string, m: string) => void) {
  const cards = d.carousel.cards
  if (cards.length < LIMITS.CAROUSEL_MIN_CARDS || cards.length > LIMITS.CAROUSEL_MAX_CARDS) {
    add('carousel.cards', `A carousel needs ${LIMITS.CAROUSEL_MIN_CARDS}–${LIMITS.CAROUSEL_MAX_CARDS} cards.`)
  }
  const layout = (c: { buttons: CardButtonDraft[] }) => c.buttons.map((b) => b.type).join(',')
  const firstLayout = cards[0] ? layout(cards[0]) : ''
  cards.forEach((c, i) => {
    const f = `carousel.cards.${i}`
    if (!c.mediaHandle) add(`${f}.media`, `Card ${i + 1}: upload a sample ${d.carousel.format.toLowerCase()}.`)
    const body = c.body ?? ''
    if (!body.trim()) add(`${f}.body`, `Card ${i + 1}: body text is required.`)
    if (body.length > LIMITS.CARD_BODY_MAX) add(`${f}.body`, `Card ${i + 1}: body must be at most ${LIMITS.CARD_BODY_MAX} characters.`)
    for (const p of variableProblems(body, { allowEdges: true })) add(`${f}.body`, `Card ${i + 1}: ${p}`)
    const n = variableCount(body)
    for (let k = 0; k < n; k++) {
      if (!(c.bodyExamples[k] ?? '').trim()) add(`${f}.bodyExamples.${k}`, `Card ${i + 1}: add an example for {{${k + 1}}}.`)
    }
    if (c.buttons.length < 1) add(`${f}.buttons`, `Card ${i + 1}: add at least one button.`)
    validateButtons(c.buttons, `${f}.buttons`, add, { allowCopyCode: false, max: LIMITS.CARD_BUTTONS_MAX })
    if (i > 0 && layout(c) !== firstLayout) {
      add(`${f}.buttons`, `Card ${i + 1}: every card must have the same number and type of buttons as card 1.`)
    }
  })
}

/** Convenience: issues for one field prefix (for inline form errors). */
export function issuesFor(issues: ValidationIssue[], prefix: string): string[] {
  return issues.filter((i) => i.field === prefix || i.field.startsWith(prefix + '.')).map((i) => i.message)
}
