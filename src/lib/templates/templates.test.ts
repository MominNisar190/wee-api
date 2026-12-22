import { describe, expect, it } from 'vitest'
import { emptyDraft, toDbStatus, statusLabel } from './constants'
import { LIBRARY_INDUSTRIES, LIBRARY_TEMPLATES, findLibraryTemplate, libraryTemplateToDraft, searchLibrary } from './library'
import { buildMetaPayload, draftFromComponents, legacyColumns } from './payload'
import { parseDraft } from './parse'
import type { TemplateDraft } from './types'
import { validateTemplate } from './validate'
import { extractVariables, fillVariables, nextVariable, variableProblems } from './variables'

function draft(over: Partial<TemplateDraft> = {}): TemplateDraft {
  return {
    ...emptyDraft(),
    name: 'order_update',
    category: 'UTILITY',
    body: { text: 'Hi {{1}}, your order {{2}} is ready for pickup today.', examples: ['Asha', '#1001'] },
    ...over,
  }
}
const fields = (d: TemplateDraft) => validateTemplate(d).map((i) => i.field)
const messages = (d: TemplateDraft) => validateTemplate(d).map((i) => i.message).join(' | ')

describe('variables', () => {
  it('extracts and fills positional variables', () => {
    expect(extractVariables('a {{1}} b {{2}} c {{1}}')).toEqual([1, 2, 1])
    expect(nextVariable('Hi {{1}} and {{2}}')).toBe(3)
    expect(nextVariable('no vars')).toBe(1)
    expect(fillVariables('Hi {{1}}, code {{2}}', ['Asha'])).toBe('Hi Asha, code {{2}}')
  })

  it('flags gaps, bad names, unbalanced braces and edge placement', () => {
    expect(variableProblems('Hi {{1}} and {{3}} ok')).toEqual([expect.stringMatching(/sequence/)])
    expect(variableProblems('Hi {{name}} ok').join()).toMatch(/not a valid variable/)
    expect(variableProblems('Hi {{1} ok').join()).toMatch(/both \{\{ and \}\}/)
    expect(variableProblems('{{1}} is here').join()).toMatch(/cannot start/)
    expect(variableProblems('here is {{1}}').join()).toMatch(/cannot end/)
    expect(variableProblems('here is {{1}}', { allowEdges: true })).toEqual([])
  })
})

