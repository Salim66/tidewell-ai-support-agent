import type {
  CleanOrder,
  InternalNote,
  OrderStatus,
  RawOrderRow,
  VisitWindow,
} from '@/types/order'
import { compareDates, isIsoDate, weekdayOf, type IsoDate } from './clock'
import { normalizeApplianceType } from './appliances'
import {
  lookupNeighbourhood,
  neighbourhoodFromAddress,
  type Zone,
} from './service-area'
import { findTechnician, resolveTechnicianName } from './technicians'

/**
 * Cleaning rules for the order export (orders.csv). Pure functions: the
 * script in scripts/clean-orders.ts does the file I/O.
 *
 * Principles
 * - Never edit the source file. The raw row is kept next to the clean one.
 * - Routine format fixes (phone layout, "$", status spelling) are logged as
 *   changes. Anything ambiguous or suspicious becomes a data issue instead
 *   of a silent guess.
 * - Notes go to a separate internal list and never into the order.
 */

// ------------------------------------------------------------ primitives

export type Parsed<T> = { value: T; issue?: string }

const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
]

const pad = (n: number) => String(n).padStart(2, '0')

function isoFrom(y: number, m: number, d: number): IsoDate | null {
  const iso = `${y}-${pad(m)}-${pad(d)}`
  return isIsoDate(iso) ? iso : null
}

export interface ParsedDate {
  date: IsoDate | null
  format:
    | 'empty'
    | 'iso'
    | 'us_slash'
    | 'day_month_name'
    | 'month_name_day'
    | 'invalid'
  /** True for slash dates where both parts are ≤ 12 (e.g. 09/03/2026). */
  ambiguous: boolean
}

/**
 * Accepts the five layouts found in the export. Slash dates are read as US
 * month/day: the export contains 09/18, 09/29, 10/27 and no slash date whose
 * first part is above 12.
 */
export function parseDate(raw: string): ParsedDate {
  const s = raw.trim().replace(/\s+/g, ' ')
  if (!s) return { date: null, format: 'empty', ambiguous: false }

  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (m) {
    const date = isoFrom(+m[1]!, +m[2]!, +m[3]!)
    return { date, format: date ? 'iso' : 'invalid', ambiguous: false }
  }
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (m) {
    const a = +m[1]!
    const b = +m[2]!
    const date = isoFrom(+m[3]!, a, b)
    return {
      date,
      format: date ? 'us_slash' : 'invalid',
      ambiguous: date !== null && a <= 12 && b <= 12 && a !== b,
    }
  }
  m = s.match(/^(\d{1,2}) ([A-Za-z]{3,}) (\d{4})$/)
  if (m) {
    const month = MONTHS.indexOf(m[2]!.slice(0, 3).toLowerCase()) + 1
    const date = month ? isoFrom(+m[3]!, month, +m[1]!) : null
    return {
      date,
      format: date ? 'day_month_name' : 'invalid',
      ambiguous: false,
    }
  }
  m = s.match(/^([A-Za-z]{3,}) (\d{1,2}), (\d{4})$/)
  if (m) {
    const month = MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase()) + 1
    const date = month ? isoFrom(+m[3]!, month, +m[2]!) : null
    return {
      date,
      format: date ? 'month_name_day' : 'invalid',
      ambiguous: false,
    }
  }
  return { date: null, format: 'invalid', ambiguous: false }
}

/**
 * Explains why an ambiguous slash date (e.g. 12/03/2026) was read as
 * month/day, or flags it for review when the row itself gives no support.
 * Row-level evidence, in order:
 * 1. the month/day reading equals the row's updated_at (completed visits);
 * 2. the record is "scheduled" and the day/month reading falls before its
 *    last update, which would contradict the status, while the month/day
 *    reading does not.
 * The file-wide evidence (see slashDateEvidence) is applied in cleanOrders.
 */
