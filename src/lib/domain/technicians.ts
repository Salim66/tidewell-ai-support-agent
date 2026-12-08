import type { Zone } from './service-area'

/**
 * Technician roster, from docs/internal/technician-roster.md (19 Oct 2026).
 *
 * Personal mobile numbers are deliberately NOT copied here: the roster
 * says never to share them, and the app has no use for them. Customers who
 * need a technician call the office on (555) 010-0100.
 */

export type ApplianceType =
  | 'washing machine'
  | 'tumble dryer'
  | 'dishwasher'
  | 'refrigerator'
  | 'freezer'
  | 'electric oven'
  | 'electric cooktop'
  | 'built-in microwave'

export const APPLIANCE_TYPES: readonly ApplianceType[] = [
  'washing machine',
  'tumble dryer',
  'dishwasher',
  'refrigerator',
  'freezer',
  'electric oven',
  'electric cooktop',
  'built-in microwave',
]

export interface Technician {
  name: string
  zones: readonly Zone[]
  appliances: readonly ApplianceType[]
  /** 0 = Sunday … 6 = Saturday */
  workingDays: readonly number[]
}

export const TECHNICIANS: readonly Technician[] = [
  {
    name: 'Tom Alvarez',
    zones: ['A'],
    appliances: ['washing machine', 'tumble dryer', 'dishwasher'],
    workingDays: [1, 2, 3, 4, 5],
  },
  {
    name: 'Grace Lin',
    zones: ['A', 'B'],
    appliances: ['refrigerator', 'freezer'],
    workingDays: [1, 2, 3, 4, 5, 6],
  },
  {
    name: 'Dev Patel',
    zones: ['A', 'B'],
    appliances: ['electric oven', 'electric cooktop', 'built-in microwave'],
    workingDays: [2, 3, 4, 5, 6],
  },
  {
    name: 'Sam Okafor',
    zones: ['A', 'B'],
    appliances: APPLIANCE_TYPES,
    workingDays: [1, 2, 3, 4],
  },
]

export function findTechnician(name: string): Technician | undefined {
  return TECHNICIANS.find((t) => t.name === name)
}

/**
 * Resolves names as written in the order export: full name, first name
 * only ("Dev"), or first name plus surname initial ("Tom A."). Returns null
 * unless exactly one technician matches, so an ambiguous short name is
 * never guessed.
 */
export function resolveTechnicianName(raw: string): string | null {
  const cleaned = raw.trim().replace(/\s+/g, ' ').toLowerCase()
  if (!cleaned) return null
  const exact = TECHNICIANS.find((t) => t.name.toLowerCase() === cleaned)
  if (exact) return exact.name

  const [first, second] = cleaned.replace(/\./g, '').split(' ')
  const matches = TECHNICIANS.filter((t) => {
    const [tFirst, tLast] = t.name.toLowerCase().split(' ')
    if (tFirst !== first) return false
    return (
      second === undefined || (second.length === 1 && tLast?.startsWith(second))
    )
  })
  return matches.length === 1 ? matches[0]!.name : null
}
