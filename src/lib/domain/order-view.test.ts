import { describe, expect, it } from 'vitest'
import { order } from '@/test/fixtures'
import { customerOrderView } from './order-view'

const TODAY = '2026-12-01'
const ALLOWED = [
  'orderId',
  'status',
  'statusText',
  'appliance',
  'fault',
  'visit',
  'visitNote',
  'amount',
  'paid',
  'officeCheckNeeded',
]

describe('customerOrderView', () => {
  it('exposes only whitelisted fields, never contact details or the technician', () => {
    const v = customerOrderView(
      { ...order(), dataIssues: ['zone_missing: x'] },
      TODAY,
    )
    expect(Object.keys(v).sort()).toEqual([...ALLOWED].sort())
    const text = JSON.stringify(v)
    for (const secret of [
      'Test Person',
      '555-0101',
      '0101',
      'example.test',
      'Example Lane',
      'Tom Alvarez',
      'zone_missing',
    ]) {
      expect(text).not.toContain(secret)
    }
  })

  it('shows an upcoming visit as a window, never an exact time', () => {
    expect(customerOrderView(order(), TODAY).visit).toEqual({
      date: '2026-12-03',
      window: 'morning',
      windowTime: '8:00 to 12:00',
    })
  })

  it('never gives a visit date while waiting for parts, even if one is stored', () => {
    const v = customerOrderView(order({ status: 'awaiting_parts' }), TODAY)
    expect(v.visit).toBeNull()
    expect(v.visitNote).toContain('3 to 7 business days')
  })

  it('does not present a past date as an upcoming visit', () => {
    const scheduled = customerOrderView(
      order({ scheduledDate: '2026-11-20' }),
      TODAY,
    )
    expect(scheduled.visit).toBeNull()
    const inProgress = customerOrderView(
      order({ status: 'in_progress', scheduledDate: '2026-11-24' }),
      TODAY,
    )
    expect(inProgress.visit).toBeNull()
    expect(inProgress.visitNote).toContain('no next visit date')
  })

  it('shows amount and payment only for completed orders', () => {
    const done = customerOrderView(
      order({
        status: 'completed',
        scheduledDate: '2026-11-18',
        totalAmount: 214,
        paid: true,
      }),
      TODAY,
    )
    expect(done).toMatchObject({
      amount: 214,
      paid: true,
      officeCheckNeeded: false,
    })
    expect(
      customerOrderView(order({ totalAmount: 99 }), TODAY).amount,
    ).toBeNull()
  })

  it('says the office must check when the record is incomplete or flagged', () => {
    expect(
      customerOrderView(
        order({ status: 'completed', totalAmount: null, paid: true }),
        TODAY,
      ).officeCheckNeeded,
    ).toBe(true)
    expect(
      customerOrderView(
        order({ status: 'completed', totalAmount: 200, paid: null }),
        TODAY,
      ).officeCheckNeeded,
    ).toBe(true)
    const flagged = customerOrderView(
      { ...order(), dataIssues: ['internal_note_flagged: x'] },
      TODAY,
    )
    expect(flagged.officeCheckNeeded).toBe(true)
  })
})