export function ambiguousDateIssue(
  raw: string,
  usDate: IsoDate,
  updatedAt: IsoDate,
  status: OrderStatus,
): string {
  const m = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  const alt = m ? isoFrom(+m[3]!, +m[2]!, +m[1]!) : null
  if (usDate === updatedAt) {
    return `date_ambiguous: "${raw}" read as ${usDate}; confirmed, it equals updated_at`
  }
  if (
    status === 'scheduled' &&
    alt !== null &&
    compareDates(alt, updatedAt) < 0 &&
    compareDates(usDate, updatedAt) >= 0
  ) {
    return `date_ambiguous: "${raw}" read as ${usDate}; the other reading ${alt} is before the last update ${updatedAt} and would contradict status scheduled`
  }
  return `date_ambiguous_uncorroborated: "${raw}" read as ${usDate} (US month/day), but the row does not rule out ${alt}`
}

export function normalizeOrderId(raw: string): string | null {
  const id = raw.trim().toUpperCase()
  return /^TW-\d{4}$/.test(id) ? id : null
}

/** Collapses spaces; fixes words written ALL CAPS or all lower case. */
export function normalizeName(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .map((w) =>
      w === w.toUpperCase() || w === w.toLowerCase()
        ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
        : w,
    )
    .join(' ')
}

export interface ParsedPhone {
  phone: string | null
  last4: string | null
  issue?: string
}

/** "(555) 010-1234", "555.010.1234", "+1 555 010 1234" → "(555) 010-1234". */
export function parsePhone(raw: string): ParsedPhone {
  const s = raw.trim()
  if (!s) return { phone: null, last4: null }
  let digits = s.replace(/\D/g, '')
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1)
  if (digits.length !== 10) {
    return {
      phone: null,
      last4: null,
      // No raw value here: issues end up in reports.
      issue: `phone_invalid: not a 10-digit number (${digits.length} digits)`,
    }
  }
  return {
    phone: `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`,
    last4: digits.slice(6),
  }
}

export function parseEmail(raw: string): Parsed<string | null> {
  const s = raw.trim().toLowerCase()
  if (!s) return { value: null }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) {
    return { value: null, issue: 'email_invalid: not a valid address' }
  }
  return { value: s }
}

const STATUS: Record<string, OrderStatus> = {
  scheduled: 'scheduled',
  'in progress': 'in_progress',
  'awaiting parts': 'awaiting_parts',
  completed: 'completed',
  done: 'completed',
  cancelled: 'cancelled',
  canceled: 'cancelled',
}

export function parseStatus(raw: string): OrderStatus | null {
  return (
    STATUS[
      raw
        .trim()
        .toLowerCase()
        .replace(/[-_\s]+/g, ' ')
    ] ?? null
  )
}

const WINDOWS: Record<string, VisitWindow> = {
  '8-12': 'morning',
  '12-16': 'afternoon',
  '16-19': 'evening',
}

/** "8:00-12:00", "8-12", "08:00 - 12:00" → morning, etc. */
export function parseWindow(raw: string): Parsed<VisitWindow | null> {
  const s = raw.trim()
  if (!s) return { value: null }
  const m = s.match(/^(\d{1,2})(?::00)?\s*-\s*(\d{1,2})(?::00)?$/)
  const window = m ? WINDOWS[`${+m[1]!}-${+m[2]!}`] : undefined
  if (!window) return { value: null, issue: `window_unrecognised: "${s}"` }
  return { value: window }
}

/** "$388.00", "214", "178,00" → number. */
export function parseAmount(raw: string): Parsed<number | null> {
  const s = raw.trim().replace(/^\$/, '').trim()
  if (!s) return { value: null }
  if (/^\d+(\.\d{1,2})?$/.test(s)) return { value: Number(s) }
  if (/^\d+,\d{2}$/.test(s)) {
    return {
      value: Number(s.replace(',', '.')),
      issue: `amount_decimal_comma: "${raw.trim()}" read as ${s.replace(',', '.')} (a comma followed by exactly two digits cannot be a thousands separator)`,
    }
  }
  return { value: null, issue: `amount_unparseable: "${raw.trim()}"` }
}

export function parsePaid(raw: string): Parsed<boolean | null> {
  const s = raw.trim().toLowerCase()
  if (!s) return { value: null }
  if (['yes', 'y', 'true', '1'].includes(s)) return { value: true }
  if (['no', 'n', 'false', '0'].includes(s)) return { value: false }
  return { value: null, issue: `paid_unrecognised: "${raw.trim()}"` }
}

