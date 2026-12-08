import { travelFee } from './pricing'

/**
 * Service areas, from docs/company/service-areas.md (5 Jan 2026).
 * The 2023 blog post announcing a "Zone C" for Dunmore and Ashby is
 * superseded: those areas are no longer served since 1 Jan 2026.
 */
export type Zone = 'A' | 'B'

const ZONES: Record<string, Zone> = {
  'harlow bay central': 'A',
  eastgate: 'A',
  'marlow heights': 'A',
  pinecrest: 'B',
  'old harbor': 'B',
  fenwick: 'B',
}

const NO_LONGER_SERVED = ['dunmore', 'ashby']

const CANONICAL: Record<string, string> = {
  'harlow bay central': 'Harlow Bay Central',
  eastgate: 'Eastgate',
  'marlow heights': 'Marlow Heights',
  pinecrest: 'Pinecrest',
  'old harbor': 'Old Harbor',
  fenwick: 'Fenwick',
  dunmore: 'Dunmore',
  ashby: 'Ashby',
}

export type AreaLookup =
  | { status: 'served'; neighbourhood: string; zone: Zone }
  | { status: 'not_served'; neighbourhood: string; reason: 'discontinued' }
  | { status: 'unknown'; neighbourhood: string }

const key = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

export function lookupNeighbourhood(input: string): AreaLookup {
  const k = key(input)
  const zone = ZONES[k]
  if (zone) return { status: 'served', neighbourhood: CANONICAL[k]!, zone }
  if (NO_LONGER_SERVED.includes(k)) {
    return {
      status: 'not_served',
      neighbourhood: CANONICAL[k]!,
      reason: 'discontinued',
    }
  }
  return { status: 'unknown', neighbourhood: input.trim() }
}

/** Addresses in the order export end with ", <neighbourhood>". */
export function neighbourhoodFromAddress(address: string): string | null {
  const parts = address.split(',')
  if (parts.length < 2) return null
  const last = parts.at(-1)!.trim()
  return last.length > 0 ? last : null
}

export const SERVED_NEIGHBOURHOODS = Object.keys(ZONES).map((k) => ({
  neighbourhood: CANONICAL[k]!,
  zone: ZONES[k]!,
}))

export type AreaCheck =
  | { status: 'served'; neighbourhood: string; zone: Zone; travelFee: number }
  | {
      status: 'not_served'
      neighbourhood: string
      reason: 'discontinued' | 'not_listed'
    }

/**
 * Is a neighbourhood served, and at what travel fee? Anything not listed in
 * zone A or B is not served (service-areas.md).
 */
export function checkServiceArea(neighbourhood: string): AreaCheck {
  const area = lookupNeighbourhood(neighbourhood)
  if (area.status === 'served') {
    return { ...area, travelFee: travelFee(area.zone) }
  }
  return {
    status: 'not_served',
    neighbourhood: area.neighbourhood,
    reason: area.status === 'not_served' ? 'discontinued' : 'not_listed',
  }
}
