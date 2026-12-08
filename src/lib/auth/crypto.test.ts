import { describe, expect, it } from 'vitest'
import {
  generateSessionToken,
  isLoginAllowed,
  passwordsMatch,
  sha256,
} from './crypto'

describe('staff auth crypto', () => {
  it('generates unique, URL-safe 256-bit tokens', () => {
    const a = generateSessionToken()
    const b = generateSessionToken()
    expect(a).not.toBe(b)
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('hashes deterministically and never returns the input', () => {
    expect(sha256('abc')).toBe(sha256('abc'))
    expect(sha256('abc')).not.toContain('abc')
    expect(sha256('abc')).toHaveLength(64)
  })

  it('compares passwords exactly', () => {
    expect(
      passwordsMatch('correct horse battery', 'correct horse battery'),
    ).toBe(true)
    expect(
      passwordsMatch('correct horse batter', 'correct horse battery'),
    ).toBe(false)
    expect(passwordsMatch('', 'correct horse battery')).toBe(false)
  })

  it('throttles after 5 failures per IP or 50 overall', () => {
    expect(isLoginAllowed({ forIp: 4, global: 10 })).toBe(true)
    expect(isLoginAllowed({ forIp: 5, global: 10 })).toBe(false)
    expect(isLoginAllowed({ forIp: 0, global: 50 })).toBe(false)
  })
})
