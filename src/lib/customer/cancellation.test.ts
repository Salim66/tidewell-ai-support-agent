import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/test/pglite-supabase'

/* Customer cancellation against the REAL cancel_booking_customer. */

const h = vi.hoisted(() => ({ db: null as unknown as TestDatabase }))
vi.mock('@/lib/db/supabase', () => ({ getSupabase: () => h.db.client }))

const { cancelBookingAsCustomer, CANCELLATION_MESSAGES } =
  await import('./cancellation')
const { startConversation, InvalidConversationError } =
  await import('./conversations')

const noHeaders = new Headers()
let n = 0

/** Creates a requested booking through the controlled function; returns its reference. */
async function booking(last4: string): Promise<string> {
  n++
  const date = `2027-01-${String(4 + (n % 20)).padStart(2, '0')}`
  const fp = await h.db.client.rpc('window_jobs_fingerprint', {
    p_date: date,
    p_window: 'morning',
  })
  const r = await h.db.client
    .rpc('create_booking_atomic', {
      p_conversation_id: null,
      p_customer_name: 'Synthetic',
      p_phone: `(202) 555-${last4}`,
      p_phone_digits: `202555${last4}`,
      p_email: null,
      p_address: `${n} Example Lane`,
      p_neighbourhood: 'Pinecrest',
      p_zone: 'B',
      p_appliance: 'refrigerator',
      p_brand: 'LG',
      p_fault: 'not cooling',
      p_visit_date: date,
      p_time_window: 'morning',
      p_technician: 'Grace Lin',
      p_same_day: false,
      p_warranty: false,
      p_expected_fingerprint: fp.data,
    })
    .single()
  if (r.error) throw new Error(r.error.message)
  return (r.data as { reference: string }).reference
}

const cancel = async (
  reference: string,
  phoneLast4: string,
  headers = noHeaders,
) =>
  cancelBookingAsCustomer(
    { reference, phoneLast4, reason: 'customer asked' },
    { headers, conversationId: await startConversation() },
  )

beforeAll(async () => {
  h.db = await createTestDatabase()
}, 60_000)
beforeEach(async () => {
  h.db.setFailing(false)
  await h.db.asOwner('delete from tidewell.cancellation_attempts')
})

describe('cancelBookingAsCustomer', () => {
  it('cancels with the right reference and digits, once', async () => {
    const ref = await booking('0121')
    expect(await cancel(` ${ref.toLowerCase()} `, '0121')).toEqual({
      status: 'cancelled',
      reference: ref,
    })
    expect(await cancel(ref, '0121')).toEqual({ status: 'not_active' })
    const row = await h.db.asOwner<{ by: string }>(
      'select cancelled_by as by from tidewell.bookings where reference = $1',
      [ref],
    )
    expect(row.rows[0]!.by).toBe('customer')
  })

  it('answers identically for wrong digits and an unknown reference', async () => {
    const ref = await booking('0122')
    const wrong = await cancel(ref, '9999')
    const unknown = await cancel('BK-999999', '0122')
    expect(wrong).toEqual({ status: 'not_authorized' })
    expect(unknown).toEqual(wrong)
    expect(CANCELLATION_MESSAGES.not_authorized).not.toMatch(
      /exist|found|no such/i,
    )
  })

  it('the per-reference limit survives new conversations and spoofed headers', async () => {
    const ref = await booking('0123')
    for (let i = 0; i < 5; i++) {
      expect(
        (
          await cancel(
            ref,
            '9999',
            new Headers({ 'x-forwarded-for': `10.9.0.${i}` }),
          )
        ).status,
      ).toBe('not_authorized')
    }
    expect(await cancel(ref, '0123')).toEqual({ status: 'too_many_attempts' })
    const row = await h.db.asOwner<{ status: string }>(
      'select status::text from tidewell.bookings where reference = $1',
      [ref],
    )
    expect(row.rows[0]!.status).toBe('requested')
  })

  it('rejects conversation IDs the server did not issue, before any attempt', async () => {
    const start = h.db.calls.length
    await expect(
      cancelBookingAsCustomer(
        { reference: 'BK-1001', phoneLast4: '0000', reason: 'x' },
        { headers: noHeaders, conversationId: crypto.randomUUID() },
      ),
    ).rejects.toBeInstanceOf(InvalidConversationError)
    expect(
      h.db.calls.slice(start).some((c) => c.name === 'cancel_booking_customer'),
    ).toBe(false)
  })

  it('fails closed when the database is unavailable', async () => {
    const conversationId = await startConversation()
    h.db.setFailing(true)
    await expect(
      cancelBookingAsCustomer(
        { reference: 'BK-1001', phoneLast4: '0000', reason: 'x' },
        { headers: noHeaders, conversationId },
      ),
    ).rejects.toThrow()
  })
})