describe('validateTemplate', () => {
  it('accepts a valid standard template', () => {
    expect(validateTemplate(draft())).toEqual([])
  })

  it('enforces Meta naming rules', () => {
    expect(fields(draft({ name: '' }))).toContain('name')
    expect(messages(draft({ name: 'Order Update' }))).toMatch(/lowercase/)
    expect(messages(draft({ name: 'order-update' }))).toMatch(/lowercase/)
    expect(fields(draft({ name: 'a'.repeat(513) }))).toContain('name')
    expect(fields(draft({ name: 'order_update_2' }))).not.toContain('name')
  })

  it('rejects unsupported languages', () => {
    expect(fields(draft({ language: 'xx' }))).toContain('language')
    expect(fields(draft({ language: 'hi' }))).not.toContain('language')
  })

  it('requires body text, examples for every variable and a sane length', () => {
    expect(fields(draft({ body: { text: '', examples: [] } }))).toContain('body.text')
    expect(fields(draft({ body: { text: 'Hi {{1}}, your order {{2}} is ready.', examples: ['Asha', ''] } }))).toContain('body.examples.1')
    expect(fields(draft({ body: { text: 'x'.repeat(1025), examples: [] } }))).toContain('body.text')
    expect(messages(draft({ body: { text: 'Hi {{1}} {{2}} {{3}} ok', examples: ['a', 'b', 'c'] } }))).toMatch(/Too many variables/)
  })

  it('validates text headers: length, single variable, example', () => {
    const h = (text: string, textExample = '') => draft({ header: { format: 'TEXT', text, textExample, mediaHandle: '' } })
    expect(validateTemplate(h('Order update'))).toEqual([])
    expect(fields(h('x'.repeat(61)))).toContain('header.text')
    expect(messages(h('Hi {{1}} {{2}}', 'a'))).toMatch(/only one variable/)
    expect(fields(h('Hello {{1}}'))).toContain('header.textExample')
    expect(validateTemplate(h('Hello {{1}}', 'Asha'))).toEqual([])
    expect(fields(h(''))).toContain('header.text')
  })

  it('requires a sample for media headers', () => {
    const img = draft({ header: { format: 'IMAGE', text: '', textExample: '', mediaHandle: '' } })
    expect(fields(img)).toContain('header.media')
    expect(validateTemplate({ ...img, header: { ...img.header, mediaHandle: '4::aGFuZGxl' } })).toEqual([])
  })

  it('validates the footer', () => {
    expect(fields(draft({ footer: { text: 'x'.repeat(61) } }))).toContain('footer.text')
    expect(messages(draft({ footer: { text: 'Hi {{1}}' } }))).toMatch(/cannot contain variables/)
  })

  it('validates buttons: counts, labels, URLs, phone numbers, grouping', () => {
    const b = (buttons: TemplateDraft['buttons'], category: TemplateDraft['category'] = 'MARKETING') =>
      draft({ category, buttons })
    expect(validateTemplate(b([{ type: 'QUICK_REPLY', text: 'Yes' }, { type: 'QUICK_REPLY', text: 'No' }]))).toEqual([])
    expect(messages(b([{ type: 'QUICK_REPLY', text: '' }]))).toMatch(/Button text is required/)
    expect(messages(b([{ type: 'QUICK_REPLY', text: 'x'.repeat(26) }]))).toMatch(/at most 25/)
    expect(messages(b([{ type: 'QUICK_REPLY', text: 'Yes' }, { type: 'QUICK_REPLY', text: 'yes' }]))).toMatch(/unique/)
    expect(messages(b(Array.from({ length: 11 }, (_, i) => ({ type: 'QUICK_REPLY' as const, text: `Opt ${i}` }))))).toMatch(/At most 10/)
    const url = (u: string, example = '') => ({ type: 'URL' as const, text: 'Open', url: u, example })
    expect(messages(b([url('example.com')]))).toMatch(/https/)
    expect(messages(b([url('https://example.com/{{1}}/x', 'a')]))).toMatch(/end of the URL/)
    expect(messages(b([url('https://example.com/{{1}}')]))).toMatch(/example value for the URL/)
    expect(validateTemplate(b([url('https://example.com/o/{{1}}', '42')]))).toEqual([])
    expect(messages(b([url('https://a.com/1'), { ...url('https://a.com/2'), text: 'B' }, { ...url('https://a.com/3'), text: 'C' }]))).toMatch(/2 website/)
    expect(messages(b([{ type: 'PHONE_NUMBER', text: 'Call', phone_number: '12' }]))).toMatch(/country code/)
    expect(validateTemplate(b([{ type: 'PHONE_NUMBER', text: 'Call', phone_number: '+91 98765 43210' }]))).toEqual([])
    expect(messages(b([
      { type: 'QUICK_REPLY', text: 'A' },
      { type: 'PHONE_NUMBER', text: 'Call', phone_number: '+919876543210' },
      { type: 'QUICK_REPLY', text: 'B' },
    ]))).toMatch(/together/)
  })

  it('allows copy-code buttons only on marketing templates', () => {
    const code = [{ type: 'COPY_CODE' as const, example: 'SAVE10' }]
    expect(validateTemplate(draft({ category: 'MARKETING', buttons: code }))).toEqual([])
    expect(messages(draft({ category: 'UTILITY', buttons: code }))).toMatch(/only available for Marketing/)
    expect(messages(draft({ category: 'MARKETING', buttons: [{ type: 'COPY_CODE', example: 'TOO LONG CODE 123' }] }))).toMatch(/at most 15|spaces/)
  })

  it('ties authentication to the OTP type and validates expiry', () => {
    expect(messages(draft({ category: 'AUTHENTICATION' }))).toMatch(/OTP template type/)
    expect(messages(draft({ templateType: 'otp', category: 'UTILITY' }))).toMatch(/Authentication category/)
    const otp = draft({ templateType: 'otp', category: 'AUTHENTICATION' })
    expect(validateTemplate(otp)).toEqual([])
    expect(fields({ ...otp, otp: { ...otp.otp, codeExpirationMinutes: 91 } })).toContain('otp.codeExpirationMinutes')
    expect(validateTemplate({ ...otp, otp: { ...otp.otp, codeExpirationMinutes: null } })).toEqual([])
  })

  it('validates carousel structure', () => {
    const card = (buttons: TemplateDraft['carousel']['cards'][number]['buttons'] = [{ type: 'QUICK_REPLY', text: 'Buy' }]) => ({
      mediaHandle: 'h', body: 'Fresh stock this week', bodyExamples: [], buttons,
    })
    const c = draft({
      category: 'MARKETING',
      body: { text: 'Hi {{1}}, see our new arrivals below.', examples: ['Asha'] },
      carousel: { enabled: true, format: 'IMAGE', cards: [card(), card()] },
    })
    expect(validateTemplate(c)).toEqual([])
    expect(messages({ ...c, carousel: { ...c.carousel, cards: [card()] } })).toMatch(/2–10 cards/)
    expect(messages({ ...c, category: 'UTILITY' })).toMatch(/Marketing category/)
    expect(messages({ ...c, footer: { text: 'f' } })).toMatch(/cannot have a footer/)
    expect(messages({ ...c, carousel: { ...c.carousel, cards: [card(), card([{ type: 'URL', text: 'Go', url: 'https://a.com' }])] } }))
      .toMatch(/same number and type of buttons/)
    expect(messages({ ...c, carousel: { ...c.carousel, cards: [card(), { ...card(), mediaHandle: '' }] } })).toMatch(/Card 2: upload/)
  })
})

