import { APPLIANCE_TYPES, type ApplianceType } from './technicians'

const ALIASES: Record<string, ApplianceType> = {
  dryer: 'tumble dryer',
  'electric dryer': 'tumble dryer',
  fridge: 'refrigerator',
  washer: 'washing machine',
}

/**
 * Maps an appliance label from the order export to a serviced type.
 * Returns null for anything unrecognised rather than guessing.
 * (Gas appliances and brand rules are booking concerns: Milestone 3.)
 */
export function normalizeApplianceType(raw: string): ApplianceType | null {
  const k = raw.trim().replace(/\s+/g, ' ').toLowerCase()
  if ((APPLIANCE_TYPES as readonly string[]).includes(k)) {
    return k as ApplianceType
  }
  return ALIASES[k] ?? null
}
