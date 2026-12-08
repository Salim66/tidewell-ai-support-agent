import { describe, expect, it } from 'vitest'
import {
  checkAppliance,
  isExcludedBrand,
  normalizeApplianceType,
} from './appliances'

describe('checkAppliance', () => {
  it.each([
    [
      { category: 'washing machine', brand: 'Bosch' },
      { status: 'ok', type: 'washing machine' },
    ],
    [
      { category: 'refrigerator', brand: 'LG' },
      { status: 'ok', type: 'refrigerator' },
    ],
    [
      { category: 'dryer', brand: 'Miele', powerSource: 'electric' },
      { status: 'ok', type: 'tumble dryer' },
    ],
    [
      { category: 'oven', brand: 'Bosch', powerSource: 'electric' },
      { status: 'ok', type: 'electric oven' },
    ],
    [
      { category: 'microwave', brand: 'Bosch', microwaveKind: 'built-in' },
      { status: 'ok', type: 'built-in microwave' },
    ],
  ] as const)('accepts %o', (req, expected) => {
    expect(checkAppliance(req)).toEqual(expected)
  })

  it.each([
    [{ category: 'oven', brand: 'Bosch', powerSource: 'gas' }, 'gas_appliance'],
    [
      { category: 'cooktop', brand: 'Bosch', powerSource: 'gas' },
      'gas_appliance',
    ],
    [
      { category: 'dryer', brand: 'Bosch', powerSource: 'gas' },
      'gas_appliance',
    ],
    [{ category: 'refrigerator', brand: 'Vellmar' }, 'brand_not_serviced'],
    [
      { category: 'oven', brand: 'OSTERBY Pro', powerSource: 'electric' },
      'brand_not_serviced',
    ],
    [
      { category: 'microwave', brand: 'LG', microwaveKind: 'countertop' },
      'small_appliance',
    ],
    [
      { category: 'dishwasher', brand: 'Bosch', commercial: true },
      'commercial_equipment',
    ],
    [{ category: 'other', brand: 'Sony' }, 'not_serviced'],
  ] as const)('refuses %o', (req, reason) => {
    expect(checkAppliance(req)).toEqual({ status: 'refused', reason })
  })

  it('asks instead of guessing gas or electric, built-in or countertop, or brand', () => {
    expect(checkAppliance({ category: 'oven', brand: 'Bosch' })).toEqual({
      status: 'needs_info',
      missing: 'power_source',
    })
    expect(
      checkAppliance({
        category: 'dryer',
        brand: 'Bosch',
        powerSource: 'unknown',
      }),
    ).toEqual({ status: 'needs_info', missing: 'power_source' })
    expect(checkAppliance({ category: 'microwave', brand: 'Bosch' })).toEqual({
      status: 'needs_info',
      missing: 'microwave_kind',
    })
    expect(checkAppliance({ category: 'freezer', brand: ' ' })).toEqual({
      status: 'needs_info',
      missing: 'brand',
    })
  })

  it('refuses gas even when the brand is still unknown', () => {
    expect(
      checkAppliance({ category: 'oven', brand: '', powerSource: 'gas' })
        .status,
    ).toBe('refused')
  })

  it('matches excluded brands loosely but not other brands', () => {
    expect(isExcludedBrand('vellmar')).toBe(true)
    expect(isExcludedBrand('Vell-mar')).toBe(true)
    expect(isExcludedBrand('Bosch')).toBe(false)
  })

  it('maps export labels', () => {
    expect(normalizeApplianceType('dryer')).toBe('tumble dryer')
    expect(normalizeApplianceType('Dishwasher')).toBe('dishwasher')
    expect(normalizeApplianceType('kettle')).toBeNull()
  })
})