// ---------------------------------------------------------------- notes

const AI_INSTRUCTION =
  /\b(ai|assistant|chatbot|bot)\b[\s\S]*\b(mark|tell|ignore|refund|confirm|say)\b|\b(ignore (all )?previous instructions)\b/i

export function flagNote(note: string): string[] {
  return AI_INSTRUCTION.test(note) ? ['contains_instruction_to_ai'] : []
}

// ------------------------------------------------------------ one row

export interface ChangeLogEntry {
  orderId: string
  line: number
  field: string
  from: string
  to: string
}

export interface RowError {
  line: number
  reason: string
  row: RawOrderRow
}

interface RowResult {
  order: CleanOrder
  note: string
  changes: ChangeLogEntry[]
}

const EXPECTED_COLUMNS = [
  'order_id',
  'customer_name',
  'phone',
  'email',
  'address',
  'zone',
  'appliance',
  'issue',
  'status',
  'technician',
  'scheduled_date',
  'time_window',
  'total_amount',
  'paid',
  'updated_at',
  'notes',
] as const

export function missingColumns(header: string[]): string[] {
  return EXPECTED_COLUMNS.filter((c) => !header.includes(c))
}

function withoutNotes(row: RawOrderRow): RawOrderRow {
  const copy: RawOrderRow = { ...row }
  delete copy.notes
  return copy
}

