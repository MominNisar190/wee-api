import { describe, expect, it } from 'vitest'
import { failureCode, skipReason } from './delivery-guard'

const NOW = new Date('2026-12-22T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 24 * 60 * 60 * 1000).toISOString()

describe('failureCode', () => {
  it('reads the code from webhook and send-time error formats', () => {
    expect(failureCode('131026: Message undeliverable')).toBe(131026)
    expect(failureCode('(#131049) This message was not delivered')).toBe(131049)
    expect(failureCode('network timeout')).toBeNull()
    expect(failureCode(null)).toBeNull()
  })
})

describe('skipReason', () => {
  it('skips a number that had 131026 within 30 days', () => {
    const r = skipReason([{ error_message: '131026: Message undeliverable', created_at: daysAgo(10) }], NOW)
    expect(r).toMatch(/^Skipped: number not on WhatsApp \(131026 on /)
  })

  it('sends again once 131026 is older than 30 days', () => {
    expect(skipReason([{ error_message: '131026: Message undeliverable', created_at: daysAgo(31) }], NOW)).toBeNull()
  })

  it('skips 131049 for 3 days only', () => {
    expect(skipReason([{ error_message: '131049: not delivered', created_at: daysAgo(1) }], NOW)).toMatch(/131049/)
    expect(skipReason([{ error_message: '131049: not delivered', created_at: daysAgo(4) }], NOW)).toBeNull()
  })

  it('ignores other failures', () => {
    expect(skipReason([{ error_message: 'network timeout', created_at: daysAgo(0) }], NOW)).toBeNull()
    expect(skipReason([{ error_message: '132001: Template does not exist', created_at: daysAgo(0) }], NOW)).toBeNull()
    expect(skipReason([], NOW)).toBeNull()
  })
})
