import type { Order } from '@/types/order'
import type { BusinessNow } from '@/lib/domain/clock'

/** Synthetic order: fictional 202-555-01xx number, invented name/address. */
export function order(overrides: Partial<Order> = {}): Order {
  return {
    orderId: 'TW-9001',
    customerName: 'Test Person',
    phone: '(202) 555-0101',
    phoneLast4: '0101',
    email: 'test.person@example.test',
    address: '1 Example Lane, Eastgate',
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
    updatedAt: '2026-11-28',
    ...overrides,
  }
}

/** 1 Dec 2026 (a Tuesday) at the given local time. */
export function nowAt(hhmm: string, date = '2026-12-01'): BusinessNow {
  const [h, m] = hhmm.split(':').map(Number) as [number, number]
  return { date, minutes: h * 60 + m, timeZone: 'test' }
}
