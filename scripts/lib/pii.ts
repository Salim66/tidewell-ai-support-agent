import type { RawOrderRow } from '@/types/order'

/**
 * Personal data from the order export, used only to prove it does NOT
 * appear in reports, knowledge or committed files. Matching is done on
 * normalised text so formatting differences cannot hide a leak.
 */
export interface PiiIndex {
  names: string[]
  emails: string[]
  streets: string[]
  phoneDigits: string[]
}

const squash = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

export function buildPiiIndex(
  rows: RawOrderRow[],
  extraPhones: string[] = [],
): PiiIndex {
  const names = new Set<string>()
  const emails = new Set<string>()
  const streets = new Set<string>()
  const phones = new Set<string>()
  for (const r of rows) {
    if (r.customer_name?.trim()) names.add(squash(r.customer_name))
    if (r.email?.trim()) emails.add(squash(r.email))
    const street = r.address?.split(',')[0]
    if (street?.trim()) streets.add(squash(street))
    const digits = (r.phone ?? '').replace(/\D/g, '').slice(-10)
    if (digits.length === 10) phones.add(digits)
  }
  for (const p of extraPhones) phones.add(p.replace(/\D/g, '').slice(-10))
  return {
    names: [...names],
    emails: [...emails],
    streets: [...streets],
    phoneDigits: [...phones],
  }
}

/** Returns a description of each kind of personal data found in `text`. */
export function findPii(text: string, index: PiiIndex): string[] {
  const t = squash(text)
  const hits: string[] = []
  const word = (needle: string) =>
    new RegExp(
      `(?<![a-z0-9])${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`,
    ).test(t)
  for (const n of index.names) if (word(n)) hits.push('customer name')
  for (const e of index.emails) if (t.includes(e)) hits.push('customer email')
  for (const s of index.streets)
    if (word(s)) hits.push('customer street address')
  // Phone numbers in any layout: compare digit runs.
  const runs =
    text.match(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g) ?? []
  for (const r of runs) {
    if (index.phoneDigits.includes(r.replace(/\D/g, '').slice(-10)))
      hits.push('phone number')
  }
  return hits
}
