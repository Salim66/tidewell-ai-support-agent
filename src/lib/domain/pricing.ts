import type { Zone } from './service-area'

/**
 * Prices from docs/pricing/price-list-march-2026.md, which "replaces all
 * earlier price lists". A test checks these match data/knowledge/knowledge.md.
 * Amounts are whole US dollars.
 */
export const PRICES = {
  diagnosticVisit: 79,
  labourPerHour: 95,
  travelFee: { A: 0, B: 25 } satisfies Record<Zone, number>,
  sameDaySurcharge: 40,
  lateCancellationFee: 35,
} as const

export interface TypicalRange {
  repair: string
  min: number
  max: number
}

export const TYPICAL_REPAIRS: readonly TypicalRange[] = [
  { repair: 'Washing machine not draining', min: 140, max: 240 },
  { repair: 'Washing machine drum bearing', min: 280, max: 420 },
  { repair: 'Dryer not heating', min: 150, max: 260 },
  { repair: 'Dishwasher not draining', min: 120, max: 220 },
  { repair: 'Refrigerator not cooling', min: 180, max: 450 },
  { repair: 'Electric oven heating element', min: 160, max: 280 },
  { repair: 'Built-in microwave repair', min: 150, max: 300 },
]

export function travelFee(zone: Zone): number {
  return PRICES.travelFee[zone]
}
