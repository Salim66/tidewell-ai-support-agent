import { describe, expect, it } from 'vitest'
import type { CleanOrder, InternalNote } from '@/types/order'
import {
  buildSyncPayload,
  syncOrderRowSchema,
  validateOrder,
} from './seed-mapping'

function order(overrides: Partial<CleanOrder> = {}): CleanOrder {
  return {
    orderId: 'TW-9001',
    customerName: 'Synthetic Person',
    phone: '(202) 555-0101',
    phoneLast4: '0101',
    email: null,
    address: '1 Example Lane',
    neighbourhood: 'Eastgate',
    zone: 'A',
    appliance: 'dishwasher',
    issue: 'not draining',
    status: 'scheduled',
    technician: 'Tom Alvarez',
    scheduledDate: '2026-12-03',
    timeWindow: 'morning',
    totalAmount: null,
    paid: null,
    updatedAt: '2026-11-30',
    raw: { line: 2, row: {} },
    dataIssues: [],
    ...overrides,
  }
}

describe('validateOrder', () => {
  it('accepts a well-formed order', () => {
    expect(validateOrder(order())).toEqual([])
  })

  it.each([
    [{ orderId: 'tw-1' }, 'invalid order_id format'],
    [{ customerName: '  ' }, 'missing customer_name'],
    [{ address: '' }, 'missing address'],
    [{ updatedAt: '30/11/2026' }, 'invalid updated_at'],
    [{ scheduledDate: 'next week' }, 'invalid scheduled_date'],
    [
      { phone: null, phoneLast4: null, email: null },
      'could never be identity-verified',
    ],
    [
      { phone: null, phoneLast4: '0101' },
      'must both be present or both be absent',
    ],
    [{ totalAmount: -5 }, 'invalid total_amount'],
  ])('flags %o', (overrides, expectedSubstring) => {
    const reasons = validateOrder(order(overrides as Partial<CleanOrder>))
    expect(reasons.some((r) => r.includes(expectedSubstring))).toBe(true)
  })

  it('accepts an order verified by email instead of phone', () => {
    expect(
      validateOrder(
        order({ phone: null, phoneLast4: null, email: 'a@example.test' }),
      ),
    ).toEqual([])
  })
})

describe('buildSyncPayload', () => {
  it('maps a valid order to the exact sync_orders row shape', () => {
    const { valid, invalid } = buildSyncPayload([order()], [])
    expect(invalid).toEqual([])
    expect(valid).toHaveLength(1)
    expect(() => syncOrderRowSchema.parse(valid[0])).not.toThrow()
    expect(valid[0]).toMatchObject({
      order_id: 'TW-9001',
      scheduled_date: '2026-12-03',
      time_window: 'morning',
    })
  })

  it('attaches the matching internal note, and only that order', () => {
    const notes: InternalNote[] = [
      { orderId: 'TW-9001', note: 'Customer prefers mornings.', flags: [] },
    ]
    const { valid } = buildSyncPayload(
      [order(), order({ orderId: 'TW-9002' })],
      notes,
    )
    expect(valid.find((r) => r.order_id === 'TW-9001')!.note).toBe(
      'Customer prefers mornings.',
    )
    expect(valid.find((r) => r.order_id === 'TW-9002')!.note).toBeUndefined()
  })

  it('never silently discards an invalid record: it is reported with a reason', () => {
    const bad = order({ orderId: 'TW-9003', address: '' })
    const { valid, invalid } = buildSyncPayload([order(), bad], [])
    expect(valid.map((r) => r.order_id)).toEqual(['TW-9001'])
    expect(invalid).toEqual([
      { orderId: 'TW-9003', reasons: ['missing address'] },
    ])
  })

  it('reports a duplicate order_id instead of silently merging or overwriting', () => {
    const { valid, invalid } = buildSyncPayload([order(), order()], [])
    expect(valid).toHaveLength(1)
    expect(invalid).toEqual([
      {
        orderId: 'TW-9001',
        reasons: ['duplicate order_id within the input batch'],
      },
    ])
  })

  it('reports an internal note for an order_id not present in the batch', () => {
    const notes: InternalNote[] = [
      { orderId: 'TW-9999', note: 'orphan', flags: [] },
    ]
    const { invalid } = buildSyncPayload([order()], notes)
    expect(invalid).toEqual([
      {
        orderId: 'TW-9999',
        reasons: [
          'internal note references an order_id not present in this batch',
        ],
      },
    ])
  })

  it('every input record is accounted for exactly once (valid, invalid, or a reported duplicate)', () => {
    const orders = [
      order(),
      order({ orderId: 'TW-9002', address: '' }),
      order(),
    ]
    const { valid, invalid } = buildSyncPayload(orders, [])
    expect(valid.length + invalid.length).toBe(orders.length)
  })
})