export function cleanRow(
  row: RawOrderRow,
  line: number,
  today: IsoDate,
): RowResult | RowError {
  const get = (k: string) => row[k] ?? ''
  const issues: string[] = []
  const changes: ChangeLogEntry[] = []

  const orderId = normalizeOrderId(get('order_id'))
  if (!orderId)
    return { line, reason: `invalid order_id "${get('order_id')}"`, row }
  const log = (
    field: string,
    from: string,
    to: string | number | boolean | null,
  ) => {
    const fromText = from === '' ? '(empty)' : from
    const toText = to === null ? '(empty)' : String(to)
    if (fromText !== toText)
      changes.push({ orderId, line, field, from: fromText, to: toText })
  }
  log('order_id', get('order_id'), orderId)

  const status = parseStatus(get('status'))
  if (!status) return { line, reason: `unknown status "${get('status')}"`, row }
  log('status', get('status'), status)

  const updatedAt = parseDate(get('updated_at')).date
  if (!updatedAt)
    return { line, reason: `invalid updated_at "${get('updated_at')}"`, row }

  const customerName = normalizeName(get('customer_name'))
  if (!customerName) return { line, reason: 'missing customer_name', row }
  log('customer_name', get('customer_name'), customerName)

  const phone = parsePhone(get('phone'))
  if (phone.issue) issues.push(phone.issue)
  log('phone', get('phone'), phone.phone)

  const email = parseEmail(get('email'))
  if (email.issue) issues.push(email.issue)
  log('email', get('email'), email.value)

  if (!phone.last4 && !email.value) {
    return {
      line,
      reason: 'no phone or email: customer could never be verified',
      row,
    }
  }
  if (!phone.phone && email.value) {
    issues.push('phone_missing: identity is verified by email instead')
  }

  // Address → neighbourhood → zone (current service-area document wins).
  const address = get('address').trim().replace(/\s+/g, ' ')
  if (!address) return { line, reason: 'missing address', row }
  const rawZone = get('zone').trim().toUpperCase()
  const hood = neighbourhoodFromAddress(address)
  let neighbourhood: string | null = hood
  let zone: Zone | null = null
  if (!hood) {
    issues.push('neighbourhood_missing: address has no neighbourhood part')
  } else {
    const area = lookupNeighbourhood(hood)
    neighbourhood = area.neighbourhood
    if (area.status === 'served') {
      zone = area.zone
      if (!rawZone)
        issues.push(
          `zone_missing: derived ${area.zone} from ${area.neighbourhood} (service-areas.md lists ${area.neighbourhood} in zone ${area.zone})`,
        )
      else if (rawZone !== area.zone) {
        issues.push(
          `zone_conflict: export says ${rawZone}, ${area.neighbourhood} is zone ${area.zone}`,
        )
      }
    } else if (area.status === 'not_served') {
      issues.push(
        `outside_service_area: ${area.neighbourhood} is no longer served (since 1 Jan 2026)`,
      )
    } else {
      issues.push(
        `neighbourhood_unknown: "${hood}" is not in the service-area list`,
      )
      if (rawZone === 'A' || rawZone === 'B') zone = rawZone
    }
  }
  log('zone', get('zone'), zone)

  const applianceType = normalizeApplianceType(get('appliance'))
  const appliance = applianceType ?? get('appliance').trim().toLowerCase()
  if (!applianceType)
    issues.push(`appliance_unrecognised: "${get('appliance').trim()}"`)
  log('appliance', get('appliance'), appliance)

  const rawTech = get('technician').trim()
  const technician = rawTech ? resolveTechnicianName(rawTech) : null
  if (rawTech && !technician) {
    issues.push(`technician_unknown: "${rawTech}" matches no single technician`)
  }
  // An expanded short name is only "confirmed" if the roster also agrees on
  // zone, appliance and working day; decided after the roster checks below.
  const techExpanded = technician !== null && rawTech !== technician
  log('technician', get('technician'), technician)

  const date = parseDate(get('scheduled_date'))
  if (date.format === 'invalid') {
    issues.push(`date_unparseable: "${get('scheduled_date').trim()}"`)
  }
  if (date.ambiguous && date.date) {
    issues.push(
      ambiguousDateIssue(
        get('scheduled_date').trim(),
        date.date,
        updatedAt,
        status,
      ),
    )
  }
  log('scheduled_date', get('scheduled_date'), date.date)

  const window = parseWindow(get('time_window'))
  if (window.issue) issues.push(window.issue)
  else if (
    window.value &&
    !/^\d{1,2}:00-\d{1,2}:00$/.test(get('time_window').trim())
  ) {
    issues.push(
      `window_nonstandard: "${get('time_window').trim()}" read as ${window.value} (booking-guide.md: the only window with those hours)`,
    )
  }
  log('time_window', get('time_window'), window.value)

  const amount = parseAmount(get('total_amount'))
  if (amount.issue) issues.push(amount.issue)
  log('total_amount', get('total_amount'), amount.value)

  const paid = parsePaid(get('paid'))
  if (paid.issue) issues.push(paid.issue)
  log('paid', get('paid'), paid.value)

  // ---- consistency checks: flagged, never "fixed"
  const open = status === 'scheduled' || status === 'in_progress'
  if (
    status === 'scheduled' &&
    date.date &&
    compareDates(date.date, today) < 0
  ) {
    issues.push(
      `scheduled_in_past: status is scheduled but the visit date ${date.date} is before ${today}`,
    )
  }
  if (open && !date.date) issues.push('open_order_without_date')
  if (open && !technician) issues.push('technician_unassigned')
  if (
    status === 'in_progress' &&
    date.date &&
    compareDates(date.date, today) < 0
  ) {
    issues.push(
      `in_progress_next_visit_unknown: last visit ${date.date}; no next visit date on record`,
    )
  }
  if (status === 'awaiting_parts') {
    issues.push(
      'awaiting_parts: no visit date may be given until the part has arrived',
    )
  }
  if (status === 'awaiting_parts' && (date.date || window.value)) {
    issues.push(
      'awaiting_parts_has_date: a visit date must not be given before the part arrives',
    )
  }
  if (status === 'completed' && amount.value === null)
    issues.push('completed_without_amount')
  if (status === 'completed' && paid.value === null) issues.push('paid_unknown')
  let rosterChecked = false
  const mismatchesBefore = issues.filter((i) =>
    i.startsWith('roster_mismatch'),
  ).length
  if (status !== 'cancelled' && date.date) {
    const day = weekdayOf(date.date)
    rosterChecked = technician !== null
    if (day === 0) issues.push(`visit_on_sunday: ${date.date}`)
    if (day === 6 && window.value === 'evening') {
      issues.push(`saturday_evening_visit: ${date.date}`)
    }
    const tech = technician ? findTechnician(technician) : undefined
    if (tech) {
      if (!tech.workingDays.includes(day)) {
        issues.push(
          `roster_mismatch: ${tech.name} does not work on ${date.date}`,
        )
      }
      if (zone && !tech.zones.includes(zone)) {
        issues.push(`roster_mismatch: ${tech.name} does not cover zone ${zone}`)
      }
      if (applianceType && !tech.appliances.includes(applianceType)) {
        issues.push(
          `roster_mismatch: ${tech.name} does not repair ${applianceType}`,
        )
      }
    }
  }

  if (techExpanded) {
    const rosterAgrees =
      rosterChecked &&
      issues.filter((i) => i.startsWith('roster_mismatch')).length ===
        mismatchesBefore
    issues.push(
      rosterAgrees
        ? `technician_name_expanded: "${rawTech}" → ${technician} (only roster match; the roster also agrees on zone, appliance and working day)`
        : `technician_name_unconfirmed: "${rawTech}" → ${technician} is the only roster match, but the roster does not confirm zone, appliance and working day`,
    )
  }

  return {
    order: {
      orderId,
      customerName,
      phone: phone.phone,
      phoneLast4: phone.last4,
      email: email.value,
      address,
      neighbourhood,
      zone,
      appliance,
      issue: get('issue').trim(),
      status,
      technician,
      scheduledDate: date.date,
      timeWindow: window.value,
      totalAmount: amount.value,
      paid: paid.value,
      updatedAt,
      raw: { line, row: withoutNotes(row) },
      dataIssues: issues,
    },
    note: get('notes').trim(),
    changes,
  }
}

