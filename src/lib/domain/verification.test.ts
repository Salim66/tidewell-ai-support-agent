import { describe, expect, it } from 'vitest'
import { order } from '@/test/fixtures'
import { orderIdForLookup, verifyCustomer } from './verification'

const withPhone = order()
const emailOnly = order({ orderId: 'TW-9002', phone: null, phoneLast4: null })

describe('verifyCustomer', () => {
  it('accepts the order ID with the last four phone digits', () => {
    expect(
      verifyCustomer({ orderId: 'TW-9001', phoneLast4: '0101' }, withPhone),
    ).toEqual({ verified: true, order: withPhone })
    expect(
      verifyCustomer({ orderId: ' tw-9001 ', phoneLast4: '01 01' }, withPhone)
        .verified,
    ).toBe(true)
  })

  it('gives the same answer for a wrong code and a missing order', () => {
    const wrong = verifyCustomer(
      { orderId: 'TW-9001', phoneLast4: '9999' },
      withPhone,
    )
    const missing = verifyCustomer(
      { orderId: 'TW-9999', phoneLast4: '0101' },
      null,
    )
    expect(wrong).toEqual({ verified: false })
    expect(missing).toEqual(wrong)
    expect(Object.keys(wrong)).toEqual(['verified'])
  })

  it('does not accept email when a phone number is on file', () => {
    expect(
      verifyCustomer(
        { orderId: 'TW-9001', email: 'test.person@example.test' },
        withPhone,
      ).verified,
    ).toBe(false)
  })

  it('uses the email only when the order has no phone number', () => {
    expect(
      verifyCustomer(
        { orderId: 'TW-9002', email: ' Test.Person@EXAMPLE.test ' },
        emailOnly,
      ).verified,
    ).toBe(true)
    expect(
      verifyCustomer(
        { orderId: 'TW-9002', email: 'someone@example.test' },
        emailOnly,
      ).verified,
    ).toBe(false)
    expect(
      verifyCustomer({ orderId: 'TW-9002', phoneLast4: '0101' }, emailOnly)
        .verified,
    ).toBe(false)
  })

  it('rejects partial or padded codes and a mismatched order', () => {
    expect(
      verifyCustomer({ orderId: 'TW-9001', phoneLast4: '101' }, withPhone)
        .verified,
    ).toBe(false)
    expect(
      verifyCustomer({ orderId: 'TW-9001', phoneLast4: '00101' }, withPhone)
        .verified,
    ).toBe(false)
    expect(
      verifyCustomer({ orderId: 'TW-9002', phoneLast4: '0101' }, withPhone)
        .verified,
    ).toBe(false)
  })

  it('normalises the ID used for the lookup', () => {
    expect(orderIdForLookup(' tw-1057')).toBe('TW-1057')
    expect(orderIdForLookup('1057')).toBeNull()
  })
})
