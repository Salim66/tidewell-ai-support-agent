import { describe, expect, it } from 'vitest'
import { nowAt, order } from '@/test/fixtures'
import {
  findAvailableSlots,
  freeSlots,
  jobsFromOrders,
  pickTechnician,
  type Job,
} from './availability'

const job = (j: Partial<Job>): Job => ({
  technician: 'Tom Alvarez',
  date: '2026-12-02',
  window: 'morning',
  zone: 'A',
  appliance: 'dishwasher',
  ...j,
})

describe('freeSlots', () => {
  it('lists technicians by zone, appliance and working day', () => {
    // Wednesday, zone A dishwasher: Tom (Mon–Fri, A) and Sam (Mon–Thu, A/B).
    expect(
      Object.fromEntries(
        freeSlots('2026-12-02', 'morning', 'A', 'dishwasher', []),
      ),
    ).toEqual({
      'Tom Alvarez': 2,
      'Sam Okafor': 2,
    })
    // Zone B: Tom covers zone A only.
    expect([
      ...freeSlots('2026-12-02', 'morning', 'B', 'dishwasher', []).keys(),
    ]).toEqual(['Sam Okafor'])
    // Saturday fridge: Grace only (Sam works Mon–Thu).
    expect([
      ...freeSlots('2026-12-05', 'morning', 'B', 'refrigerator', []).keys(),
    ]).toEqual(['Grace Lin'])
  })

  it('has nobody for a zone B dishwasher on Friday (a real roster gap)', () => {
    expect(freeSlots('2026-12-04', 'morning', 'B', 'dishwasher', []).size).toBe(
      0,
    )
  })

  it('counts every job a technician has in that window, in any zone', () => {
    const jobs = [job({}), job({ zone: 'B', appliance: 'washing machine' })]
    expect(
      freeSlots('2026-12-02', 'morning', 'A', 'dishwasher', jobs).has(
        'Tom Alvarez',
      ),
    ).toBe(false)
    expect(
      freeSlots('2026-12-02', 'afternoon', 'A', 'dishwasher', jobs).get(
        'Tom Alvarez',
      ),
    ).toBe(2)
  })

  it('makes an unassigned job take a slot from someone who could do it', () => {
    const jobs = [job({ technician: 'Tom Alvarez' }), job({ technician: null })]
    // Tom has 1 left, Sam 2; the unassigned job takes one of Sam's.
    expect(
      Object.fromEntries(
        freeSlots('2026-12-02', 'morning', 'A', 'dishwasher', jobs),
      ),
    ).toEqual({
      'Tom Alvarez': 1,
      'Sam Okafor': 1,
    })
  })
})

describe('pickTechnician', () => {
  it('prefers more free slots, then roster order', () => {
    expect(
      pickTechnician(
        new Map([
          ['Sam Okafor', 2],
          ['Tom Alvarez', 1],
        ]),
      ),
    ).toBe('Sam Okafor')
    expect(
      pickTechnician(
        new Map([
          ['Sam Okafor', 2],
          ['Tom Alvarez', 2],
        ]),
      ),
    ).toBe('Tom Alvarez')
    expect(pickTechnician(new Map())).toBeNull()
  })
})

describe('jobsFromOrders', () => {
  it('keeps only open orders with a visit date and window', () => {
    const jobs = jobsFromOrders([
      order(),
      order({ orderId: 'TW-9002', status: 'completed' }),
      order({
        orderId: 'TW-9003',
        status: 'awaiting_parts',
        scheduledDate: null,
        timeWindow: null,
      }),
      order({ orderId: 'TW-9004', status: 'in_progress', technician: null }),
    ])
    expect(jobs).toHaveLength(2)
    expect(jobs[1]!.technician).toBeNull()
  })
})

describe('findAvailableSlots', () => {
  it('skips today after 10:00, Sundays and Saturday evenings', () => {
    const slots = findAvailableSlots({
      zone: 'B',
      appliance: 'refrigerator',
      from: '2026-12-01',
      days: 7,
      jobs: [],
      now: nowAt('11:00'),
    })
    const dates = new Set(slots.map((s) => s.date))
    expect(dates.has('2026-12-01')).toBe(false)
    expect(dates.has('2026-12-06')).toBe(false)
    expect(
      slots.some((s) => s.date === '2026-12-05' && s.window === 'evening'),
    ).toBe(false)
    expect(slots.every((s) => !s.sameDay)).toBe(true)
  })

  it('offers today, marked same-day, before 10:00', () => {
    const [first] = findAvailableSlots({
      zone: 'A',
      appliance: 'washing machine',
      from: '2026-12-01',
      days: 1,
      jobs: [],
      now: nowAt('09:30'),
      limit: 1,
    })
    expect(first).toEqual({
      date: '2026-12-01',
      window: 'morning',
      sameDay: true,
      technician: 'Tom Alvarez',
    })
  })

  it('never offers the December closures', () => {
    const slots = findAvailableSlots({
      zone: 'A',
      appliance: 'refrigerator',
      from: '2026-12-23',
      days: 6,
      jobs: [],
      now: nowAt('09:00', '2026-12-22'),
    })
    expect([...new Set(slots.map((s) => s.date))]).toEqual([
      '2026-12-23',
      '2026-12-28',
    ])
  })
})