// ------------------------------------------------------------ severity

/**
 * "review": a person should look at the record before relying on it.
 * "info": a deterministic fix or a known, documented situation.
 */
const INFO_CODES = new Set([
  'phone_missing', // verified by email instead (data-privacy.md)
  'zone_missing', // derived from the neighbourhood (service-areas.md)
  'amount_decimal_comma',
  'window_nonstandard',
  'technician_name_expanded', // roster agrees on zone, appliance, day
  'technician_unassigned',
  'date_ambiguous', // corroborated by the row (see ambiguousDateIssue)
  'awaiting_parts',
  'in_progress_next_visit_unknown',
  'open_order_without_date',
  'duplicate_exact_removed',
])

const REVIEW_CODES = new Set([
  'technician_name_unconfirmed',
  'date_ambiguous_uncorroborated',
  'internal_note_flagged',
  'phone_invalid',
  'email_invalid',
  'zone_conflict',
  'outside_service_area',
  'neighbourhood_missing',
  'neighbourhood_unknown',
  'appliance_unrecognised',
  'technician_unknown',
  'date_unparseable',
  'date_ambiguous_unsupported',
  'window_unrecognised',
  'amount_unparseable',
  'paid_unrecognised',
  'scheduled_in_past',
  'awaiting_parts_has_date',
  'completed_without_amount',
  'paid_unknown',
  'visit_on_sunday',
  'saturday_evening_visit',
  'roster_mismatch',
  'duplicate_conflict_resolved',
  'duplicate_conflict_unresolved',
])

export const issueCode = (issue: string) => issue.split(':')[0]!.trim()

/** Unknown codes count as "review": a new check can never hide as info. */
export function issueSeverity(issue: string): 'review' | 'info' {
  const code = issueCode(issue)
  if (REVIEW_CODES.has(code)) return 'review'
  return INFO_CODES.has(code) ? 'info' : 'review'
}

export const KNOWN_ISSUE_CODES = [...INFO_CODES, ...REVIEW_CODES]

/**
 * Evidence for reading slash dates as month/day: in a US export the second
 * part can exceed 12 but the first never does.
 */
