import 'server-only'
import { z } from 'zod'
import { getSupabase } from '@/lib/db/supabase'
import type { Job } from '@/lib/domain/availability'
import type { BusinessNow, IsoDate } from '@/lib/domain/clock'
import {
  validateBooking,
  type BookingRequest,
  type BookingProblem,
} from '@/lib/domain/booking'
import { addDays } from '@/lib/domain/clock'
import type { VisitWindow } from '@/types/order'
import { requireConversation } from './conversations'

/**
 * Customer booking creation. The domain layer (validateBooking) decides
 * eligibility from live jobs read from the database; the database itself
 * (create_booking_atomic, proposal 0002/0003) is the final authority on
 * capacity via the window lock + fingerprint. A stale fingerprint is
 * refused and retried with fresh data, as documented in PLAN.md.
 */

const MAX_RETRIES = 3
const LOOKAHEAD_DAYS = 21

const jobRow = z.object({
  technician: z.string().nullable(),
  scheduled_date: z.unknown().nullable(),
  time_window: z.enum(['morning', 'afternoon', 'evening']).nullable(),
  zone: z.string().nullable(),
  appliance: z.string().nullable(),
})

function toIsoDate(v: unknown): IsoDate {
  return v instanceof Date
    ? v.toISOString().slice(0, 10)
    : String(v).slice(0, 10)
}

/** Jobs occupying capacity in [from, from+days): open orders + live bookings. */
async function jobsInRange(from: IsoDate, days: number): Promise<Job[]> {
  const to = addDays(from, days)
  const db = getSupabase()
  const [orders, bookings] = await Promise.all([
    db
      .from('orders')
      .select('technician, scheduled_date, time_window, zone, appliance')
      .in('status', ['scheduled', 'in_progress'])
      .gte('scheduled_date', from)
      .lt('scheduled_date', to),
    db
      .from('bookings')
      .select('technician, visit_date, time_window, zone, appliance')
      .in('status', ['requested', 'confirmed'])
      .gte('visit_date', from)
      .lt('visit_date', to),
  ])
  if (orders.error) throw new Error(`orders read failed: ${orders.error.code}`)
  if (bookings.error)
    throw new Error(`bookings read failed: ${bookings.error.code}`)

  const fromRows = (rows: unknown, dateKey: string): Job[] =>
    (Array.isArray(rows) ? rows : []).flatMap((raw) => {
      const r = jobRow.safeParse({
        technician: (raw as Record<string, unknown>).technician,
        scheduled_date: (raw as Record<string, unknown>)[dateKey],
        time_window: (raw as Record<string, unknown>).time_window,
        zone: (raw as Record<string, unknown>).zone,
        appliance: (raw as Record<string, unknown>).appliance,
      })
      if (!r.success || !r.data.scheduled_date || !r.data.time_window) return []
      return [
        {
          technician: r.data.technician,
          date: toIsoDate(r.data.scheduled_date),
          window: r.data.time_window,
          zone: (r.data.zone as 'A' | 'B' | null) ?? null,
          appliance: r.data.appliance,
        },
      ]
    })

  return [
    ...fromRows(orders.data, 'scheduled_date'),
    ...fromRows(bookings.data, 'visit_date'),
  ]
}

export type CreateBookingOutcome =
  | { ok: true; reference: string; sameDay: boolean; technician: string }
  | { ok: false; reason: 'ineligible'; problems: BookingProblem[] }
  | { ok: false; reason: 'no_capacity' }

/** Find available slots for a given request, without booking anything. */
export async function availableSlotsFor(
  partial: Pick<BookingRequest, 'neighbourhood' | 'appliance'>,
  now: BusinessNow,
  days = LOOKAHEAD_DAYS,
) {
  const { checkServiceArea } = await import('@/lib/domain/service-area')
  const { checkAppliance } = await import('@/lib/domain/appliances')
  const { findAvailableSlots } = await import('@/lib/domain/availability')

  const area = checkServiceArea(partial.neighbourhood)
  const appliance = checkAppliance(partial.appliance)
  if (area.status !== 'served' || appliance.status !== 'ok') return []

  const jobs = await jobsInRange(now.date, days)
  return findAvailableSlots({
    zone: area.zone,
    appliance: appliance.type,
    from: now.date,
    days,
    jobs,
    now,
    limit: 6,
  })
}

export async function createBookingAsCustomer(
  request: BookingRequest,
  ctx: { now: BusinessNow; conversationId: unknown },
): Promise<CreateBookingOutcome> {
  const conversationId = await requireConversation(ctx.conversationId)
  const db = getSupabase()

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const jobs = await jobsInRange(ctx.now.date, LOOKAHEAD_DAYS)
    const check = validateBooking(request, { now: ctx.now, jobs })
    if (!check.ok) {
      if (check.problems.some((p) => p.code === 'no_technician_available')) {
        return { ok: false, reason: 'no_capacity' }
      }
      return { ok: false, reason: 'ineligible', problems: check.problems }
    }
    const b = check.booking

    const fp = await db.rpc('window_jobs_fingerprint', {
      p_date: b.date,
      p_window: b.window as VisitWindow,
    })
    if (fp.error)
      throw new Error(`window_jobs_fingerprint failed: ${fp.error.code}`)

    const result = await db
      .rpc('create_booking_atomic', {
        p_conversation_id: conversationId,
        p_customer_name: b.customerName,
        p_phone: b.phone,
        p_phone_digits: b.phoneDigits,
        p_email: b.email,
        p_address: b.address,
        p_neighbourhood: b.neighbourhood,
        p_zone: b.zone,
        p_appliance: b.applianceType,
        p_brand: b.brand,
        p_fault: b.fault,
        p_visit_date: b.date,
        p_time_window: b.window,
        p_technician: b.technician,
        p_same_day: b.sameDay,
        p_warranty: b.warrantyClaim,
        p_expected_fingerprint: fp.data,
      })
      .single()

    if (!result.error) {
      const row = z.object({ reference: z.string() }).safeParse(result.data)
      if (!row.success)
        throw new Error('create_booking_atomic failed: unexpected_response')
      return {
        ok: true,
        reference: row.data.reference,
        sameDay: b.sameDay,
        technician: b.technician,
      }
    }
    if (
      result.error.code === 'P0001' &&
      result.error.message === 'capacity_changed'
    ) {
      continue // recalculate with fresh jobs and retry
    }
    if (result.error.code === 'P0001' && result.error.message === 'slot_full') {
      return { ok: false, reason: 'no_capacity' }
    }
    if (
      result.error.code === 'P0001' &&
      result.error.message === 'duplicate_booking'
    ) {
      return {
        ok: false,
        reason: 'ineligible',
        problems: [{ code: 'no_technician_available' }],
      }
    }
    throw new Error(`create_booking_atomic failed: ${result.error.code}`)
  }
  return { ok: false, reason: 'no_capacity' }
}
