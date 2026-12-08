import { APPLIANCE_TYPES, type ApplianceType } from './technicians'

/**
 * What Tidewell repairs, from docs/company/appliances-we-service.md.
 *
 * The assistant collects structured facts (category, power source, brand)
 * and this code decides. Missing facts produce "needs_info" rather than a
 * guess: an "oven" may be gas, which Tidewell never repairs.
 */

const ALIASES: Record<string, ApplianceType> = {
  dryer: 'tumble dryer',
  'electric dryer': 'tumble dryer',
  fridge: 'refrigerator',
  washer: 'washing machine',
}

/**
 * Maps an appliance label from the order export to a serviced type.
 * Returns null for anything unrecognised rather than guessing.
 */
export function normalizeApplianceType(raw: string): ApplianceType | null {
  const k = raw.trim().replace(/\s+/g, ' ').toLowerCase()
  if ((APPLIANCE_TYPES as readonly string[]).includes(k)) {
    return k as ApplianceType
  }
  return ALIASES[k] ?? null
}

export type ApplianceCategory =
  | 'washing machine'
  | 'dryer'
  | 'dishwasher'
  | 'refrigerator'
  | 'freezer'
  | 'oven'
  | 'cooktop'
  | 'microwave'
  | 'other'

export interface ApplianceRequest {
  category: ApplianceCategory
  brand: string
  /** Needed for dryers, ovens and cooktops. */
  powerSource?: 'electric' | 'gas' | 'unknown'
  /** Needed for microwaves. */
  microwaveKind?: 'built-in' | 'countertop' | 'unknown'
  /** Restaurant or other commercial equipment. */
  commercial?: boolean
}

export type ApplianceRefusal =
  | 'gas_appliance'
  | 'commercial_equipment'
  | 'small_appliance'
  | 'brand_not_serviced'
  | 'not_serviced'

export type ApplianceCheck =
  | { status: 'ok'; type: ApplianceType }
  | { status: 'refused'; reason: ApplianceRefusal }
  | {
      status: 'needs_info'
      missing: 'power_source' | 'microwave_kind' | 'brand'
    }

/** Brands needing factory certification Tidewell does not have. */
export const EXCLUDED_BRANDS = ['Vellmar', 'Osterby'] as const

const brandKey = (b: string) => b.toLowerCase().replace(/[^a-z]/g, '')

export function isExcludedBrand(brand: string): boolean {
  const k = brandKey(brand)
  return EXCLUDED_BRANDS.some((b) => k.includes(brandKey(b)))
}

const GAS_POSSIBLE: Partial<Record<ApplianceCategory, ApplianceType>> = {
  dryer: 'tumble dryer',
  oven: 'electric oven',
  cooktop: 'electric cooktop',
}

const DIRECT: Partial<Record<ApplianceCategory, ApplianceType>> = {
  'washing machine': 'washing machine',
  dishwasher: 'dishwasher',
  refrigerator: 'refrigerator',
  freezer: 'freezer',
}

export function checkAppliance(req: ApplianceRequest): ApplianceCheck {
  // Hard refusals first, whatever else is known.
  if (req.commercial)
    return { status: 'refused', reason: 'commercial_equipment' }
  if (req.category === 'other')
    return { status: 'refused', reason: 'not_serviced' }
  if (req.powerSource === 'gas')
    return { status: 'refused', reason: 'gas_appliance' }
  if (req.category === 'microwave' && req.microwaveKind === 'countertop') {
    return { status: 'refused', reason: 'small_appliance' }
  }
  if (req.brand.trim() && isExcludedBrand(req.brand)) {
    return { status: 'refused', reason: 'brand_not_serviced' }
  }

  let type: ApplianceType | undefined = DIRECT[req.category]
  const gasPossible = GAS_POSSIBLE[req.category]
  if (gasPossible) {
    if (req.powerSource !== 'electric') {
      return { status: 'needs_info', missing: 'power_source' }
    }
    type = gasPossible
  }
  if (req.category === 'microwave') {
    if (req.microwaveKind !== 'built-in') {
      return { status: 'needs_info', missing: 'microwave_kind' }
    }
    type = 'built-in microwave'
  }
  if (!type) return { status: 'refused', reason: 'not_serviced' }
  if (!req.brand.trim()) return { status: 'needs_info', missing: 'brand' }
  return { status: 'ok', type }
}