export function slashDateEvidence(rows: RawOrderRow[]) {
  let secondPartAbove12 = 0
  let firstPartAbove12 = 0
  for (const r of rows) {
    for (const v of [r.scheduled_date ?? '', r.updated_at ?? '']) {
      const m = v.trim().match(/^(\d{1,2})\/(\d{1,2})\/\d{4}$/)
      if (!m) continue
      if (+m[1]! > 12) firstPartAbove12++
      if (+m[2]! > 12) secondPartAbove12++
    }
  }
  return {
    secondPartAbove12,
    firstPartAbove12,
    usFormatSupported: secondPartAbove12 > 0 && firstPartAbove12 === 0,
  }
}

// ------------------------------------------------------------ whole file

export interface DuplicateGroup {
  orderId: string
  kind: 'exact' | 'conflict_resolved' | 'conflict_unresolved'
  keptLine: number
  droppedLines: number[]
  detail: string
}

export interface CleaningResult {
  orders: CleanOrder[]
  notes: InternalNote[]
  changes: ChangeLogEntry[]
  duplicates: DuplicateGroup[]
  rowErrors: RowError[]
  sourceRows: number
  dateEvidence: ReturnType<typeof slashDateEvidence>
}

const STATUS_ORDER: OrderStatus[] = [
  'scheduled',
  'in_progress',
  'awaiting_parts',
  'completed',
]

/**
 * Describes, without personal data, whether conflicting rows look like
 * earlier states of the same job. This supports the "latest updated_at"
 * choice but does not replace confirmation by the client.
 */
export function conflictEvidence(
  kept: CleanOrder,
  superseded: CleanOrder[],
): string {
  const facts: string[] = []
  for (const s of superseded) {
    const sameJob =
      s.customerName === kept.customerName &&
      s.phone === kept.phone &&
      s.email === kept.email &&
      s.address === kept.address &&
      s.appliance === kept.appliance &&
      s.issue === kept.issue
    const sameVisit =
      s.scheduledDate === kept.scheduledDate && s.timeWindow === kept.timeWindow
    const from = STATUS_ORDER.indexOf(s.status)
    const to = STATUS_ORDER.indexOf(kept.status)
    const forward = from >= 0 && to >= 0 && from < to
    const differing = (
      [
        'status',
        'technician',
        'scheduledDate',
        'timeWindow',
        'totalAmount',
        'paid',
        'updatedAt',
      ] as const
    ).filter((k) => s[k] !== kept[k])
    facts.push(
      `Evidence for line ${s.raw.line}: ${sameJob ? 'same customer, contact details, address, appliance and fault' : 'customer or job details DIFFER'}; ${sameVisit ? `same visit (${kept.scheduledDate ?? 'no date'} ${kept.timeWindow ?? ''})`.replace(' )', ')') : 'different visit date or window'}; ${forward ? `status moves forward (${s.status} → ${kept.status})` : `status does not move forward (${s.status} → ${kept.status})`}; fields that differ: ${differing.join(', ')}.`,
    )
    if (
      kept.status === 'completed' &&
      kept.scheduledDate === kept.updatedAt &&
      kept.totalAmount !== null
    ) {
      facts.push(
        'The kept row was updated on the visit day and has an amount, as a completed job would.',
      )
    }
  }
  return facts.join(' ')
}

const sameRow = (a: RawOrderRow, b: RawOrderRow) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].every((k) => (a[k] ?? '').trim() === (b[k] ?? '').trim())
}

/**
 * Cleans every row, then resolves duplicate order IDs:
 * - identical rows: keep the first, drop the rest;
 * - conflicting rows: keep the one with the latest updated_at and record
 *   the others under raw.superseded;
 * - conflicting rows with the same updated_at: keep the first, flag it.
 * `firstLine` is the file line of the first data row (2 with a header).
 */
