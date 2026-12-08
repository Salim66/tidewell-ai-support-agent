import { describe, expect, it } from 'vitest'
import { checkPollRateLimit } from './poll-rate-limit'

describe('checkPollRateLimit', () => {
  it('allows the first several requests for a fresh key', () => {
    const key = `test-${crypto.randomUUID()}`
    for (let i = 0; i < 8; i++) {
      expect(checkPollRateLimit(key)).toEqual({ allowed: true })
    }
  })

  it('refuses once a key exceeds its window budget', () => {
    const key = `test-${crypto.randomUUID()}`
    for (let i = 0; i < 8; i++) checkPollRateLimit(key)
    expect(checkPollRateLimit(key)).toEqual({ allowed: false })
  })

  it('tracks different keys independently', () => {
    const a = `test-a-${crypto.randomUUID()}`
    const b = `test-b-${crypto.randomUUID()}`
    for (let i = 0; i < 8; i++) checkPollRateLimit(a)
    expect(checkPollRateLimit(a)).toEqual({ allowed: false })
    expect(checkPollRateLimit(b)).toEqual({ allowed: true })
  })
})
