import { describe, expect, it } from 'vitest'
import {
  estimateSeconds,
  formatDuration,
  isSendRate,
  measuredRate,
  normalizeSendRate,
  sendOffsetMs,
} from './send-rate'

describe('send rate', () => {
  it('only accepts the offered speeds from the UI', () => {
    expect(isSendRate(40)).toBe(true)
    expect(isSendRate(60)).toBe(true)
    expect(isSendRate(80)).toBe(true)
    expect(isSendRate(100)).toBe(false)
    expect(isSendRate('80')).toBe(false)
  })

  it('falls back to 40/sec for a missing or invalid stored rate', () => {
    expect(normalizeSendRate(80)).toBe(80)
    expect(normalizeSendRate(undefined)).toBe(40)
    expect(normalizeSendRate(0)).toBe(40)
    expect(normalizeSendRate(12.5)).toBe(40)
  })

  it('spaces jobs so exactly `rate` start in each second', () => {
    for (const rate of [40, 60, 80]) {
      const offsets = Array.from({ length: rate * 3 }, (_, i) => sendOffsetMs(i, rate))
      for (let second = 0; second < 3; second++) {
        const inSecond = offsets.filter((o) => o >= second * 1000 && o < (second + 1) * 1000)
        expect(inSecond).toHaveLength(rate)
      }
    }
    expect(sendOffsetMs(1, 80)).toBe(12) // one message every 12.5 ms
  })

  it('estimates duration', () => {
    expect(estimateSeconds(1000, 80)).toBe(13)
    expect(estimateSeconds(0, 80)).toBe(0)
    expect(formatDuration(45)).toBe('45 sec')
    expect(formatDuration(200)).toBe('3 min 20 sec')
    expect(formatDuration(3900)).toBe('1 hr 5 min')
  })

  it('measures the actual speed from sent times', () => {
    const base = Date.parse('2026-12-22T10:00:00Z')
    const times = Array.from({ length: 81 }, (_, i) => new Date(base + i * 12.5).toISOString())
    expect(measuredRate(times)).toBeCloseTo(80, 0)
    expect(measuredRate([times[0]])).toBeNull()
  })
})
