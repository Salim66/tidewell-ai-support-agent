import 'server-only'
import { z } from 'zod'
import { clientKeyFor } from '@/lib/auth/client-ip'
import { getSupabase } from '@/lib/db/supabase'
import type { IsoDate } from '@/lib/domain/clock'
import {
  customerOrderView,
  type CustomerOrderView,
} from '@/lib/domain/order-view'
import type { VerificationInput } from '@/lib/domain/verification'
import { requireConversation } from './conversations'

/**
 * Customer access to an order. The identity check AND its attempt limits
 * run in one database call, tidewell.verify_order_access (proposal 0004).
 * The application does not count, reset or delete attempts.
 *
 * Order details are read only after the database has returned the
 * verified order ID, and only the fields the customer view needs.
 */

export type OrderAccess =
  | { status: 'verified'; order: CustomerOrderView }
  | { status: 'not_verified' }
  | { status: 'too_many_attempts' }

/** One message for a wrong detail AND an unknown order: no existence oracle. */
export const ACCESS_MESSAGES = {
  not_verified:
    'I could not match those details to an order. Please check the order number and the last four digits of the phone number on the order. I can also pass you to the office.',
  too_many_attempts:
    'I cannot check that order right now. Please call the office on (555) 010-0100 and they will help you.',
} as const

const accessRow = z.object({
  status: z.enum([
    'verified',
    'not_verified',
    'too_many_attempts',
    'invalid_request',
  ]),
  order_id: z.string().nullable(),
})

const VIEW_COLUMNS =
  'order_id, status, appliance, issue, scheduled_date, time_window, total_amount, paid, data_issues'

const viewRow = z.object({
  order_id: z.string(),
  status: z.enum([
    'scheduled',
    'in_progress',
    'awaiting_parts',
    'completed',
    'cancelled',
  ]),
  appliance: z.string(),
  issue: z.string(),
  scheduled_date: z.unknown(),
  time_window: z.enum(['morning', 'afternoon', 'evening']).nullable(),
  total_amount: z.union([z.number(), z.string()]).nullable(),
  paid: z.boolean().nullable(),
  data_issues: z.array(z.string()),
})

const isoDate = (v: unknown): string | null =>
  v == null
    ? null
    : v instanceof Date
      ? v.toISOString().slice(0, 10)
      : String(v).slice(0, 10)

export async function verifyAndViewOrder(
  input: VerificationInput,
  ctx: {
    headers: Pick<Headers, 'get'>
    conversationId: unknown
    today: IsoDate
  },
): Promise<OrderAccess> {
  const conversationId = await requireConversation(ctx.conversationId)
  const db = getSupabase()

  const { data, error } = await db
    .rpc('verify_order_access', {
      p_order_id: input.orderId,
      p_phone_last4: input.phoneLast4 ?? null,
      p_email: input.email ?? null,
      p_client_key: clientKeyFor('verify', ctx.headers),
      p_conversation_id: conversationId,
    })
    .single()
  if (error) throw new Error(`verify_order_access failed: ${error.code}`)
  const row = accessRow.safeParse(data)
  if (!row.success || row.data.status === 'invalid_request') {
    throw new Error('verify_order_access failed: unexpected_response')
  }
  if (row.data.status !== 'verified') return { status: row.data.status }
  if (!row.data.order_id)
    throw new Error('verify_order_access failed: no_order_id')

  // Only now, and only for the ID the database verified.
  const order = await db
    .from('orders')
    .select(VIEW_COLUMNS)
    .eq('order_id', row.data.order_id)
    .maybeSingle()
  if (order.error) throw new Error(`order read failed: ${order.error.code}`)
  const o = viewRow.safeParse(order.data)
  if (!o.success) throw new Error('order read failed: unexpected_response')

  return {
    status: 'verified',
    order: customerOrderView(
      {
        orderId: o.data.order_id,
        status: o.data.status,
        appliance: o.data.appliance,
        issue: o.data.issue,
        scheduledDate: isoDate(o.data.scheduled_date),
        timeWindow: o.data.time_window,
        totalAmount:
          o.data.total_amount == null ? null : Number(o.data.total_amount),
        paid: o.data.paid,
        dataIssues: o.data.data_issues,
      },
      ctx.today,
    ),
  }
}
