import type { Order } from '@/types/order'
import { normalizeOrderId } from './orders-clean'

/**
 * Identity check before anything about an order is shared or changed
 * (docs/policies/data-privacy.md):
 *   order ID + last four digits of the phone number on the order;
 *   if the order has no phone number, the email address on the order.
 *
 * Every failure returns the same result, so a caller cannot tell "no such
 * order" from "wrong digits" (the policy forbids confirming that an order
 * exists before verification).
 */

export interface VerificationInput {
  orderId: string
  phoneLast4?: string
  email?: string
}

export type VerificationResult =
  { verified: true; order: Order } | { verified: false }

const FAILED: VerificationResult = Object.freeze({ verified: false })

/**
 * Attempt limits. A security control, not a documented business rule
 * (four digits have only 10,000 combinations). ENFORCED BY THE DATABASE in
 * tidewell.verify_order_access (proposal 0004), which counts and records
 * every attempt atomically, keyed by the order ID typed and by the client.
 * The application never counts, resets or deletes attempts; these numbers
 * are documentation, and a test checks they match the SQL.
 */
export const VERIFICATION_LIMITS = {
  perConversation: 3,
  perOrder: { failures: 5, windowSeconds: 24 * 60 * 60 },
  perClient: { failures: 10, windowSeconds: 60 * 60 },
} as const

/** Compares without stopping at the first differing character. */
function sameText(a: string, b: string): boolean {
  let diff = a.length ^ b.length
  const n = Math.max(a.length, b.length)
  for (let i = 0; i < n; i++)
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  return diff === 0
}

/** The ID the caller should look up, or null if it cannot be an order ID. */
export function orderIdForLookup(raw: string): string | null {
  return normalizeOrderId(raw)
}

/**
 * The pure rule, kept as the reference model: verify_order_access in the
 * database implements the same comparison (tests check they agree).
 * `order` is the result of looking up orderIdForLookup(input.orderId), or
 * null when there is no such order.
 */
export function verifyCustomer(
  input: VerificationInput,
  order: Order | null,
): VerificationResult {
  const id = normalizeOrderId(input.orderId)
  if (!id || !order || order.orderId !== id) return FAILED

  if (order.phoneLast4) {
    // Phone on file: only the last four digits are accepted.
    const digits = (input.phoneLast4 ?? '').replace(/\D/g, '')
    if (digits.length !== 4) return FAILED
    return sameText(digits, order.phoneLast4)
      ? { verified: true, order }
      : FAILED
  }

  if (order.email) {
    const email = (input.email ?? '').trim().toLowerCase()
    if (!email) return FAILED
    return sameText(email, order.email.toLowerCase())
      ? { verified: true, order }
      : FAILED
  }

  return FAILED
}
