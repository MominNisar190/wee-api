import { describe, expect, it } from 'vitest'
import { failureCode, skipReason } from './delivery-guard'

const longAgo = '2025-01-15T10:00:00Z'
const recent = '2026-12-21T10:00:00Z'

describe('failureCode', () => {
  it('reads the code from webhook and send-time error formats', () => {
    expect(failureCode('131026: Message undeliverable')).toBe(131026)
    expect(failureCode('(#131049) This message was not delivered')).toBe(131049)
    expect(failureCode('network timeout')).toBeNull()
    expect(failureCode(null)).toBeNull()
  })
})

describe('skipReason', () => {
  it('skips a number that ever had 131026, however long ago', () => {
    expect(skipReason([{ error_message: '131026: Message undeliverable', created_at: recent }])).toBe(
      'Skipped: number not on WhatsApp (131026 on 2026-12-21)',
    )
    expect(skipReason([{ error_message: '131026: Message undeliverable', created_at: longAgo }])).toMatch(/131026/)
  })

  it('skips a number that ever had 131049, however long ago', () => {
    expect(skipReason([{ error_message: '131049: not delivered', created_at: recent }])).toMatch(/131049/)
    expect(skipReason([{ error_message: '131049: not delivered', created_at: longAgo }])).toMatch(/131049/)
  })

  it('ignores failures that are not about the contact', () => {
    expect(skipReason([{ error_message: 'network timeout', created_at: recent }])).toBeNull()
    expect(skipReason([{ error_message: '132001: Template does not exist', created_at: recent }])).toBeNull()
    expect(skipReason([])).toBeNull()
  })
})
