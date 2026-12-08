import { describe, expect, it } from 'vitest'
import { nowAt } from '@/test/fixtures'
import type { Job } from './availability'
import { validateBooking, type BookingRequest } from './booking'

const request = (o: Partial<BookingRequest> = {}): BookingRequest => ({
  customerName: 'Test Person',
  phone: '202-555-0101',
  address: '1 Example Lane',
  neighbourhood: 'Pinecrest',
  appliance: { category: 'refrigerator', brand: 'LG' },
  fault: 'not cooling',
  date: '2026-12-02',
  window: 'morning',
  ...o,
})
const ctx = { now: nowAt('11:00'), jobs: [] as Job[] }
const codes = (r: ReturnType<typeof validateBooking>) =>
  r.ok ? [] : r.problems.map((p) => p.code)

describe('validateBooking', () => {
  it('accepts a complete, serviceable request and assigns a technician', () => {
    const r = validateBooking(request(), ctx)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.booking).toMatchObject({
      phone: '(202) 555-0101',
      phoneDigits: '2025550101',
      zone: 'B',
      applianceType: 'refrigerator',
      technician: 'Grace Lin',
      sameDay: false,
      fees: { diagnostic: 79, travel: 25, sameDaySurcharge: 0 },
    })
  })

  it('does not decide whether the booking is confirmed (open client question)', () => {
    const r = validateBooking(request(), ctx)
    expect(r.ok && Object.keys(r.booking)).not.toContain('status')
  })

  it('adds the same-day surcharge before 10:00', () => {
    const r = validateBooking(request({ date: '2026-12-01' }), {
      ...ctx,
      now: nowAt('09:15'),
    })
    expect(r.ok && r.booking.fees).toEqual({
      diagnostic: 79,
      travel: 25,
      sameDaySurcharge: 40,
    })
  })

  it('reports every problem at once', () => {
    const r = validateBooking(
      request({
        customerName: ' ',
        phone: '12345',
        neighbourhood: 'Dunmore',
        appliance: { category: 'oven', brand: 'Bosch', powerSource: 'gas' },
        fault: '',
        date: '2026-12-06',
      }),
      ctx,
    )
    expect(codes(r).sort()).toEqual(
      [
        'name_missing',
        'phone_invalid',
        'area_discontinued',
        'appliance_refused',
        'fault_missing',
        'sunday',
      ].sort(),
    )
  })

  it('refuses unlisted areas, excluded brands, closures and late same-day requests', () => {
    expect(
      codes(validateBooking(request({ neighbourhood: 'Springfield' }), ctx)),
    ).toEqual(['area_not_served'])
    expect(
      codes(
        validateBooking(
          request({
            appliance: { category: 'refrigerator', brand: 'Vellmar' },
          }),
          ctx,
        ),
      ),
    ).toEqual(['appliance_refused'])
    expect(
      codes(validateBooking(request({ date: '2026-12-25' }), ctx)),
    ).toEqual(['holiday_closure'])
    expect(
      codes(validateBooking(request({ date: '2026-12-01' }), ctx)),
    ).toEqual(['same_day_after_cutoff'])
    expect(
      codes(
        validateBooking(
          request({ date: '2026-12-05', window: 'evening' }),
          ctx,
        ),
      ),
    ).toEqual(['window_not_offered'])
    expect(codes(validateBooking(request({ date: '1 Dec' }), ctx))).toEqual([
      'date_invalid',
    ])
  })

  it('asks for missing appliance facts instead of booking', () => {
    const r = validateBooking(
      request({ appliance: { category: 'dryer', brand: 'Bosch' } }),
      ctx,
    )
    expect(r.ok).toBe(false)
    expect(!r.ok && r.problems).toEqual([
      { code: 'appliance_needs_info', detail: 'power_source' },
    ])
  })

  it('refuses when every eligible technician is full', () => {
    const full: Job[] = [1, 2].map(() => ({
      technician: 'Grace Lin',
      date: '2026-12-02',
      window: 'morning',
      zone: 'B',
      appliance: 'refrigerator',
    }))
    // Sam (Mon–Thu, all appliances) still has room on a Wednesday ...
    expect(validateBooking(request(), { ...ctx, jobs: full }).ok).toBe(true)
    // ... but on Saturday only Grace works with fridges.
    const sat = full.map((j) => ({ ...j, date: '2026-12-05' }))
    expect(
      codes(
        validateBooking(request({ date: '2026-12-05' }), { ...ctx, jobs: sat }),
      ),
    ).toEqual(['no_technician_available'])
  })

  it('does not quote fees for a warranty claim (the office confirms it)', () => {
    const r = validateBooking(request({ warrantyClaim: true }), ctx)
    expect(r.ok && r.booking).toMatchObject({ warrantyClaim: true, fees: null })
  })
})