describe('buildMetaPayload', () => {
  it('builds header, body with examples, footer and buttons', () => {
    const p = buildMetaPayload(draft({
      category: 'MARKETING',
      header: { format: 'TEXT', text: 'Hello {{1}}', textExample: 'Asha', mediaHandle: '' },
      footer: { text: 'Reply STOP to opt out' },
      buttons: [
        { type: 'URL', text: 'Track', url: 'https://example.com/t/{{1}}', example: 'AWB1' },
        { type: 'PHONE_NUMBER', text: 'Call us', phone_number: '+91 98765-43210' },
        { type: 'COPY_CODE', example: 'SAVE10' },
      ],
    }))
    expect(p).toEqual({
      name: 'order_update',
      language: 'en',
      category: 'MARKETING',
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Hello {{1}}', example: { header_text: ['Asha'] } },
        { type: 'BODY', text: 'Hi {{1}}, your order {{2}} is ready for pickup today.', example: { body_text: [['Asha', '#1001']] } },
        { type: 'FOOTER', text: 'Reply STOP to opt out' },
        {
          type: 'BUTTONS',
          buttons: [
            { type: 'URL', text: 'Track', url: 'https://example.com/t/{{1}}', example: ['https://example.com/t/AWB1'] },
            { type: 'PHONE_NUMBER', text: 'Call us', phone_number: '+919876543210' },
            { type: 'COPY_CODE', example: 'SAVE10' },
          ],
        },
      ],
    })
  })

  it('omits examples when there are no variables and uses header_handle for media', () => {
    const p = buildMetaPayload(draft({
      body: { text: 'Your order is ready.', examples: [] },
      header: { format: 'IMAGE', text: '', textExample: '', mediaHandle: '4::abc' },
    }))
    expect(p.components).toEqual([
      { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['4::abc'] } },
      { type: 'BODY', text: 'Your order is ready.' },
    ])
  })

  it('builds the authentication (OTP) structure', () => {
    const d = draft({ templateType: 'otp', category: 'AUTHENTICATION' })
    expect(buildMetaPayload(d).components).toEqual([
      { type: 'BODY', add_security_recommendation: true },
      { type: 'FOOTER', code_expiration_minutes: 10 },
      { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copy code' }] },
    ])
  })

  it('builds carousel cards', () => {
    const d = draft({
      category: 'MARKETING',
      body: { text: 'Hi {{1}}, see our new arrivals below.', examples: ['Asha'] },
      carousel: {
        enabled: true, format: 'IMAGE',
        cards: [1, 2].map((n) => ({ mediaHandle: `h${n}`, body: `Card ${n} text`, bodyExamples: [], buttons: [{ type: 'QUICK_REPLY' as const, text: 'Buy' }] })),
      },
    })
    const comps = buildMetaPayload(d).components
    expect(comps[1].type).toBe('CAROUSEL')
    expect(comps[1].cards).toHaveLength(2)
    expect(comps[1].cards![1].components[0]).toEqual({ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['h2'] } })
  })

  it('round-trips through draftFromComponents', () => {
    const original = draft({
      category: 'MARKETING',
      header: { format: 'TEXT', text: 'Hello {{1}}', textExample: 'Asha', mediaHandle: '' },
      footer: { text: 'Thanks' },
      buttons: [{ type: 'URL', text: 'Track', url: 'https://example.com/t/{{1}}', example: 'AWB1' }, { type: 'COPY_CODE', example: 'X1' }],
    })
    const p = buildMetaPayload(original)
    const back = draftFromComponents(p.components, { name: p.name, language: p.language, category: 'Marketing' })
    expect(buildMetaPayload(back)).toEqual(p)
  })

  it('derives the legacy flat columns used by broadcasts and the inbox', () => {
    const comps = buildMetaPayload(draft({ header: { format: 'TEXT', text: 'Hi', textExample: '', mediaHandle: '' }, footer: { text: 'F' } })).components
    expect(legacyColumns(comps)).toMatchObject({ header_type: 'text', header_content: 'Hi', footer_text: 'F', body_text: expect.stringContaining('{{1}}') })
  })
})

