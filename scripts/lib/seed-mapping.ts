import { z } from 'zod'
import type { CleanOrder, InternalNote } from '@/types/order'

/**
 * Pure mapping/validation from the cleaned order data (data/clean/*.json,
 * produced by clean-orders.ts) to the JSON payload tidewell.sync_orders(jsonb)
 * expects (proposal 0004). No I/O here — seed-orders.ts does the database
 * connection; this module is unit-testable without a database at all.
 *
 * Every record either becomes a valid sync row or is reported as invalid —
 * never silently dropped.
 */

export interface SyncOrderRow {
  order_id: string
  customer_name: string
  phone: string | null
  phone_last4: string | null
  email: string | null
  address: string
  neighbourhood: string | null
  zone: 'A' | 'B' | null
  appliance: string
  issue: string
  status:
    'scheduled' | 'in_progress' | 'awaiting_parts' | 'completed' | 'cancelled'
  technician: string | null
  scheduled_date: string | null
  time_window: 'morning' | 'afternoon' | 'evening' | null
  total_amount: number | null
  paid: boolean | null
  updated_at: string
  raw: unknown
  data_issues: string[]
  note?: string
}

export interface InvalidRecord {
  orderId: string
  reasons: string[]
}

export interface MappingResult {
  valid: SyncOrderRow[]
  invalid: InvalidRecord[]
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const ORDER_ID = /^TW-\d{4}$/

/**
 * Validates one already-cleaned order against the constraints
 * `tidewell.orders` enforces (so a bad row is reported here, with a plain
 * reason, instead of failing deep inside a database constraint). Mirrors:
 * - orders_has_contact: phone_last4 or email required
 * - orders_phone_consistent: phone and phone_last4 travel together
 * - order_id format, updated_at is a real date, amount is not negative
 */
export function validateOrder(order: CleanOrder): string[] {
  const reasons: string[] = []
  if (!ORDER_ID.test(order.orderId))
    reasons.push(`invalid order_id format: "${order.orderId}"`)
  if (!order.customerName.trim()) reasons.push('missing customer_name')
  if (!order.address.trim()) reasons.push('missing address')
  if (!order.appliance.trim()) reasons.push('missing appliance')
  if (!order.issue.trim()) reasons.push('missing issue')
  if (!ISO_DATE.test(order.updatedAt))
    reasons.push(`invalid updated_at: "${order.updatedAt}"`)
  if (order.scheduledDate !== null && !ISO_DATE.test(order.scheduledDate)) {
    reasons.push(`invalid scheduled_date: "${order.scheduledDate}"`)
  }
  if (!order.phoneLast4 && !order.email) {
    reasons.push(
      'no phone_last4 and no email: the order could never be identity-verified',
    )
  }
  if ((order.phone === null) !== (order.phoneLast4 === null)) {
    reasons.push('phone and phone_last4 must both be present or both be absent')
  }
  if (
    order.totalAmount !== null &&
    (order.totalAmount < 0 || !Number.isFinite(order.totalAmount))
  ) {
    reasons.push(`invalid total_amount: ${order.totalAmount}`)
  }
  if (order.zone !== null && order.zone !== 'A' && order.zone !== 'B') {
    reasons.push(`invalid zone: "${order.zone}"`)
  }
  return reasons
}

function toSyncRow(order: CleanOrder, note: string | undefined): SyncOrderRow {
  return {
    order_id: order.orderId,
    customer_name: order.customerName,
    phone: order.phone,
    phone_last4: order.phoneLast4,
    email: order.email,
    address: order.address,
    neighbourhood: order.neighbourhood,
    zone: order.zone,
    appliance: order.appliance,
    issue: order.issue,
    status: order.status,
    technician: order.technician,
    scheduled_date: order.scheduledDate,
    time_window: order.timeWindow,
    total_amount: order.totalAmount,
    paid: order.paid,
    updated_at: order.updatedAt,
    raw: order.raw,
    data_issues: order.dataIssues,
    ...(note !== undefined ? { note } : {}),
  }
}

/**
 * Builds the sync_orders payload. Relationship check: every internal note
 * must reference an order_id that is actually present in this batch — a
 * note for an unknown order is reported as invalid rather than sent (it
 * would otherwise silently create an orphaned note no order ever links to).
 * Duplicate order_id within the input (should not happen after
 * clean-orders.ts, but checked defensively) is also reported, not merged.
 */
export function buildSyncPayload(
  orders: CleanOrder[],
  notes: InternalNote[],
): MappingResult {
  const invalid: InvalidRecord[] = []
  const seen = new Set<string>()
  const noteByOrder = new Map<string, string>()

  for (const n of notes) {
    if (noteByOrder.has(n.orderId)) continue // one note per order; first wins
    noteByOrder.set(n.orderId, n.note)
  }
  const orderIds = new Set(orders.map((o) => o.orderId))
  const orphanNoteIds = [...noteByOrder.keys()].filter(
    (id) => !orderIds.has(id),
  )
  for (const id of orphanNoteIds) {
    invalid.push({
      orderId: id,
      reasons: [
        'internal note references an order_id not present in this batch',
      ],
    })
  }

  const valid: SyncOrderRow[] = []
  for (const order of orders) {
    if (seen.has(order.orderId)) {
      invalid.push({
        orderId: order.orderId,
        reasons: ['duplicate order_id within the input batch'],
      })
      continue
    }
    seen.add(order.orderId)
    const reasons = validateOrder(order)
    if (reasons.length > 0) {
      invalid.push({ orderId: order.orderId, reasons })
      continue
    }
    valid.push(toSyncRow(order, noteByOrder.get(order.orderId)))
  }
  return { valid, invalid }
}

/** Defensive re-check of the exact shape sync_orders expects, before sending. */
export const syncOrderRowSchema = z.object({
  order_id: z.string().regex(ORDER_ID),
  customer_name: z.string().min(1),
  phone: z.string().nullable(),
  phone_last4: z.string().nullable(),
  email: z.string().nullable(),
  address: z.string().min(1),
  neighbourhood: z.string().nullable(),
  zone: z.enum(['A', 'B']).nullable(),
  appliance: z.string().min(1),
  issue: z.string().min(1),
  status: z.enum([
    'scheduled',
    'in_progress',
    'awaiting_parts',
    'completed',
    'cancelled',
  ]),
  technician: z.string().nullable(),
  scheduled_date: z.string().regex(ISO_DATE).nullable(),
  time_window: z.enum(['morning', 'afternoon', 'evening']).nullable(),
  total_amount: z.number().nullable(),
  paid: z.boolean().nullable(),
  updated_at: z.string().regex(ISO_DATE),
  raw: z.unknown(),
  data_issues: z.array(z.string()),
  note: z.string().optional(),
})
