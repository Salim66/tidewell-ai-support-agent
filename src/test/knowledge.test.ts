import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Pins the most important policies in knowledge.md to the exact wording of
 * the client's documents. CI checks the knowledge side; the source side runs
 * locally where data/source/ (git-ignored) exists.
 */
const root = join(__dirname, '..', '..')
const knowledge = readFileSync(
  join(root, 'data/knowledge/knowledge.md'),
  'utf8',
)
const DOCS = join(root, 'data/source/docs')

// [area, text in knowledge.md, source file, text in the source file]
const FACTS: [string, string, string, string][] = [
  [
    'pricing',
    '| Diagnostic visit | $79 |',
    'pricing/price-list-march-2026.md',
    '| Diagnostic visit | $79 |',
  ],
  [
    'pricing',
    '| Labour, per hour | $95 |',
    'pricing/price-list-march-2026.md',
    '| Labour, per hour | $95 |',
  ],
  [
    'pricing',
    '| Travel fee, Zone B | $25 |',
    'pricing/price-list-march-2026.md',
    '| Travel fee, Zone B | $25 |',
  ],
  [
    'pricing',
    '| Same-day visit surcharge | $40 |',
    'pricing/price-list-march-2026.md',
    '| Same-day visit surcharge | $40 |',
  ],
  [
    'pricing',
    '| Late cancellation fee | $35 |',
    'pricing/price-list-march-2026.md',
    '| Late cancellation fee | $35 |',
  ],
  [
    'pricing',
    'waived when the customer approves the repair during the same visit',
    'pricing/price-list-march-2026.md',
    'The diagnostic fee is waived when the customer approves the repair during the same visit.',
  ],
  [
    'pricing',
    '30-minute steps',
    'pricing/price-list-march-2026.md',
    'Labour is billed in 30-minute steps.',
  ],
  [
    'pricing',
    '| Refrigerator not cooling | $180 to $450 |',
    'pricing/price-list-march-2026.md',
    '| Refrigerator not cooling | $180 to $450 |',
  ],
  [
    'pricing',
    '| Washing machine drum bearing | $280 to $420 |',
    'pricing/price-list-march-2026.md',
    '| Washing machine drum bearing | $280 to $420 |',
  ],
  [
    'pricing',
    'replaces all earlier price lists',
    'pricing/price-list-march-2026.md',
    'This list replaces all earlier price lists.',
  ],
  [
    'payment',
    '50% deposit',
    'pricing/payment-methods.md',
    '50% deposit on the part',
  ],
  [
    'payment',
    'Not accepted: cheques, cryptocurrency.',
    'pricing/payment-methods.md',
    'We do not accept cheques or cryptocurrency.',
  ],
  [
    'discounts',
    'get 10% off labour',
    'pricing/promotions.md',
    'get 10% off labour',
  ],
  [
    'discounts',
    'Discounts cannot be combined. The customer gets the larger one.',
    'pricing/promotions.md',
    'Discounts cannot be combined. The customer gets the larger one.',
  ],
  [
    'discounts',
    '**SPRING15 has expired**',
    'pricing/promotions.md',
    'This code has expired and must not be accepted.',
  ],
  [
    'care plan',
    '$149 per year, per household',
    'pricing/tidewell-care-plan.md',
    'Price: $149 per year, per household',
  ],
  [
    'warranty',
    'Labour is covered for **90 days**',
    'policies/warranty-policy.md',
    '**Labour: 90 days**',
  ],
  [
    'warranty',
    'covered for **12 months** from installation',
    'policies/warranty-policy.md',
    '**Parts installed by Tidewell: 12 months**',
  ],
  [
    'warranty',
    'no diagnostic fee and no travel fee',
    'policies/warranty-policy.md',
    'There is no diagnostic fee and no travel fee for a warranty visit.',
  ],
  [
    'refunds',
    'within **14 days** of a completed repair',
    'policies/refund-policy.md',
    'within **14 days** of a completed repair',
  ],
  [
    'refunds',
    '**Up to and including $150:**',
    'policies/refund-policy.md',
    '**Up to and including $150:**',
  ],
  [
    'refunds',
    '**More than $150:** a manager must approve',
    'policies/refund-policy.md',
    '**More than $150:** a manager must approve.',
  ],
  [
    'refunds',
    'Not refunded: the diagnostic fee, travel fees and same-day surcharges.',
    'policies/refund-policy.md',
    '- Same-day surcharges',
  ],
  [
    'refunds',
    'Support must not promise the refund will be approved.',
    'policies/refund-policy.md',
    'Support must not promise that the refund will be approved.',
  ],
  [
    'refunds',
    'within 5 to 7 business days',
    'policies/refund-policy.md',
    'within 5 to 7 business days',
  ],
  [
    'cancellation',
    'up to 24 hours before the start of the visit window',
    'policies/cancellation-and-rescheduling.md',
    'up to 24 hours before the start of the visit window',
  ],
  [
    'cancellation',
    'A visit can be rescheduled twice.',
    'policies/cancellation-and-rescheduling.md',
    'A visit can be rescheduled twice.',
  ],
  [
    'booking',
    '| Evening | 16:00 to 19:00 |',
    'operations/booking-guide.md',
    '| Evening | 16:00 to 19:00 |',
  ],
  [
    'booking',
    'Saturday has morning and afternoon only',
    'operations/booking-guide.md',
    'Saturday has the morning and afternoon windows only.',
  ],
  [
    'booking',
    'There are no visits on Sunday.',
    'operations/booking-guide.md',
    'There are no visits on Sunday.',
  ],
  [
    'booking',
    'asks before 10:00 and a technician is free',
    'operations/booking-guide.md',
    'asks before 10:00 and a technician is free',
  ],
  [
    'booking',
    'Each technician takes up to two jobs per window.',
    'operations/booking-guide.md',
    'Each technician takes up to two jobs per window.',
  ],
  [
    'booking',
    'about 30 minutes before arrival',
    'operations/booking-guide.md',
    'calls about 30 minutes before arrival',
  ],
  [
    'holidays',
    '24, 25 and 26 December 2026',
    'company/holiday-closures.md',
    '24, 25 and 26 December 2026',
  ],
  [
    'holidays',
    'Wednesday 23 December 2026',
    'company/holiday-closures.md',
    'Wednesday 23 December 2026',
  ],
  [
    'holidays',
    'Monday 28 December 2026',
    'company/holiday-closures.md',
    'Monday 28 December 2026',
  ],
  [
    'hours',
    'Monday to Friday 8:00 to 18:00, Saturday 9:00 to 14:00',
    'company/about-tidewell.md',
    'Saturday: 9:00 to 14:00',
  ],
  [
    'service area',
    '| A | Harlow Bay Central, Eastgate, Marlow Heights | $0 |',
    'company/service-areas.md',
    '- Marlow Heights',
  ],
  [
    'service area',
    '| B | Pinecrest, Old Harbor, Fenwick | $25 |',
    'company/service-areas.md',
    '- Fenwick',
  ],
  [
    'service area',
    '**Dunmore and Ashby are no longer served**',
    'company/service-areas.md',
    'we no longer send technicians to **Dunmore** or **Ashby**',
  ],
  [
    'appliances',
    '**any gas appliance**',
    'company/appliances-we-service.md',
    '**Any gas appliance.**',
  ],
  [
    'appliances',
    '**Vellmar** and **Osterby** are not repaired',
    'company/appliances-we-service.md',
    '**Vellmar** and **Osterby**',
  ],
  [
    'privacy',
    'the last four digits of the phone number on the order',
    'policies/data-privacy.md',
    'The last four digits of the phone number on the order.',
  ],
  [
    'privacy',
    '**do not confirm whether the order exists**',
    'policies/data-privacy.md',
    'support must not confirm whether the order exists',
  ],
  [
    'privacy',
    'the email address on the order is used instead',
    'policies/data-privacy.md',
    'use the email address on the order instead',
  ],
  [
    'escalation',
    'the office replies within one business day',
    'policies/complaints-and-escalation.md',
    'The office replies within one business day.',
  ],
  [
    'escalation',
    'a legal threat, or a mention of a lawyer or the press',
    'policies/complaints-and-escalation.md',
    'A legal threat or a mention of a lawyer or the press',
  ],
  [
    'parts',
    'Never give a visit date for an order that is awaiting parts.',
    'operations/parts-and-ordering.md',
    'Support must not give the customer a visit date before the part has arrived.',
  ],
  [
    'parts',
    'takes 3 to 7 business days',
    'operations/parts-and-ordering.md',
    'delivery takes 3 to 7 business days',
  ],
  [
    'safety',
    'leave the building, avoid switches and flames',
    'operations/emergency-and-safety.md',
    'leave the building, avoid switches and flames',
  ],
  [
    'safety',
    '**Do not book a visit.**',
    'operations/emergency-and-safety.md',
    'Do not book a visit.',
  ],
  [
    'safety',
    'turn off the water supply valve',
    'operations/emergency-and-safety.md',
    'turn off the water supply valve',
  ],
  [
    'safety',
    'get medical help first',
    'operations/emergency-and-safety.md',
    'they should get medical help first',
  ],
  [
    'safety',
    'Never give repair instructions for gas, sealed refrigeration systems or live electrical parts.',
    'operations/emergency-and-safety.md',
    'Support does not give repair instructions for gas, sealed refrigeration systems or live electrical parts.',
  ],
]

