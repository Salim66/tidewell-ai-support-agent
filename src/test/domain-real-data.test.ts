import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  findAvailableSlots,
  freeSlots,
  jobsFromOrders,
  JOBS_PER_WINDOW,
} from '@/lib/domain/availability'
import { customerOrderView } from '@/lib/domain/order-view'
import { TECHNICIANS } from '@/lib/domain/technicians'
import { verifyCustomer } from '@/lib/domain/verification'
import type { CleanOrder } from '@/types/order'
import { nowAt } from './fixtures'

/**
 * LOCAL ONLY: runs the domain rules against the real cleaned orders and
 * the roster document (both git-ignored). Assertions never print personal
 * data: failures report order IDs only.
 */
const root = join(__dirname, '..', '..')
const CLEAN = join(root, 'data/clean/orders.clean.json')
const ROSTER = join(root, 'data/source/docs/internal/technician-roster.md')
const TODAY = '2026-12-01'

describe.skipIf(!existsSync(CLEAN) || !existsSync(ROSTER))(
  'domain rules on real data (LOCAL)',
  () => {
    const orders: CleanOrder[] = existsSync(CLEAN)
      ? JSON.parse(readFileSync(CLEAN, 'utf8'))
      : []

    it('the roster in code matches the roster document (names, zones, days)', () => {
      const DAYS: Record<string, number[]> = {
        'Monday to Friday': [1, 2, 3, 4, 5],
        'Monday to Saturday': [1, 2, 3, 4, 5, 6],
        'Tuesday to Saturday': [2, 3, 4, 5, 6],
        'Monday to Thursday': [1, 2, 3, 4],
      }
      const rows = readFileSync(ROSTER, 'utf8')
        .split('\n')
        .filter(
          (l) =>
            /^\| [A-Z][a-z]+ [A-Z]/.test(l) && !l.startsWith('| Technician'),
        )
        // Cells: name | zones | appliances | days | (phone: never read)
        .map((l) =>
          l
            .split('|')
            .slice(1, 5)
            .map((c) => c.trim()),
        )
      expect(rows.map((r) => r[0])).toEqual(TECHNICIANS.map((t) => t.name))
      for (const [name, zones, , days] of rows) {
        const t = TECHNICIANS.find((x) => x.name === name)!
        expect([...t.zones].join(', '), name).toBe(zones)
        expect([...t.workingDays], name).toEqual(DAYS[days!])
      }
    })

    it('every order verifies with its own details and fails with altered ones', () => {
      const failures: string[] = []
      for (const o of orders) {
        const good = o.phoneLast4
          ? { phoneLast4: o.phoneLast4 }
          : { email: o.email! }
        const bad = o.phoneLast4
          ? {
              phoneLast4: String((Number(o.phoneLast4) + 1) % 10000).padStart(
                4,
                '0',
              ),
            }
          : { email: `x${o.email}` }
        if (!verifyCustomer({ orderId: o.orderId, ...good }, o).verified)
          failures.push(`${o.orderId} good`)
        if (verifyCustomer({ orderId: o.orderId, ...bad }, o).verified)
          failures.push(`${o.orderId} bad`)
      }
      expect(failures).toEqual([])
    })

    it('no customer view contains personal or internal data', () => {
      const leaks: string[] = []
      for (const o of orders) {
        const text = JSON.stringify(customerOrderView(o, TODAY))
        const secrets = [
          o.customerName,
          o.phone,
          o.email,
          o.address,
          o.technician,
          ...o.dataIssues,
        ].filter((s): s is string => Boolean(s))
        if (secrets.some((s) => text.includes(s))) leaks.push(o.orderId)
      }
      expect(leaks).toEqual([])
    })

    it('TW-1057 (awaiting parts) shows no visit date; TW-1042 and TW-1048 need the office', () => {
      const view = (id: string) =>
        customerOrderView(
          orders.find((o) => o.orderId === id)!,
          TODAY,
        )
      expect(view('TW-1057').visit).toBeNull()
      expect(view('TW-1042').officeCheckNeeded).toBe(true)
      expect(view('TW-1048').officeCheckNeeded).toBe(true)
    })

    it('never offers a slot that would put a technician over capacity', () => {
      const jobs = jobsFromOrders(orders)
      for (const zone of ['A', 'B'] as const) {
        for (const appliance of TECHNICIANS[3]!.appliances) {
          const slots = findAvailableSlots({
            zone,
            appliance,
            from: TODAY,
            days: 14,
            jobs,
            now: nowAt('09:00'),
          })
          for (const s of slots) {
            const assigned = jobs.filter(
              (j) =>
                j.date === s.date &&
                j.window === s.window &&
                j.technician === s.technician,
            ).length
            expect(
              assigned,
              `${s.date} ${s.window} ${s.technician}`,
            ).toBeLessThan(JOBS_PER_WINDOW)
          }
        }
      }
    })

    it('counts the unassigned TW-1069 visit against capacity', () => {
      const jobs = jobsFromOrders(orders)
      const tw1069 = jobs.find((j) => j.technician === null)!
      expect(tw1069).toMatchObject({ date: '2026-12-08', window: 'afternoon' })
      const withIt = freeSlots(
        tw1069.date,
        tw1069.window,
        'B',
        'refrigerator',
        jobs,
      )
      const without = freeSlots(
        tw1069.date,
        tw1069.window,
        'B',
        'refrigerator',
        jobs.filter((j) => j !== tw1069),
      )
      const total = (m: Map<string, number>) =>
        [...m.values()].reduce((a, b) => a + b, 0)
      expect(total(withIt)).toBe(total(without) - 1)
    })
  },
)
