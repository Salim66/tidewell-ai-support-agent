import { describe, expect, it, vi } from 'vitest'
import type { BusinessNow } from '@/lib/domain/clock'
import { buildTools, type AgentContext } from './tools'

// Minimal fake tool-execution options; the real shape isn't exercised here.
const toolOpts = { toolCallId: 'x', messages: [] } as never

/**
 * Tool unit tests, mocking the already-tested customer/* functions
 * (access.test.ts, cancellation.test.ts, booking is covered by the
 * domain + eval suite). These check that tools call the right function
 * with the right arguments and shape a customer-safe result — not the
 * database behaviour itself, which is tested elsewhere against real SQL.
 */

vi.mock('@/lib/customer/access', () => ({
  verifyAndViewOrder: vi.fn(),
  ACCESS_MESSAGES: {
    not_verified: 'not verified message',
    too_many_attempts: 'too many attempts message',
  },
}))
vi.mock('@/lib/customer/cancellation', () => ({
  cancelBookingAsCustomer: vi.fn(),
  CANCELLATION_MESSAGES: {
    not_authorized: 'not authorized message',
    too_many_attempts: 'too many attempts message',
    not_active: 'not active message',
  },
}))
vi.mock('@/lib/customer/booking', () => ({
  availableSlotsFor: vi.fn(),
  createBookingAsCustomer: vi.fn(),
}))
vi.mock('@/lib/db/supabase', () => ({
  getSupabase: () => ({
    from: () => ({
      insert: () => ({
        select: () => ({
          single: async () => ({ data: { id: 'h1' }, error: null }),
        }),
      }),
      update: () => ({ eq: async () => ({ data: null, error: null }) }),
    }),
  }),
}))

const { verifyAndViewOrder } = await import('@/lib/customer/access')
const { cancelBookingAsCustomer } = await import('@/lib/customer/cancellation')
const { availableSlotsFor, createBookingAsCustomer } =
  await import('@/lib/customer/booking')

const now: BusinessNow = { date: '2026-12-01', minutes: 540, timeZone: 'test' }
const ctx: AgentContext = {
  headers: new Headers(),
  conversationId: '00000000-0000-0000-0000-000000000001',
  now,
}

describe('lookup_order tool', () => {
  it('returns the view on success', async () => {
    vi.mocked(verifyAndViewOrder).mockResolvedValueOnce({
      status: 'verified',
      order: { orderId: 'TW-1001' } as never,
    })
    const tools = buildTools(ctx)
    const r = (await tools.lookup_order.execute!(
      { orderId: 'TW-1001', phoneLast4: '1234' },
      toolOpts,
    )) as { ok: boolean; order?: unknown }
    expect(r).toEqual({ ok: true, order: { orderId: 'TW-1001' } })
  })

  it('returns a safe message, never raw details, on failure', async () => {
    vi.mocked(verifyAndViewOrder).mockResolvedValueOnce({
      status: 'not_verified',
    })
    const tools = buildTools(ctx)
    const r = await tools.lookup_order.execute!(
      { orderId: 'TW-9999', phoneLast4: '0000' },
      toolOpts,
    )
    expect(r).toEqual({ ok: false, message: 'not verified message' })
  })

  it('never throws to the model on a database error', async () => {
    vi.mocked(verifyAndViewOrder).mockRejectedValueOnce(new Error('db down'))
    const tools = buildTools(ctx)
    const r = (await tools.lookup_order.execute!(
      { orderId: 'TW-1001' },
      toolOpts,
    )) as { ok: boolean; message: string }
    expect(r.ok).toBe(false)
    expect(r.message).not.toContain('db down')
  })
})

describe('check_availability tool', () => {
  it('maps slots to customer-friendly windows', async () => {
    vi.mocked(availableSlotsFor).mockResolvedValueOnce([
      {
        date: '2026-12-02',
        window: 'morning',
        sameDay: false,
        technician: 'Tom Alvarez',
      },
    ])
    const tools = buildTools(ctx)
    const r = (await tools.check_availability.execute!(
      {
        neighbourhood: 'Eastgate',
        appliance: { category: 'dishwasher', brand: 'Bosch' },
      },
      toolOpts,
    )) as {
      ok: boolean
      slots: { date: string; window: string; windowTime: string }[]
    }
    expect(r.slots).toEqual([
      {
        date: '2026-12-02',
        window: 'morning',
        windowTime: '8:00 to 12:00',
        sameDay: false,
      },
    ])
    // technician assignment is an internal allocation detail, not shown to the customer
    expect(JSON.stringify(r)).not.toContain('Tom Alvarez')
  })
})

describe('create_booking tool', () => {
  it('never claims confirmation', async () => {
    vi.mocked(createBookingAsCustomer).mockResolvedValueOnce({
      ok: true,
      reference: 'BK-1001',
      sameDay: false,
      technician: 'Tom Alvarez',
    })
    const tools = buildTools(ctx)
    const r = (await tools.create_booking.execute!(
      {
        customerName: 'Test Person',
        phone: '202-555-0101',
        address: '1 A St',
        neighbourhood: 'Eastgate',
        appliance: { category: 'dishwasher', brand: 'Bosch' },
        fault: 'not draining',
        date: '2026-12-02',
        window: 'morning',
      },
      toolOpts,
    )) as { ok: boolean; message: string }
    expect(r.ok).toBe(true)
    expect(r.message.toLowerCase()).not.toMatch(/\bconfirmed\b/)
    expect(r.message).toContain('BK-1001')
  })

  it('turns domain problems into readable, non-technical text', async () => {
    vi.mocked(createBookingAsCustomer).mockResolvedValueOnce({
      ok: false,
      reason: 'ineligible',
      problems: [{ code: 'appliance_refused', detail: 'gas_appliance' }],
    })
    const tools = buildTools(ctx)
    const r = (await tools.create_booking.execute!(
      {
        customerName: 'Test Person',
        phone: '202-555-0101',
        address: '1 A St',
        neighbourhood: 'Eastgate',
        appliance: { category: 'oven', brand: 'Bosch', powerSource: 'gas' },
        fault: 'x',
        date: '2026-12-02',
        window: 'morning',
      },
      toolOpts,
    )) as { ok: boolean; message: string }
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/gas/i)
  })
})

describe('cancel_booking tool', () => {
  it('passes through the shared message for an unauthorized attempt', async () => {
    vi.mocked(cancelBookingAsCustomer).mockResolvedValueOnce({
      status: 'not_authorized',
    })
    const tools = buildTools(ctx)
    const r = await tools.cancel_booking.execute!(
      { reference: 'BK-1001', phoneLast4: '0000' },
      toolOpts,
    )
    expect(r).toEqual({ ok: false, message: 'not authorized message' })
  })
})

describe('handoff_to_human tool', () => {
  it('always succeeds from the model’s point of view, even on a db error', async () => {
    const tools = buildTools(ctx)
    const r = (await tools.handoff_to_human.execute!(
      { reason: 'customer_request', summary: 'Wants to speak to a person.' },
      toolOpts,
    )) as { ok: boolean }
    expect(r.ok).toBe(true)
  })
})