describe('library', () => {
  it('has unique keys that are valid Meta names, and covers every industry', () => {
    const keys = LIBRARY_TEMPLATES.map((t) => t.key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const k of keys) expect(k).toMatch(/^[a-z0-9_]+$/)
    for (const ind of LIBRARY_INDUSTRIES) {
      expect(LIBRARY_TEMPLATES.some((t) => t.industry === ind.id), ind.label).toBe(true)
    }
  })

  it('every library template validates once converted (media headers need a sample)', () => {
    for (const t of LIBRARY_TEMPLATES) {
      const issues = validateTemplate(libraryTemplateToDraft(t)).filter((i) => i.field !== 'header.media')
      expect(issues, t.key).toEqual([])
    }
  })

  it('pre-fills the builder draft from the selected template', () => {
    const t = findLibraryTemplate('payment_reminder')!
    const d = libraryTemplateToDraft(t)
    expect(d).toMatchObject({ name: 'payment_reminder', category: 'UTILITY', language: 'en', libraryKey: 'payment_reminder' })
    expect(d.body.examples).toHaveLength(4)
    expect(d.buttons[0]).toMatchObject({ type: 'URL', text: 'Pay now' })
    // Editing the draft must not mutate the library entry.
    ;(d.buttons[0] as { text: string }).text = 'changed'
    expect(t.buttons[0]).toMatchObject({ text: 'Pay now' })
  })

  it('pre-fills OTP templates as authentication', () => {
    const d = libraryTemplateToDraft(findLibraryTemplate('otp_verification')!)
    expect(d).toMatchObject({ templateType: 'otp', category: 'AUTHENTICATION' })
  })

  it('searches by text and industry', () => {
    expect(searchLibrary('', 'all')).toHaveLength(LIBRARY_TEMPLATES.length)
    expect(searchLibrary('invoice', 'all').map((t) => t.key)).toContain('payment_reminder')
    expect(searchLibrary('', 'logistics').every((t) => t.industry === 'logistics')).toBe(true)
    expect(searchLibrary('zzzz-nothing', 'all')).toEqual([])
  })
})

describe('status mapping', () => {
  it('maps every Meta status safely and never to Approved by default', () => {
    expect(toDbStatus('APPROVED')).toBe('Approved')
    expect(toDbStatus('PENDING')).toBe('Pending')
    expect(toDbStatus('IN_APPEAL')).toBe('Pending')
    expect(toDbStatus('REJECTED')).toBe('Rejected')
    expect(toDbStatus('PAUSED')).toBe('Paused')
    expect(toDbStatus('DISABLED')).toBe('Disabled')
    expect(toDbStatus('PENDING_DELETION')).toBe('Disabled')
    expect(toDbStatus('SOMETHING_NEW')).toBe('Pending')
    expect(toDbStatus(undefined)).toBe('Pending')
    expect(statusLabel('Pending')).toBe('In review')
  })
})

describe('parseDraft (untrusted input)', () => {
  it('drops unknown fields and bad types, caps sizes', () => {
    const d = parseDraft({
      name: 'x'.repeat(5000), category: 'utility', language: 'en', status: 'Approved',
      body: { text: 123, examples: ['a', { evil: 1 }] },
      buttons: [{ type: 'QUICK_REPLY', text: 'Ok' }, { type: 'EVIL' }],
      header: { format: 'gif' },
    })
    expect(d.name.length).toBe(600)
    expect(d.category).toBe('UTILITY')
    expect(d.body.text).toBe('')
    expect(d.body.examples).toEqual(['a', ''])
    expect(d.buttons).toEqual([{ type: 'QUICK_REPLY', text: 'Ok' }])
    expect(d.header.format).toBe('NONE')
    expect('status' in d).toBe(false)
  })

  it('an invalid category fails validation', () => {
    expect(fields(parseDraft({ name: 'a', category: 'PROMO', language: 'en', body: { text: 'Hello there friend' } }))).toContain('category')
  })
})