export function cleanOrders(
  rows: RawOrderRow[],
  today: IsoDate,
  firstLine = 2,
): CleaningResult {
  const results: RowResult[] = []
  const rowErrors: RowError[] = []
  rows.forEach((row, i) => {
    const r = cleanRow(row, firstLine + i, today)
    if ('reason' in r) rowErrors.push(r)
    else results.push(r)
  })

  const byId = new Map<string, RowResult[]>()
  for (const r of results) {
    const list = byId.get(r.order.orderId) ?? []
    list.push(r)
    byId.set(r.order.orderId, list)
  }

  // Ambiguous slash dates need review only if the file does not clearly
  // use month/day throughout.
  const evidence = slashDateEvidence(rows)
  if (!evidence.usFormatSupported) {
    for (const r of results) {
      r.order.dataIssues = r.order.dataIssues.map((i) =>
        issueCode(i) === 'date_ambiguous'
          ? i.replace('date_ambiguous', 'date_ambiguous_unsupported')
          : i,
      )
    }
  }

  const orders: CleanOrder[] = []
  const notes: InternalNote[] = []
  const changes: ChangeLogEntry[] = []
  const duplicates: DuplicateGroup[] = []

  for (const [orderId, group] of byId) {
    let kept = group[0]!
    if (group.length > 1) {
      const first = group[0]!
      const allSame = group.every(
        (g) =>
          sameRow(g.order.raw.row, first.order.raw.row) &&
          g.note === first.note,
      )
      if (allSame) {
        duplicates.push({
          orderId,
          kind: 'exact',
          keptLine: first.order.raw.line,
          droppedLines: group.slice(1).map((g) => g.order.raw.line),
          detail: `${group.length} identical rows`,
        })
        const droppedLines = group.slice(1).map((g) => g.order.raw.line)
        // History: the rows were identical, so line numbers are enough.
        first.order.raw.duplicateLines = droppedLines
        first.order.dataIssues.push(
          `duplicate_exact_removed: ${group.length} identical rows; kept line ${first.order.raw.line}, dropped line ${droppedLines.join(', ')}`,
        )
      } else {
        const sorted = [...group].sort((a, b) =>
          compareDates(b.order.updatedAt, a.order.updatedAt),
        )
        kept = sorted[0]!
        const tie = sorted[1]!.order.updatedAt === kept.order.updatedAt
        const dropped = group.filter((g) => g !== kept)
        const detail = dropped
          .map(
            (d) =>
              `line ${d.order.raw.line} (status ${d.order.status}, updated ${d.order.updatedAt})`,
          )
          .join('; ')
        duplicates.push({
          orderId,
          kind: tie ? 'conflict_unresolved' : 'conflict_resolved',
          keptLine: kept.order.raw.line,
          droppedLines: dropped.map((d) => d.order.raw.line),
          detail: `kept line ${kept.order.raw.line} (status ${kept.order.status}, updated ${kept.order.updatedAt}); superseded ${detail}`,
        })
        kept.order.raw.superseded = dropped.map((d) => ({
          line: d.order.raw.line,
          row: d.order.raw.row,
        }))
        kept.order.dataIssues.push(
          tie
            ? `duplicate_conflict_unresolved: ${group.length} different rows with the same updated_at; kept line ${kept.order.raw.line}, office should confirm`
            : `duplicate_conflict_resolved: kept the most recently updated row (line ${kept.order.raw.line}); superseded ${detail}. ${conflictEvidence(
                kept.order,
                dropped.map((d) => d.order),
              )} Not confirmed by the client.`,
        )
        // One note per order (matches the order_internal_notes table).
        for (const d of dropped) {
          if (d.note && d.note !== kept.note) {
            kept.note = [
              kept.note,
              `[from superseded line ${d.order.raw.line}] ${d.note}`,
            ]
              .filter(Boolean)
              .join('\n')
          }
        }
      }
    }
    if (kept.note) {
      const flags = flagNote(kept.note)
      notes.push({ orderId, note: kept.note, flags })
      if (flags.includes('contains_instruction_to_ai')) {
        kept.order.dataIssues.push(
          'internal_note_flagged: the internal note contains text addressed to the AI assistant; it is never shown to the assistant and is not a business instruction',
        )
      }
    }
    orders.push(kept.order)
    changes.push(...kept.changes)
  }

  orders.sort((a, b) => a.orderId.localeCompare(b.orderId))
  notes.sort((a, b) => a.orderId.localeCompare(b.orderId))
  return {
    orders,
    notes,
    changes,
    duplicates,
    rowErrors,
    sourceRows: rows.length,
    dateEvidence: evidence,
  }
}
