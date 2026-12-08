import { describe, expect, it } from 'vitest'
import { order } from '@/test/fixtures'
import { warrantyStatus } from './warranty'

const done = (date: string) =>
  order({
    status: 'completed',
    scheduledDate: date,
    updatedAt: date,
    totalAmount: 100,
    paid: true,
  })

describe('warrantyStatus', () => {
  it('labour and parts for 90 days after completion', () => {
    expect(warrantyStatus(done('2026-09-02'), '2026-12-01')).toEqual({
      status: 'labour_and_parts',
      completed: '2026-09-02',
      labourUntil: '2026-12-01',
      partsUntil: '2027-09-02',
    })
  })

  it('parts only from day 91 to 12 months', () => {
    expect(warrantyStatus(done('2026-09-01'), '2026-12-01')).toMatchObject({
      status: 'parts_only',
      partsUntil: '2027-09-01',
    })
  })

  it('expired after 12 months', () => {
    expect(warrantyStatus(done('2025-11-30'), '2026-12-01').status).toBe(
      'expired',
    )
  })

  it('handles 29 February', () => {
    expect(warrantyStatus(done('2028-02-29'), '2028-03-01')).toMatchObject({
      partsUntil: '2029-02-28',
    })
  })

  it('does not apply to unfinished orders', () => {
    expect(warrantyStatus(order(), '2026-12-01')).toEqual({
      status: 'not_completed',
    })
  })
})
