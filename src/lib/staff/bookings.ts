import 'server-only'
import { z } from 'zod'
import { staffTokenForDatabase } from '@/lib/auth/session'
import { getSupabase } from '@/lib/db/supabase'

/**
 * Staff-only booking actions. The staff session is checked by the app
 * (requireStaff) AND again inside the database functions, which receive
 * the cookie token directly. This module is for staff server actions only;
 * nothing here is reachable from the customer chat or the AI agent.
 */

export type StaffBookingResult =
  | { ok: true; status: 'confirmed' | 'cancelled' }
  | { ok: false; reason: 'session_invalid' | 'not_requested' | 'not_active' }

const KNOWN: Record<string, StaffBookingResult> = {
  staff_session_invalid: { ok: false, reason: 'session_invalid' },
  booking_not_requested: { ok: false, reason: 'not_requested' },
  booking_not_active: { ok: false, reason: 'not_active' },
}

const bookingRow = z.object({ status: z.enum(['confirmed', 'cancelled']) })
const UUID = z.uuid()

async function call(
  fn: string,
  args: Record<string, unknown>,
): Promise<StaffBookingResult> {
  const { data, error } = await getSupabase().rpc(fn, args).single()
  if (error) {
    // P0001 errors carry our fixed codes as the message (no values).
    const known = error.code === 'P0001' ? KNOWN[error.message] : undefined
    if (known) return known
    throw new Error(`${fn} failed: ${error.code}`)
  }
  const r = bookingRow.safeParse(data)
  if (!r.success) throw new Error(`${fn} failed: unexpected_response`)
  return { ok: true, status: r.data.status }
}

export async function confirmBookingAsStaff(
  bookingId: string,
): Promise<StaffBookingResult> {
  const id = UUID.parse(bookingId)
  return call('confirm_booking', {
    p_booking_id: id,
    p_staff_token: await staffTokenForDatabase(),
  })
}

export async function cancelBookingAsStaff(
  bookingId: string,
  reason: string,
): Promise<StaffBookingResult> {
  const id = UUID.parse(bookingId)
  return call('cancel_booking_staff', {
    p_booking_id: id,
    p_staff_token: await staffTokenForDatabase(),
    p_reason: reason.slice(0, 500),
  })
}
