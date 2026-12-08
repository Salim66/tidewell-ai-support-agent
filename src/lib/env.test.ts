import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkWindow } from '@/lib/domain/calendar'
import { getBusinessNow } from './clock'
import { getBusinessEnv } from './env'

afterEach(() => vi.unstubAllEnvs())

describe('BUSINESS_TIMEZONE', () => {
  it('is required: there is no default zone', () => {
    vi.stubEnv('BUSINESS_TIMEZONE', '')
    expect(() => getBusinessEnv()).toThrow(/BUSINESS_TIMEZONE/)
    vi.stubEnv('BUSINESS_TIMEZONE', undefined as unknown as string)
    expect(() => getBusinessEnv()).toThrow(/BUSINESS_TIMEZONE/)
  })

  it('must be a real IANA zone', () => {
    vi.stubEnv('BUSINESS_TIMEZONE', 'Harlow/Bay')
    expect(() => getBusinessEnv()).toThrow(/BUSINESS_TIMEZONE/)
  })

  it('accepts any configured zone (none is assumed confirmed)', () => {
    for (const tz of [
      'America/New_York',
      'Europe/London',
      'Pacific/Auckland',
    ]) {
      vi.stubEnv('BUSINESS_TIMEZONE', tz)
      expect(getBusinessEnv().BUSINESS_TIMEZONE).toBe(tz)
    }
  })

  it('rejects a malformed fixed date and treats an empty one as unset', () => {
    vi.stubEnv('BUSINESS_TIMEZONE', 'UTC')
    vi.stubEnv('TIDEWELL_TODAY', '01/12/2026')
    expect(() => getBusinessEnv()).toThrow(/TIDEWELL_TODAY/)
    vi.stubEnv('TIDEWELL_TODAY', '')
    expect(getBusinessEnv().TIDEWELL_TODAY).toBeUndefined()
  })
})

describe('business clock with the configured zone', () => {
  // 14:30 UTC on 1 Dec 2026 is 09:30 in New York and 14:30 in London.
  const instant = new Date('2026-12-01T14:30:00Z')

  it('keeps the fixed date 2026-12-01 in every zone', () => {
    vi.stubEnv('TIDEWELL_TODAY', '2026-12-01')
    for (const tz of [
      'Pacific/Kiritimati',
      'Pacific/Pago_Pago',
      'Europe/London',
    ]) {
      vi.stubEnv('BUSINESS_TIMEZONE', tz)
      expect(getBusinessNow(new Date('2026-12-02T23:00:00Z')).date).toBe(
        '2026-12-01',
      )
    }
  })

  it('applies the 10:00 same-day cut-off in the configured zone', () => {
    vi.stubEnv('TIDEWELL_TODAY', '2026-12-01')
    vi.stubEnv('BUSINESS_TIMEZONE', 'America/New_York')
    expect(
      checkWindow('2026-12-01', 'afternoon', getBusinessNow(instant)),
    ).toEqual({ ok: true, sameDay: true })
    vi.stubEnv('BUSINESS_TIMEZONE', 'Europe/London')
    expect(
      checkWindow('2026-12-01', 'afternoon', getBusinessNow(instant)).reason,
    ).toBe('same_day_after_cutoff')
  })

  it('past-date and closure checks follow the business date at a day boundary', () => {
    vi.stubEnv('TIDEWELL_TODAY', '')
    // 03:00 UTC on 24 Dec is still 23 Dec (22:00) in New York, but 24 Dec in Tokyo.
    const boundary = new Date('2026-12-24T03:00:00Z')

    vi.stubEnv('BUSINESS_TIMEZONE', 'America/New_York')
    const ny = getBusinessNow(boundary)
    expect(ny.date).toBe('2026-12-23')
    expect(checkWindow('2026-12-22', 'morning', ny).reason).toBe('date_in_past')
    expect(checkWindow('2026-12-23', 'evening', ny).reason).toBe(
      'same_day_after_cutoff',
    )
    expect(checkWindow('2026-12-24', 'morning', ny).reason).toBe(
      'holiday_closure',
    )
    expect(checkWindow('2026-12-28', 'morning', ny)).toEqual({
      ok: true,
      sameDay: false,
    })

    vi.stubEnv('BUSINESS_TIMEZONE', 'Asia/Tokyo')
    const tokyo = getBusinessNow(boundary)
    expect(tokyo.date).toBe('2026-12-24')
    expect(checkWindow('2026-12-23', 'evening', tokyo).reason).toBe(
      'date_in_past',
    )
  })
})
