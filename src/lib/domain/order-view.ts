import type { Order, OrderStatus, VisitWindow } from '@/types/order'
import { windowSpec } from './calendar'
import { compareDates, type IsoDate } from './clock'
import { issueSeverity } from './orders-clean'

/**
 * What a VERIFIED customer may be told about their own order. A whitelist:
 * contact details, address, technician, internal notes, raw source rows and
 * data-quality details are never included, and new fields stay hidden
 * unless added here on purpose.
 */
export interface CustomerOrderView {
  orderId: string
  status: OrderStatus
  statusText: string
  appliance: string
  fault: string
  visit: { date: IsoDate; window: VisitWindow; windowTime: string } | null
  /** Extra sentence about the visit, from the documents. */
  visitNote: string | null
  /** Only for completed orders. */
  amount: number | null
  paid: boolean | null
  /** The record has a problem the office must check; say so, do not guess. */
  officeCheckNeeded: boolean
}

const STATUS_TEXT: Record<OrderStatus, string> = {
  scheduled: 'Visit booked',
  in_progress: 'Repair in progress',
  awaiting_parts: 'Waiting for a part',
  completed: 'Repair completed',
  cancelled: 'Cancelled',
}

// From docs/operations/parts-and-ordering.md.
const AWAITING_PARTS_NOTE =
  'A part has been ordered. Parts usually take 3 to 7 business days, and a visit is only booked after the part has arrived, so there is no visit date yet.'

/**
 * The only order fields the view needs. Callers load exactly these, so
 * names, phones, emails, addresses, technician and notes are never even
 * read for a customer.
 */
export type OrderForView = Pick<
  Order,
  | 'orderId'
  | 'status'
  | 'appliance'
  | 'issue'
  | 'scheduledDate'
  | 'timeWindow'
  | 'totalAmount'
  | 'paid'
> & { dataIssues?: string[] }

export function customerOrderView(
  order: OrderForView,
  today: IsoDate,
): CustomerOrderView {
  const officeCheckNeeded = (order.dataIssues ?? []).some(
    (i) => issueSeverity(i) === 'review',
  )
  const hasVisit = order.scheduledDate !== null && order.timeWindow !== null
  const visit = hasVisit
    ? {
        date: order.scheduledDate!,
        window: order.timeWindow!,
        windowTime: windowSpec(order.timeWindow!).label,
      }
    : null

  let shownVisit: CustomerOrderView['visit'] = null
  let visitNote: string | null = null

  switch (order.status) {
    case 'awaiting_parts':
      // Never a date, even if one were stored by mistake.
      visitNote = AWAITING_PARTS_NOTE
      break
    case 'scheduled':
      if (visit && compareDates(visit.date, today) >= 0) shownVisit = visit
      else
        visitNote =
          'There is no upcoming visit date on record. The office can confirm it.'
      break
    case 'in_progress':
      if (visit && compareDates(visit.date, today) >= 0) shownVisit = visit
      else
        visitNote =
          'The repair is not finished, and no next visit date is on record yet. The office can arrange it.'
      break
    case 'completed':
      shownVisit = visit
      break
    case 'cancelled':
      break
  }

  const completed = order.status === 'completed'
  return {
    orderId: order.orderId,
    status: order.status,
    statusText: STATUS_TEXT[order.status],
    appliance: order.appliance,
    fault: order.issue,
    visit: shownVisit,
    visitNote,
    amount: completed ? order.totalAmount : null,
    paid: completed ? order.paid : null,
    officeCheckNeeded:
      officeCheckNeeded ||
      (completed && (order.totalAmount === null || order.paid === null)),
  }
}
