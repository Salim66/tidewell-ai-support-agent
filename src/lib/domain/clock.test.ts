import { describe, expect, it } from 'vitest'
import {
  addDays,
  businessNow,
  compareDates,
  isIsoDate,
  weekdayOf,
} from './clock'

describe('calendar dates', () => {
  it('knows 1 Dec 2026 is a Tuesday and 6 Dec is a Sunday', () => {
    expect(weekdayOf('2026-12-01')).toBe(2)
    expect(weekdayOf('2026-12-06')).toBe(0)
    expect(weekdayOf('2026-12-25')).toBe(5)
  })

  it('adds days across month and year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-12-01', -1)).toBe('2026-11-30')
  })

  it('rejects impossible dates', () => {
    expect(isIsoDate('2026-02-30')).toBe(false)
    expect(isIsoDate('12/01/2026')).toBe(false)
    expect(isIsoDate('2026-12-01')).toBe(true)
  })

  it('compares ISO dates', () => {
    expect(compareDates('2026-12-01', '2026-12-02')).toBeLessThan(0)
    expect(compareDates('2026-12-02', '2026-12-02')).toBe(0)
  })
})

describe('businessNow', () => {
  // 03:30 UTC on 2 Dec is still 1 Dec, 22:30, in New York.
  const instant = new Date('2026-12-02T03:30:00Z')

  it('uses the business timezone, not UTC or the server zone', () => {
    const ny = businessNow(instant, 'America/New_York')
    expect(ny.date).toBe('2026-12-01')
    expect(ny.minutes).toBe(22 * 60 + 30)

    const utc = businessNow(instant, 'UTC')
    expect(utc.date).toBe('2026-12-02')
    expect(utc.minutes).toBe(3 * 60 + 30)
  })

  it('applies the fixed "today" from the brief but keeps the real time', () => {
    const now = businessNow(
      new Date('2027-03-10T14:05:00Z'),
      'UTC',
      '2026-12-01',
    )
    expect(now.date).toBe('2026-12-01')
    expect(now.minutes).toBe(14 * 60 + 5)
  })

  it('keeps the fixed date 2026-12-01 in every timezone and at every hour', () => {
    const zones = [
      'Pacific/Kiritimati', // UTC+14
      'Pacific/Pago_Pago', // UTC-11
      'America/New_York',
      'Europe/London',
      'Asia/Kolkata', // half-hour offset
      'UTC',
    ]
    // Instants spread over the days around the date line.
    for (let h = -36; h <= 36; h += 5) {
      const instant = new Date(Date.UTC(2026, 11, 1, 0, 0) + h * 3_600_000)
      for (const zone of zones) {
        expect(businessNow(instant, zone, '2026-12-01').date).toBe('2026-12-01')
      }
    }
  })

  it('does not depend on the server timezone (process TZ)', () => {
    // The suite is also run with TZ set to extreme zones; see README.
    const instant = new Date('2026-12-01T12:00:00Z')
    expect(businessNow(instant, 'UTC').date).toBe('2026-12-01')
    expect(weekdayOf('2026-12-01')).toBe(2)
  })

  it('rejects a malformed override', () => {
    expect(() => businessNow(instant, 'UTC', '01/12/2026')).toThrow()
  })
})
