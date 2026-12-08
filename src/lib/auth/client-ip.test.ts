import { describe, expect, it } from 'vitest'
import {
  UNTRUSTED_BUCKET,
  verificationClientKey,
  clientIpForThrottling,
  isTrustedProxyEnvironment,
} from './client-ip'

describe('clientIpForThrottling', () => {
  const spoofed = new Headers({
    'x-forwarded-for': '1.2.3.4, 10.0.0.1',
    'x-real-ip': '5.6.7.8',
  })

  it('ignores client-supplied headers when no trusted proxy is in front', () => {
    expect(clientIpForThrottling(spoofed, false)).toBe(UNTRUSTED_BUCKET)
  })

  it('uses the platform-set address on Vercel', () => {
    expect(clientIpForThrottling(spoofed, true)).toBe('5.6.7.8')
    expect(
      clientIpForThrottling(
        new Headers({ 'x-forwarded-for': '1.2.3.4, 9.9.9.9' }),
        true,
      ),
    ).toBe('1.2.3.4')
  })

  it('falls back to the shared bucket if the header is missing', () => {
    expect(clientIpForThrottling(new Headers(), true)).toBe(UNTRUSTED_BUCKET)
  })

  it('trusts proxy headers only when VERCEL=1', () => {
    expect(isTrustedProxyEnvironment({ VERCEL: '1' })).toBe(true)
    expect(isTrustedProxyEnvironment({})).toBe(false)
    expect(isTrustedProxyEnvironment({ VERCEL: 'true' })).toBe(false)
  })
})

describe('verificationClientKey', () => {
  const offVercel = {}
  const onVercel = { VERCEL: '1' }

  it('ignores every client-controlled header off Vercel', () => {
    const keys = new Set(
      [
        new Headers(),
        new Headers({ 'x-forwarded-for': '1.1.1.1' }),
        new Headers({ 'x-real-ip': '2.2.2.2', cookie: 'session=new-browser' }),
        new Headers({
          'x-forwarded-for': '3.3.3.3, 4.4.4.4',
          'x-client-id': 'chosen',
        }),
      ].map((h) => verificationClientKey(h, offVercel)),
    )
    expect(keys.size).toBe(1)
  })

  it('on Vercel, uses the platform-set address only', () => {
    const a = verificationClientKey(
      new Headers({ 'x-real-ip': '5.5.5.5' }),
      onVercel,
    )
    const b = verificationClientKey(
      new Headers({ 'x-real-ip': '6.6.6.6' }),
      onVercel,
    )
    const sameIpNewCookie = verificationClientKey(
      new Headers({ 'x-real-ip': '5.5.5.5', cookie: 'session=fresh' }),
      onVercel,
    )
    expect(a).not.toBe(b)
    expect(sameIpNewCookie).toBe(a)
  })

  it('is a hash in the format the database requires, never the raw IP', () => {
    const k = verificationClientKey(
      new Headers({ 'x-real-ip': '7.7.7.7' }),
      onVercel,
    )
    expect(k).toMatch(/^[0-9a-f]{64}$/)
    expect(k).not.toContain('7.7.7.7')
  })
})
