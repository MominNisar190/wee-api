import { describe, expect, it } from 'vitest'
import { campaignJobId, sendJobId } from './broadcast-queue'

// BullMQ throws "Custom Id cannot contain :" for ids with ':'.
describe('BullMQ job ids', () => {
  it('contain no ":" and are deterministic', () => {
    const id = '7f1c2e9a-0000-4000-8000-123456789abc'
    for (const jobId of [campaignJobId(id), sendJobId(id)]) {
      expect(jobId).not.toContain(':')
    }
    expect(campaignJobId(id)).toBe(campaignJobId(id))
    expect(sendJobId(id)).toBe(`send-${id}`)
    expect(campaignJobId(id)).not.toBe(sendJobId(id))
  })
})
