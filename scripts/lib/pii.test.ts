import { describe, expect, it } from 'vitest'
import { buildPiiIndex, findPii } from './pii'

const index = buildPiiIndex(
  [
    {
      customer_name: '  Test   Person',
      phone: '+1 202 555 0101',
      email: 'Test.Person@example.test',
      address: '1 Example Lane, Eastgate',
    },
  ],
  ['(202) 555-0199'],
)

describe('findPii', () => {
  it('finds names, emails, streets and phones in any layout', () => {
    expect(findPii('Customer TEST PERSON called', index)).toContain(
      'customer name',
    )
    expect(findPii('mail test.person@example.test', index)).toContain(
      'customer email',
    )
    expect(findPii('lives at 1 Example Lane', index)).toContain(
      'customer street address',
    )
    expect(findPii('call 202.555.0101', index)).toContain('phone number')
    expect(findPii('tech (202) 555-0199', index)).toContain('phone number')
  })

  it('ignores order IDs, neighbourhoods and unrelated numbers', () => {
    expect(
      findPii('TW-1017 in Eastgate, office (555) 010-0100', index),
    ).toEqual([])
  })
})
