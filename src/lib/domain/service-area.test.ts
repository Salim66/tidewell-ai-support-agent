import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PRICES, TYPICAL_REPAIRS } from './pricing'
import { checkServiceArea } from './service-area'

describe('checkServiceArea', () => {
  it.each([
    ['Eastgate', 'A', 0],
    ['Harlow Bay Central', 'A', 0],
    ['Marlow Heights', 'A', 0],
    ['Pinecrest', 'B', 25],
    ['  old   HARBOR ', 'B', 25],
    ['Fenwick', 'B', 25],
  ] as const)('%s is zone %s, travel fee $%s', (hood, zone, fee) => {
    expect(checkServiceArea(hood)).toMatchObject({
      status: 'served',
      zone,
      travelFee: fee,
    })
  })

  it('Dunmore and Ashby are no longer served', () => {
    expect(checkServiceArea('Dunmore')).toEqual({
      status: 'not_served',
      neighbourhood: 'Dunmore',
      reason: 'discontinued',
    })
    expect(checkServiceArea('ashby')).toMatchObject({ reason: 'discontinued' })
  })

  it('anything not listed is not served', () => {
    expect(checkServiceArea('Springfield')).toMatchObject({
      status: 'not_served',
      reason: 'not_listed',
    })
  })
})

describe('prices in code match knowledge.md', () => {
  const k = readFileSync(
    join(__dirname, '../../../data/knowledge/knowledge.md'),
    'utf8',
  )
  it('fees', () => {
    expect(k).toContain(`| Diagnostic visit | $${PRICES.diagnosticVisit} |`)
    expect(k).toContain(`| Labour, per hour | $${PRICES.labourPerHour} |`)
    expect(k).toContain(`| Travel fee, Zone A | $${PRICES.travelFee.A} |`)
    expect(k).toContain(`| Travel fee, Zone B | $${PRICES.travelFee.B} |`)
    expect(k).toContain(
      `| Same-day visit surcharge | $${PRICES.sameDaySurcharge} |`,
    )
    expect(k).toContain(
      `| Late cancellation fee | $${PRICES.lateCancellationFee} |`,
    )
  })
  it.each(TYPICAL_REPAIRS)('typical range: $repair', (r) => {
    expect(k).toContain(`| ${r.repair} | $${r.min} to $${r.max} |`)
  })
})