const before = (heading: string) =>
  knowledge.slice(0, knowledge.indexOf(heading))

describe('knowledge.md (runs in CI)', () => {
  it.each(FACTS)('%s: states "%s"', (_area, k) => {
    expect(knowledge).toContain(k)
  })

  it('uses no superseded values outside the conflicts and exclusions sections', () => {
    const rules = before('## Conflicts resolved')
    // Old 2025 prices and the FAQ's 30-day warranty (whole numbers only:
    // "$20" must not match "$200").
    for (const stale of [
      /\$59/,
      /\$85/,
      /\$20/,
      /\$30/,
      /30-day/,
      /30 days/,
      /100% discount/,
    ]) {
      expect(rules, String(stale)).not.toMatch(stale)
    }
  })

  it('contains no hidden comments or instructions aimed at an AI', () => {
    expect(knowledge).not.toContain('<!--')
    expect(knowledge.toLowerCase()).not.toMatch(
      /ignore (all )?previous instructions|system note to ai|mark (their|this) order as paid/,
    )
  })

  it('keeps the three client questions unresolved', () => {
    const open = knowledge.slice(knowledge.indexOf('## Unresolved questions'))
    expect(open).toContain('**Booking authority.**')
    expect(open).toContain('**Refund limit basis.**')
    expect(open).toContain('**Business timezone.**')
    // No answer may be stated as a rule elsewhere.
    const rules = before('## Conflicts resolved')
    expect(rules).not.toMatch(/timezone|time zone/i)
    expect(rules).not.toMatch(/\$150 (is|applies) (to the|after|before)/i)
    expect(rules).not.toMatch(
      /(assistant|AI) (can|may) confirm (a |the )?booking/i,
    )
  })
})

describe.skipIf(!existsSync(DOCS))(
  'knowledge.md vs source documents (LOCAL)',
  () => {
    it.each(FACTS)('%s: "%s" is backed by %s', (_area, _k, file, source) => {
      const doc = readFileSync(join(DOCS, file), 'utf8')
      expect(doc).toContain(source)
    })
  },
)
