import { describe, expect, it } from 'vitest'
import {
  UNTRUSTED_BUCKET,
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
