import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Contact } from '@/types'
import { resolveVariables } from './resolve-variables'
import { isMapped, resolveExtraParams, templateExtraParams } from './template-params'
import { sendTemplateMessage } from '@/lib/whatsapp/meta-api'

const contact = { id: 'c1', user_id: 'u', name: 'Nisar', phone: '917620905072', email: 'n@x.in', created_at: '', updated_at: '' } as Contact

// The template that failed with #131008: image header, 3 body vars, URL button with {{1}}.
const serviceTemplate = {
  header_type: 'image',
  header_content: null,
  buttons: null,
  components: [
    { type: 'HEADER', format: 'IMAGE' },
    { type: 'BODY', text: 'Dear user {{1}}, from {{2}} about {{3}}.' },
    { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'START', url: 'https://rebrand.ly/{{1}}' }] },
  ],
}

describe('templateExtraParams', () => {
  it('finds the dynamic URL button that caused #131008', () => {
    expect(templateExtraParams(serviceTemplate)).toEqual([
      { key: 'button_0', kind: 'url', index: 0, label: 'Button “START” URL {{1}}', urlPrefix: 'https://rebrand.ly/' },
    ])
  })

  it('finds a header variable and copy-code buttons; ignores static buttons', () => {
    const p = templateExtraParams({
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Hi {{1}}' },
        { type: 'BODY', text: 'x' },
        {
          type: 'BUTTONS',
          buttons: [
            { type: 'QUICK_REPLY', text: 'Yes' },
            { type: 'URL', text: 'Site', url: 'https://example.com' },
            { type: 'COPY_CODE', example: ['SAVE10'] },
          ],
        },
      ],
    })
    expect(p.map((x) => [x.key, x.kind])).toEqual([['header_1', 'header_text'], ['button_2', 'copy_code']])
    expect(p[1].defaultValue).toBe('SAVE10')
  })

  it('falls back to the legacy flat columns', () => {
    const p = templateExtraParams({ header_type: 'text', header_content: 'Order {{1}}', buttons: [{ type: 'URL', text: 'Track', url: 'https://t.co/{{1}}' }] })
    expect(p.map((x) => x.key)).toEqual(['header_1', 'button_0'])
  })
})

describe('resolveExtraParams', () => {
  const params = templateExtraParams(serviceTemplate)

  it('resolves static and contact-field values', () => {
    expect(resolveExtraParams(params, { button_0: { type: 'static', value: 'abc123' } }, contact)).toEqual({
      buttonParams: [{ index: 0, subType: 'url', value: 'abc123' }],
      missing: [],
    })
    expect(resolveExtraParams(params, { button_0: { type: 'field', value: 'phone' } }, contact).buttonParams[0].value).toBe('917620905072')
  })

  it('reports a missing value instead of sending an incomplete message', () => {
    expect(resolveExtraParams(params, {}, contact).missing).toEqual(['Button “START” URL {{1}}'])
    expect(isMapped(params[0], undefined)).toBe(false)
  })

  it('uses the template code for copy-code when nothing is mapped', () => {
    const p = templateExtraParams({ components: [{ type: 'BUTTONS', buttons: [{ type: 'COPY_CODE', example: 'SAVE10' }] }] })
    expect(resolveExtraParams(p, {}, contact).buttonParams).toEqual([{ index: 0, subType: 'copy_code', value: 'SAVE10' }])
    expect(isMapped(p[0], undefined)).toBe(true)
  })
})

describe('resolveVariables', () => {
  it('returns only numeric body variables in order, ignoring header/button keys', () => {
    expect(resolveVariables({
      button_0: { type: 'static', value: 'URLPART' },
      '2': { type: 'field', value: 'name' },
      '1': { type: 'static', value: 'User' },
      header_1: { type: 'static', value: 'H' },
      '10': { type: 'static', value: 'ten' },
    }, contact)).toEqual(['User', 'Nisar', 'ten'])
  })
})

describe('sendTemplateMessage payload', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('sends header media, body params and the URL button parameter', async () => {
    let sent: Record<string, unknown> = {}
    vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init?: RequestInit) => {
      sent = JSON.parse(String(init!.body))
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.X' }] }), { status: 200 })
    }))
    await sendTemplateMessage({
      phoneNumberId: 'P', accessToken: 'T', to: '91', templateName: 'sevice_troubleshooting', language: 'en_US',
      params: ['User', '917620905072', 'Nisar'],
      headerMedia: { type: 'image', url: 'https://x/img.png' },
      buttonParams: [{ index: 0, subType: 'url', value: 'abc123' }, { index: 1, subType: 'copy_code', value: 'SAVE10' }],
    })
    expect((sent.template as { components: unknown[] }).components).toEqual([
      { type: 'header', parameters: [{ type: 'image', image: { link: 'https://x/img.png' } }] },
      { type: 'body', parameters: [{ type: 'text', text: 'User' }, { type: 'text', text: '917620905072' }, { type: 'text', text: 'Nisar' }] },
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: 'abc123' }] },
      { type: 'button', sub_type: 'copy_code', index: '1', parameters: [{ type: 'coupon_code', coupon_code: 'SAVE10' }] },
    ])
  })

  it('sends a text header parameter when there is no media', async () => {
    let sent: Record<string, unknown> = {}
    vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init?: RequestInit) => {
      sent = JSON.parse(String(init!.body))
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.Y' }] }), { status: 200 })
    }))
    await sendTemplateMessage({ phoneNumberId: 'P', accessToken: 'T', to: '91', templateName: 't', headerText: 'Asha' })
    expect((sent.template as { components: unknown[] }).components).toEqual([
      { type: 'header', parameters: [{ type: 'text', text: 'Asha' }] },
    ])
  })
})
