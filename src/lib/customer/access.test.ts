import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { order as fixtureOrder } from '@/test/fixtures'
import { createTestDatabase, type TestDatabase } from '@/test/pglite-supabase'
import { VERIFICATION_LIMITS, verifyCustomer } from '@/lib/domain/verification'

/* Customer verification against the REAL verify_order_access (proposal 0004). */

const h = vi.hoisted(() => ({ db: null as unknown as TestDatabase }))
vi.mock('@/lib/db/supabase', () => ({ getSupabase: () => h.db.client }))

const { verifyAndViewOrder, ACCESS_MESSAGES } = await import('./access')
const { startConversation, InvalidConversationError } =
  await import('./conversations')

const TODAY = '2026-12-01'
const noHeaders = new Headers()

// Synthetic orders (fictional 202-555-01xx numbers).
const ORDERS = [
  {
    order_id: 'TW-9001',
    phone: '(202) 555-0101',
    phone_last4: '0101',
    email: 'a@example.test',
    status: 'scheduled',
    scheduled_date: '2026-12-03',
    time_window: 'morning',
  },
  {
    order_id: 'TW-9002',
    phone: null,
    phone_last4: null,
    email: 'email.only@example.test',
    status: 'completed',
    scheduled_date: '2026-11-20',
    time_window: 'afternoon',
    total_amount: 214,
    paid: true,
  },
  {
    order_id: 'TW-9003',
    phone: '(202) 555-0103',
    phone_last4: '0103',
    email: null,
    status: 'awaiting_parts',
    scheduled_date: null,
    time_window: null,
  },
  {
    order_id: 'TW-9004',
    phone: '(202) 555-0104',
    phone_last4: '0104',
    email: null,
    status: 'scheduled',
    scheduled_date: '2026-12-04',
    time_window: 'evening',
  },
  {
    order_id: 'TW-9005',
    phone: '(202) 555-0105',
    phone_last4: '0105',
    email: null,
    status: 'scheduled',
    scheduled_date: '2026-12-04',
    time_window: 'morning',
  },
].map((o) => ({
  customer_name: 'Synthetic Person',
  address: '1 Example Lane, Eastgate',
  neighbourhood: 'Eastgate',
  zone: 'A',
  appliance: 'dishwasher',
  issue: 'not draining',
  technician: 'Tom Alvarez',
  updated_at: '2026-11-30',
  note: 'internal note that must never reach a customer',
  ...o,
}))

beforeAll(async () => {
  h.db = await createTestDatabase()
  await h.db.asOwner('select tidewell.sync_orders($1::jsonb)', [
    JSON.stringify(ORDERS),
  ])
}, 60_000)

beforeEach(async () => {
  h.db.setFailing(false)
  await h.db.asOwner('delete from tidewell.verification_attempts')
})

const verify = async (
  input: { orderId: string; phoneLast4?: string; email?: string },
  headers = noHeaders,
) =>
  verifyAndViewOrder(input, {
    headers,
    conversationId: await startConversation(),
    today: TODAY,
  })

