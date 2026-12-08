import type { VisitWindow } from '@/types/order'
import {
  compareDates,
  weekdayOf,
  type BusinessNow,
  type IsoDate,
} from './clock'

/**
 * Visit calendar, from docs/operations/booking-guide.md and
 * docs/company/holiday-closures.md.
 *
 * All functions take calendar dates ('YYYY-MM-DD') and a BusinessNow that
 * was computed in the business timezone, so nothing here depends on the
 * server's timezone.
 */

export interface WindowSpec {
  window: VisitWindow
  /** Minutes since midnight. */
  start: number
  end: number
  label: string
}

export const WINDOWS: readonly WindowSpec[] = [
  { window: 'morning', start: 8 * 60, end: 12 * 60, label: '8:00 to 12:00' },
  {
    window: 'afternoon',
    start: 12 * 60,
    end: 16 * 60,
    label: '12:00 to 16:00',
  },
  { window: 'evening', start: 16 * 60, end: 19 * 60, label: '16:00 to 19:00' },
]

export const windowSpec = (w: VisitWindow): WindowSpec =>
  WINDOWS.find((s) => s.window === w)!

/**
 * Dates the documents name as closed. "All national public holidays" are
 * also closed, but no document lists them: that is an open client question,
 * so they cannot be enforced here (see knowledge.md, unresolved questions).
 */
export const NAMED_CLOSURES: readonly IsoDate[] = [
  '2026-12-24',
  '2026-12-25',
  '2026-12-26',
  '2027-01-01',
]

/** Same-day visits only if the customer asks before 10:00. */
export const SAME_DAY_CUTOFF_MINUTES = 10 * 60

export type DayClosedReason = 'sunday' | 'holiday_closure'

export function closedReason(date: IsoDate): DayClosedReason | null {
  if (weekdayOf(date) === 0) return 'sunday'
  if (NAMED_CLOSURES.includes(date)) return 'holiday_closure'
  return null
}

/** Windows offered on a date: none on Sundays and closures; no Saturday evening. */
export function windowsOn(date: IsoDate): VisitWindow[] {
  if (closedReason(date)) return []
  const saturday = weekdayOf(date) === 6
  return WINDOWS.filter((w) => !(saturday && w.window === 'evening')).map(
    (w) => w.window,
  )
}

export type WindowRejection =
  | 'date_in_past'
  | 'sunday'
  | 'holiday_closure'
  | 'window_not_offered'
  | 'same_day_after_cutoff'

export interface WindowCheck {
  ok: boolean
  sameDay: boolean
  reason?: WindowRejection
}

/**
 * Can a visit be booked for this date and window, asked at `now`?
 * - not in the past; not Sunday; not a named closure;
 * - Saturday has no evening window;
 * - same day only if asked before 10:00 (every window ends at 12:00 or
 *   later, so a same-day window can never already be over).
 */
export function checkWindow(
  date: IsoDate,
  window: VisitWindow,
  now: BusinessNow,
): WindowCheck {
  const cmp = compareDates(date, now.date)
  if (cmp < 0) return { ok: false, sameDay: false, reason: 'date_in_past' }
  const closed = closedReason(date)
  if (closed) return { ok: false, sameDay: false, reason: closed }
  if (!windowsOn(date).includes(window)) {
    return { ok: false, sameDay: false, reason: 'window_not_offered' }
  }
  if (cmp === 0) {
    if (now.minutes >= SAME_DAY_CUTOFF_MINUTES) {
      return { ok: false, sameDay: true, reason: 'same_day_after_cutoff' }
    }
    return { ok: true, sameDay: true }
  }
  return { ok: true, sameDay: false }
}
