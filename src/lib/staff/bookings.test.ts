import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createTestDatabase,
  TEST_STAFF_PASSWORD,
  type TestDatabase,
} from '@/test/pglite-supabase'

/* Staff booking actions against the REAL confirm_booking / cancel_booking_staff. */

const h = vi.hoisted(() => ({
  db: null as unknown as TestDatabase,
  jar: new Map<string, { value: string }>(),
}))
vi.mock('@/lib/db/supabase', () => ({ getSupabase: () => h.db.client }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      h.jar.has(name) ? { name, value: h.jar.get(name)!.value } : undefined,
    set: (name: string, value: string) => h.jar.set(name, { value }),
    delete: (name: string) => h.jar.delete(name),
  }),
  headers: async () => new Headers(),
}))
class RedirectError extends Error {}
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new RedirectError(url)
  },
}))

const { attemptStaffLogin, destroyStaffSession } =
  await import('@/lib/auth/session')
const { confirmBookingAsStaff, cancelBookingAsStaff } =
  await import('./bookings')

let n = 0
async function booking(): Promise<string> {
  n++
  const date = `2027-02-${String(1 + n).padStart(2, '0')}`
  const fp = await h.db.client.rpc('window_jobs_fingerprint', {
    p_date: date,
    p_window: 'morning',
  })
  const r = await h.db.client
    .rpc('create_booking_atomic', {
      p_conversation_id: null,
      p_customer_name: 'Synthetic',
      p_phone: '(202) 555-0131',
      p_phone_digits: `20255501${String(30 + n)}`,
      p_email: null,
      p_address: `${n} Example Lane`,
      p_neighbourhood: 'Pinecrest',
      p_zone: 'B',
      p_appliance: 'refrigerator',
      p_brand: 'LG',
      p_fault: 'x',
      p_visit_date: date,
      p_time_window: 'morning',
      p_technician: 'Grace Lin',
      p_same_day: false,
      p_warranty: false,
      p_expected_fingerprint: fp.data,
    })
    .single()
  if (r.error) throw new Error(r.error.message)
  return (r.data as { id: string }).id
}

beforeAll(async () => {
  h.db = await createTestDatabase()
}, 60_000)
beforeEach(async () => {
  h.jar.clear()
  await h.db.asOwner('delete from tidewell.staff_login_attempts')
})

describe('staff booking actions', () => {
  it('confirm and cancel need a live staff session', async () => {
    const id = await booking()
    await expect(confirmBookingAsStaff(id)).rejects.toBeInstanceOf(
      RedirectError,
    )
    expect(await attemptStaffLogin(TEST_STAFF_PASSWORD)).toEqual({ ok: true })
    expect(await confirmBookingAsStaff(id)).toEqual({
      ok: true,
      status: 'confirmed',
    })
    expect(await confirmBookingAsStaff(id)).toEqual({
      ok: false,
      reason: 'not_requested',
    })
    expect(await cancelBookingAsStaff(id, 'office')).toEqual({
      ok: true,
      status: 'cancelled',
    })
    expect(await cancelBookingAsStaff(id, 'again')).toEqual({
      ok: false,
      reason: 'not_active',
    })
  })

  it('after logout the old token no longer works, even if replayed', async () => {
    const id = await booking()
    await attemptStaffLogin(TEST_STAFF_PASSWORD)
    const token = [...h.jar.values()][0]!.value
    await destroyStaffSession()
    h.jar.set([...h.jar.keys()][0] ?? 'tw_staff', { value: token })
    await expect(confirmBookingAsStaff(id)).rejects.toBeInstanceOf(
      RedirectError,
    )
    // And straight at the database, skipping the app check:
    const direct = await h.db.client
      .rpc('confirm_booking', { p_booking_id: id, p_staff_token: token })
      .single()
    expect(direct.error?.message).toBe('staff_session_invalid')
  })

  it('rejects a malformed booking id before calling the database', async () => {
    await attemptStaffLogin(TEST_STAFF_PASSWORD)
    await expect(confirmBookingAsStaff('not-a-uuid')).rejects.toThrow()
  })
})