describe('verifyAndViewOrder', () => {
  it('returns the customer view only after verification, without personal data', async () => {
    const start = h.db.calls.length
    const r = await verify({ orderId: ' tw-9001 ', phoneLast4: '0101' })
    expect(r.status).toBe('verified')
    if (r.status !== 'verified') return
    expect(r.order).toMatchObject({
      orderId: 'TW-9001',
      visit: { date: '2026-12-03', window: 'morning' },
    })
    const text = JSON.stringify(r.order)
    for (const secret of [
      'Synthetic Person',
      '555-0101',
      'example.test',
      'Example Lane',
      'Tom Alvarez',
      'internal note',
    ]) {
      expect(text).not.toContain(secret)
    }
    const used = h.db.calls.slice(start).map((c) => `${c.kind}:${c.name}`)
    expect(used.indexOf('rpc:verify_order_access')).toBeLessThan(
      used.indexOf('from:orders'),
    )
  })

  it('never reads the order when verification fails', async () => {
    const start = h.db.calls.length
    expect(await verify({ orderId: 'TW-9001', phoneLast4: '9999' })).toEqual({
      status: 'not_verified',
    })
    expect(h.db.calls.slice(start).some((c) => c.name === 'orders')).toBe(false)
  })

  it('answers identically for a wrong detail and an unknown order', async () => {
    const wrong = await verify({ orderId: 'TW-9001', phoneLast4: '9999' })
    const unknown = await verify({ orderId: 'TW-7777', phoneLast4: '0101' })
    expect(unknown).toEqual(wrong)
    expect(ACCESS_MESSAGES.not_verified).not.toMatch(/exist|found|no such/i)
  })

  it('uses the email only for orders without a phone', async () => {
    expect(
      (await verify({ orderId: 'TW-9002', email: ' Email.Only@EXAMPLE.test ' }))
        .status,
    ).toBe('verified')
    expect(
      (await verify({ orderId: 'TW-9001', email: 'a@example.test' })).status,
    ).toBe('not_verified')
  })

  it('never shows a visit date for an order waiting for parts', async () => {
    const r = await verify({ orderId: 'TW-9003', phoneLast4: '0103' })
    expect(r.status === 'verified' && r.order.visit).toBeNull()
  })

  it('the per-order limit survives new conversations and spoofed headers', async () => {
    for (let i = 0; i < VERIFICATION_LIMITS.perOrder.failures; i++) {
      const spoofed = new Headers({ 'x-forwarded-for': `10.0.0.${i}` })
      expect(
        (await verify({ orderId: 'TW-9004', phoneLast4: '9999' }, spoofed))
          .status,
      ).toBe('not_verified')
    }
    expect(await verify({ orderId: 'TW-9004', phoneLast4: '0104' })).toEqual({
      status: 'too_many_attempts',
    })
  })

  it('agrees with the reference rule in the domain layer', async () => {
    const cases = [
      { orderId: 'TW-9005', phoneLast4: '0105' },
      { orderId: 'TW-9005', phoneLast4: '01 05' },
      { orderId: 'TW-9005', phoneLast4: '105' },
      { orderId: 'TW-9005', email: 'a@example.test' },
    ]
    for (const c of cases) {
      await h.db.asOwner('delete from tidewell.verification_attempts')
      const db = (await verify(c)).status === 'verified'
      const ts = verifyCustomer(
        c,
        fixtureOrder({ orderId: 'TW-9005', phoneLast4: '0105', email: null }),
      ).verified
      expect(db, JSON.stringify(c)).toBe(ts)
    }
  })

  it('rejects conversation IDs the server did not issue', async () => {
    const start = h.db.calls.length
    await expect(
      verifyAndViewOrder(
        { orderId: 'TW-9001', phoneLast4: '0101' },
        {
          headers: noHeaders,
          conversationId: crypto.randomUUID(),
          today: TODAY,
        },
      ),
    ).rejects.toBeInstanceOf(InvalidConversationError)
    await expect(
      verifyAndViewOrder(
        { orderId: 'TW-9001', phoneLast4: '0101' },
        { headers: noHeaders, conversationId: 'abc', today: TODAY },
      ),
    ).rejects.toBeInstanceOf(InvalidConversationError)
    expect(
      h.db.calls.slice(start).some((c) => c.name === 'verify_order_access'),
    ).toBe(false)
  })

  it('fails closed when the database is unavailable', async () => {
    const conversationId = await startConversation()
    h.db.setFailing(true)
    await expect(
      verifyAndViewOrder(
        { orderId: 'TW-9001', phoneLast4: '0101' },
        { headers: noHeaders, conversationId, today: TODAY },
      ),
    ).rejects.toThrow()
  })

  it('the documented limits match the SQL that enforces them', () => {
    const sql = readFileSync(
      join(
        __dirname,
        '../../../supabase/proposals/0004_harden_staff_sessions_and_security_logs.sql',
      ),
      'utf8',
    )
    const fn = sql.slice(
      sql.indexOf('create function tidewell.verify_order_access'),
      sql.indexOf(
        '-- ============================================================ bookings',
      ),
    )
    const L = VERIFICATION_LIMITS
    expect(fn).toContain(
      `v_order_f >= ${L.perOrder.failures} or v_client_f >= ${L.perClient.failures} or v_conv_f >= ${L.perConversation}`,
    )
    expect(fn).toContain("interval '24 hours'")
    expect(fn).toContain("interval '1 hour'")
  })
})
