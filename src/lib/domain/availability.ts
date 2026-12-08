import type { Order, VisitWindow } from '@/types/order'
import { checkWindow, windowsOn } from './calendar'
import { addDays, weekdayOf, type BusinessNow, type IsoDate } from './clock'
import type { Zone } from './service-area'
import { TECHNICIANS, type ApplianceType, type Technician } from './technicians'

/**
 * Technician capacity, from docs/operations/booking-guide.md ("Each
 * technician takes up to two jobs per window") and the roster (zones,
 * appliances, working days).
 */
export const JOBS_PER_WINDOW = 2

/** A visit that occupies a technician slot. */
export interface Job {
  technician: string | null
  date: IsoDate
  window: VisitWindow
  zone: Zone | null
  appliance: string | null
}

/** Open orders (scheduled / in progress) with a visit date and window. */
export function jobsFromOrders(orders: Order[]): Job[] {
  return orders
    .filter(
      (o) =>
        (o.status === 'scheduled' || o.status === 'in_progress') &&
        o.scheduledDate !== null &&
        o.timeWindow !== null,
    )
    .map((o) => ({
      technician: o.technician,
      date: o.scheduledDate!,
      window: o.timeWindow!,
      zone: o.zone,
      appliance: o.appliance,
    }))
}

function canDo(
  t: Technician,
  zone: Zone,
  appliance: ApplianceType,
  date: IsoDate,
) {
  return (
    t.zones.includes(zone) &&
    t.appliances.includes(appliance) &&
    t.workingDays.includes(weekdayOf(date))
  )
}

/**
 * Free slots per eligible technician for one date and window.
 *
 * Jobs with no technician yet still need someone: each one takes a slot
 * from the eligible technician with the most free slots. This errs on the
 * side of offering fewer windows rather than overbooking.
 */
export function freeSlots(
  date: IsoDate,
  window: VisitWindow,
  zone: Zone,
  appliance: ApplianceType,
  jobs: Job[],
): Map<string, number> {
  const inWindow = jobs.filter((j) => j.date === date && j.window === window)
  const free = new Map<string, number>()
  for (const t of TECHNICIANS) {
    if (!canDo(t, zone, appliance, date)) continue
    const taken = inWindow.filter((j) => j.technician === t.name).length
    free.set(t.name, Math.max(0, JOBS_PER_WINDOW - taken))
  }
  for (const job of inWindow.filter((j) => j.technician === null)) {
    const candidates = [...free.keys()].filter((name) => {
      const t = TECHNICIANS.find((x) => x.name === name)!
      const jobZoneOk = job.zone === null || t.zones.includes(job.zone)
      const jobApplianceOk =
        job.appliance === null ||
        t.appliances.includes(job.appliance as ApplianceType)
      return jobZoneOk && jobApplianceOk
    })
    const busiestFirst = candidates.sort((a, b) => free.get(b)! - free.get(a)!)
    const target = busiestFirst[0]
    if (target && free.get(target)! > 0) free.set(target, free.get(target)! - 1)
  }
  for (const [name, n] of free) if (n === 0) free.delete(name)
  return free
}

/**
 * Picks who gets the visit: most free slots, then roster order (specialists
 * are listed before the all-rounder). An allocation choice, not a business
 * rule; the office can reassign.
 */
export function pickTechnician(free: Map<string, number>): string | null {
  let best: string | null = null
  for (const t of TECHNICIANS) {
    const n = free.get(t.name) ?? 0
    if (n > 0 && (best === null || n > free.get(best)!)) best = t.name
  }
  return best
}

export interface SlotOption {
  date: IsoDate
  window: VisitWindow
  sameDay: boolean
  technician: string
}

/**
 * Bookable windows from `from` for `days` calendar days, in date/window
 * order. The search length is a presentation choice, not a business rule.
 */
export function findAvailableSlots(input: {
  zone: Zone
  appliance: ApplianceType
  from: IsoDate
  days: number
  jobs: Job[]
  now: BusinessNow
  limit?: number
}): SlotOption[] {
  const out: SlotOption[] = []
  for (let i = 0; i < input.days; i++) {
    const date = addDays(input.from, i)
    for (const window of windowsOn(date)) {
      const check = checkWindow(date, window, input.now)
      if (!check.ok) continue
      const tech = pickTechnician(
        freeSlots(date, window, input.zone, input.appliance, input.jobs),
      )
      if (tech)
        out.push({ date, window, sameDay: check.sameDay, technician: tech })
      if (input.limit && out.length >= input.limit) return out
    }
  }
  return out
}
