import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensureCloudApiReady, generatePin, isValidPin } from './onboarding'

type Call = { method: string; url: string; body?: Record<string, unknown> }

function jsonRes(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

let calls: Call[]
let phoneStatus: string
let registerReply: { status: number; body: unknown }
let subscribeReply: { status: number; body: unknown }

beforeEach(() => {
  calls = []
  phoneStatus = 'PENDING'
  registerReply = { status: 200, body: { success: true } }
  subscribeReply = { status: 200, body: { success: true } }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (url.endsWith('/register')) {
      if (registerReply.status === 200) phoneStatus = 'CONNECTED'
      return jsonRes(registerReply.status, registerReply.body)
    }
    if (url.endsWith('/subscribed_apps')) return jsonRes(subscribeReply.status, subscribeReply.body)
    return jsonRes(200, { id: 'PH1', display_phone_number: '+91 97670 36461', status: phoneStatus })
  }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const base = { phoneNumberId: 'PH1', wabaId: 'WABA1', accessToken: 'secret-token' }

describe('ensureCloudApiReady', () => {
  it('does not register a number that is already CONNECTED, but still subscribes webhooks', async () => {
    phoneStatus = 'CONNECTED'
    const r = await ensureCloudApiReady(base)
    expect(r.phone.outcome).toBe('already_connected')
    expect(calls.some((c) => c.url.endsWith('/register'))).toBe(false)
    expect(r.webhooks.outcome).toBe('subscribed')
    expect(calls.find((c) => c.url.endsWith('/subscribed_apps'))).toMatchObject({
      method: 'POST', url: 'https://graph.facebook.com/v21.0/WABA1/subscribed_apps',
    })
  })

  it('registers a PENDING number with the user PIN and reports the new status', async () => {
    const r = await ensureCloudApiReady({ ...base, pin: '654321' })
    expect(r.phone).toMatchObject({ outcome: 'registered', statusBefore: 'PENDING', statusAfter: 'CONNECTED' })
    expect(r.phone.generatedPin).toBeUndefined()
    expect(calls.find((c) => c.url.endsWith('/register'))).toEqual({
      method: 'POST',
      url: 'https://graph.facebook.com/v21.0/PH1/register',
      body: { messaging_product: 'whatsapp', pin: '654321' },
    })
  })

  it('generates and returns a 6-digit PIN when none is given', async () => {
    const r = await ensureCloudApiReady(base)
    expect(r.phone.outcome).toBe('registered')
    expect(r.phone.generatedPin).toMatch(/^\d{6}$/)
    expect(calls.find((c) => c.url.endsWith('/register'))!.body!.pin).toBe(r.phone.generatedPin)
  })

  it('asks for the existing PIN on a PIN mismatch', async () => {
    registerReply = { status: 400, body: { error: { message: 'Two step verification PIN Mismatch', code: 133005 } } }
    const r = await ensureCloudApiReady(base)
    expect(r.phone.outcome).toBe('needs_pin')
    expect(r.phone.message).toMatch(/already has a two-step verification PIN/)
    expect(r.phone.generatedPin).toBeUndefined()
  })

  it('reports when Meta needs the number verified first', async () => {
    registerReply = { status: 400, body: { error: { message: 'Phone number needs verification', code: 133006 } } }
    expect((await ensureCloudApiReady(base)).phone.outcome).toBe('needs_verification')
  })

  it('does not try to register a banned/flagged number', async () => {
    phoneStatus = 'FLAGGED'
    const r = await ensureCloudApiReady(base)
    expect(r.phone.outcome).toBe('blocked')
    expect(calls.some((c) => c.url.endsWith('/register'))).toBe(false)
  })

  it('skips webhook subscription without a WABA id and reports subscription failures', async () => {
    phoneStatus = 'CONNECTED'
    expect((await ensureCloudApiReady({ ...base, wabaId: null })).webhooks.outcome).toBe('skipped')
    subscribeReply = { status: 403, body: { error: { message: 'Permissions error', code: 200 } } }
    expect((await ensureCloudApiReady(base)).webhooks.outcome).toBe('failed')
  })

  it('never puts the access token in a URL or a message', async () => {
    registerReply = { status: 400, body: { error: { message: 'boom', code: 1 } } }
    const r = await ensureCloudApiReady(base)
    expect(JSON.stringify(r)).not.toContain('secret-token')
    expect(calls.every((c) => !c.url.includes('secret-token'))).toBe(true)
  })
})

describe('PIN helpers', () => {
  it('validates and generates 6-digit PINs', () => {
    expect(isValidPin('123456')).toBe(true)
    expect(isValidPin('12345')).toBe(false)
    expect(isValidPin('12345a')).toBe(false)
    expect(isValidPin(123456)).toBe(false)
    for (let i = 0; i < 50; i++) expect(generatePin()).toMatch(/^\d{6}$/)
  })
})
