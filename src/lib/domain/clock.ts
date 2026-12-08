/**
 * Business clock. Pure functions, no environment access, no server timezone.
 *
 * Calendar dates are plain 'YYYY-MM-DD' strings. Weekday maths is done in UTC
 * on those strings, so the result never depends on where the server runs.
 * Only "what time is it now for the business" needs a timezone, and that is
 * always passed in explicitly.
 */

export type IsoDate = string

export interface BusinessNow {
  /** Calendar date in the business timezone (or the configured override). */
  date: IsoDate
  /** Minutes since local midnight in the business timezone. */
  minutes: number
  timeZone: string
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export function isIsoDate(value: string): value is IsoDate {
  if (!ISO_DATE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number) as [number, number, number]
  const dt = new Date(Date.UTC(y, m - 1, d))
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  )
}

function toUtcDate(date: IsoDate): Date {
  if (!isIsoDate(date)) throw new Error(`Invalid ISO date: ${date}`)
  return new Date(`${date}T00:00:00Z`)
}

/** 0 = Sunday … 6 = Saturday, independent of server timezone. */
export function weekdayOf(date: IsoDate): number {
  return toUtcDate(date).getUTCDay()
}

export function addDays(date: IsoDate, days: number): IsoDate {
  const dt = toUtcDate(date)
  dt.setUTCDate(dt.getUTCDate() + days)
  return dt.toISOString().slice(0, 10)
}

/** Negative if a < b, 0 if equal, positive if a > b. */
export function compareDates(a: IsoDate, b: IsoDate): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Reads the wall-clock date and time of `instant` in `timeZone`.
 * If `todayOverride` is given (the brief fixes "today" as 2026-12-01), the
 * date is replaced but the time of day stays real, so the same-day cut-off
 * still behaves sensibly.
 */
export function businessNow(
  instant: Date,
  timeZone: string,
  todayOverride?: IsoDate,
): BusinessNow {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant)

  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '00'

  const date = `${get('year')}-${get('month')}-${get('day')}`
  const minutes = Number(get('hour')) * 60 + Number(get('minute'))

  if (todayOverride !== undefined && !isIsoDate(todayOverride)) {
    throw new Error(`Invalid today override: ${todayOverride}`)
  }

  return { date: todayOverride ?? date, minutes, timeZone }
}
