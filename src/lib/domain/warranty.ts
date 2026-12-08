import type { Order } from '@/types/order'
import { addDays, compareDates, isIsoDate, type IsoDate } from './clock'

/**
 * Warranty periods, from docs/policies/warranty-policy.md (1 Mar 2026):
 * labour 90 days from completion, parts installed by Tidewell 12 months.
 * Whether the fault is "the same fault", and whether parts were installed,
 * is for the office or technician to confirm; this only does the dates.
 */
export const LABOUR_WARRANTY_DAYS = 90

function addTwelveMonths(date: IsoDate): IsoDate {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  const mm = String(m).padStart(2, '0')
  const sameDay = `${y + 1}-${mm}-${String(d).padStart(2, '0')}`
  // 29 February + 12 months does not exist: use 28 February.
  return isIsoDate(sameDay) ? sameDay : `${y + 1}-${mm}-28`
}

export type WarrantyStatus =
  | { status: 'not_completed' }
  | {
      status: 'labour_and_parts'
      completed: IsoDate
      labourUntil: IsoDate
      partsUntil: IsoDate
    }
  | { status: 'parts_only'; completed: IsoDate; partsUntil: IsoDate }
  | { status: 'expired'; completed: IsoDate }

export function warrantyStatus(order: Order, today: IsoDate): WarrantyStatus {
  if (order.status !== 'completed') return { status: 'not_completed' }
  const completed = order.scheduledDate ?? order.updatedAt
  const labourUntil = addDays(completed, LABOUR_WARRANTY_DAYS)
  const partsUntil = addTwelveMonths(completed)
  if (compareDates(today, labourUntil) <= 0) {
    return { status: 'labour_and_parts', completed, labourUntil, partsUntil }
  }
  if (compareDates(today, partsUntil) <= 0) {
    return { status: 'parts_only', completed, partsUntil }
  }
  return { status: 'expired', completed }
}
