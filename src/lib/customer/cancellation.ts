import 'server-only'
import { z } from 'zod'
import { clientKeyFor } from '@/lib/auth/client-ip'
import { getSupabase } from '@/lib/db/supabase'
import { requireConversation } from './conversations'

/**
 * Customer cancellation by booking reference + last four phone digits,
 * through tidewell.cancel_booking_customer (proposal 0004), which owns the
 * persistent attempt limits (per reference, client and conversation).
 * No counting here. Staff cancellation is separate (lib/staff/bookings).
 */

export type CustomerCancellation =
  | { status: 'cancelled'; reference: string }
  | { status: 'not_authorized' | 'too_many_attempts' | 'not_active' }

/** Same message for an unknown reference and for wrong digits. */
export const CANCELLATION_MESSAGES = {
  not_authorized:
    'I could not match those details to a booking. Please check the booking reference and the last four digits of the phone number you booked with.',
  too_many_attempts:
    'I cannot cancel that booking right now. Please call the office on (555) 010-0100.',
  not_active: 'That booking is already cancelled.',
} as const

const row = z.object({
  status: z.enum([
    'cancelled',
    'not_authorized',
    'too_many_attempts',
    'not_active',
    'invalid_request',
  ]),
  reference: z.string().nullable(),
})

export async function cancelBookingAsCustomer(
  input: { reference: string; phoneLast4: string; reason: string },
  ctx: { headers: Pick<Headers, 'get'>; conversationId: unknown },
): Promise<CustomerCancellation> {
  const conversationId = await requireConversation(ctx.conversationId)
  const { data, error } = await getSupabase()
    .rpc('cancel_booking_customer', {
      p_reference: input.reference,
      p_phone_last4: input.phoneLast4,
      p_client_key: clientKeyFor('cancel', ctx.headers),
      p_conversation_id: conversationId,
      p_reason: input.reason.slice(0, 500),
    })
    .single()
  if (error) throw new Error(`cancel_booking_customer failed: ${error.code}`)
  const r = row.safeParse(data)
  if (!r.success || r.data.status === 'invalid_request') {
    throw new Error('cancel_booking_customer failed: unexpected_response')
  }
  if (r.data.status === 'cancelled') {
    if (!r.data.reference)
      throw new Error('cancel_booking_customer failed: no_reference')
    return { status: 'cancelled', reference: r.data.reference }
  }
  return { status: r.data.status }
}
