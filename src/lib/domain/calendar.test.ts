import { describe, expect, it } from 'vitest'
import { nowAt } from '@/test/fixtures'
import { checkWindow, closedReason, windowsOn } from './calendar'

describe('windowsOn', () => {
  it.each([
    ['2026-12-01', 'Tuesday', ['morning', 'afternoon', 'evening']],
    ['2026-12-05', 'Saturday', ['morning', 'afternoon']],
    ['2026-12-06', 'Sunday', []],
    [
      '2026-12-23',
      'last day before the break',
      ['morning', 'afternoon', 'evening'],
    ],
    ['2026-12-24', 'closure', []],
    ['2026-12-25', 'closure', []],
    ['2026-12-26', 'closure (Saturday)', []],
    [
      '2026-12-28',
      'visits restart (Monday)',
      ['morning', 'afternoon', 'evening'],
    ],
    ['2027-01-01', 'closure', []],
  ])('%s (%s)', (date, _label, expected) => {
    expect(windowsOn(date)).toEqual(expected)
  })

  it('names the closed reason', () => {
    expect(closedReason('2026-12-06')).toBe('sunday')
    expect(closedReason('2026-12-25')).toBe('holiday_closure')
    expect(closedReason('2026-12-07')).toBeNull()
  })
})

describe('checkWindow', () => {
  const ten = nowAt('10:00')

  it('rejects past dates, Sundays, closures and Saturday evenings', () => {
    expect(checkWindow('2026-11-30', 'morning', ten).reason).toBe(
      'date_in_past',
    )
    expect(checkWindow('2026-12-06', 'morning', ten).reason).toBe('sunday')
    expect(checkWindow('2026-12-24', 'morning', ten).reason).toBe(
      'holiday_closure',
    )
    expect(checkWindow('2026-12-05', 'evening', ten).reason).toBe(
      'window_not_offered',
    )
  })

  it('allows same-day visits only when asked before 10:00', () => {
    expect(checkWindow('2026-12-01', 'afternoon', nowAt('09:59'))).toEqual({
      ok: true,
      sameDay: true,
    })
    expect(checkWindow('2026-12-01', 'afternoon', nowAt('10:00'))).toEqual({
      ok: false,
      sameDay: true,
      reason: 'same_day_after_cutoff',
    })
  })

  it('treats later days as normal bookings whatever the time', () => {
    expect(checkWindow('2026-12-02', 'morning', nowAt('23:59'))).toEqual({
      ok: true,
      sameDay: false,
    })
  })
})
