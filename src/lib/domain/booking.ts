import type { VisitWindow } from '@/types/order'
import { checkAppliance, type ApplianceRequest } from './appliances'
import { freeSlots, pickTechnician, type Job } from './availability'
import { checkWindow, type WindowRejection } from './calendar'
import { isIsoDate, type BusinessNow, type IsoDate } from './clock'
import { parseEmail, parsePhone } from './orders-clean'
import { PRICES } from './pricing'
import { checkServiceArea, type Zone } from './service-area'
import type { ApplianceType } from './technicians'

/**
 * Booking eligibility. Every rule the documents state for taking a booking
 * is checked here, in code, before anything is stored:
 *
 * - booking-guide.md: name, phone, full address with neighbourhood,
 *   appliance type and brand, fault description; Monday to Saturday; no
 *   Saturday evening; same day only before 10:00; two jobs per technician
 *   per window; "check the address and the appliance before you confirm".
 * - holiday-closures.md, service-areas.md, appliances-we-service.md.
 *
 * Deliberately NOT decided here (open client question): whether an
 * eligible booking is confirmed by the assistant or approved by Lena.
 */

export interface BookingRequest {
  customerName: string
  phone: string
  email?: string
  address: string
  neighbourhood: string
  appliance: ApplianceRequest
  fault: string
  date: string
  window: VisitWindow
  /** Customer says the same fault returned after a Tidewell repair. */
  warrantyClaim?: boolean
}

export type BookingProblemCode =
  | 'name_missing'
  | 'phone_invalid'
  | 'email_invalid'
  | 'address_missing'
  | 'area_not_served'
  | 'area_discontinued'
  | 'appliance_refused'
  | 'appliance_needs_info'
  | 'fault_missing'
  | 'date_invalid'
  | WindowRejection
  | 'no_technician_available'

export interface BookingProblem {
  code: BookingProblemCode
  detail?: string
}

/**
 * A booking that passed every rule. ELIGIBLE, not confirmed: whether the
 * assistant may confirm it, or Lena must approve it, is an open client
 * question. Storing it (proposed 0002) creates status 'requested'.
 */
export interface EligibleBooking {
  customerName: string
  phone: string
  phoneDigits: string
  email: string | null
  address: string
  neighbourhood: string
  zone: Zone
  applianceType: ApplianceType
  brand: string
  fault: string
  date: IsoDate
  window: VisitWindow
  technician: string
  sameDay: boolean
  warrantyClaim: boolean
  /**
   * Standard fees. A warranty visit has no diagnostic or travel fee, but
   * only if the office confirms it is the same fault inside the warranty
   * period, so fees are not quoted for warranty claims.
   */
  fees: { diagnostic: number; travel: number; sameDaySurcharge: number } | null
}

export type BookingCheck =
  | { ok: true; booking: EligibleBooking }
  | { ok: false; problems: BookingProblem[] }

const MAX_TEXT = 500

export function validateBooking(
  req: BookingRequest,
  ctx: { now: BusinessNow; jobs: Job[] },
): BookingCheck {
  const problems: BookingProblem[] = []

  const customerName = req.customerName.trim().replace(/\s+/g, ' ')
  if (customerName.length < 2 || customerName.length > 100) {
    problems.push({ code: 'name_missing' })
  }

  const phone = parsePhone(req.phone)
  if (!phone.phone) problems.push({ code: 'phone_invalid' })

  const email = parseEmail(req.email ?? '')
  if (email.issue) problems.push({ code: 'email_invalid' })

  const address = req.address.trim().replace(/\s+/g, ' ')
  if (address.length < 5 || address.length > 200) {
    problems.push({ code: 'address_missing' })
  }

  const area = checkServiceArea(req.neighbourhood)
  if (area.status === 'not_served') {
    problems.push({
      code:
        area.reason === 'discontinued'
          ? 'area_discontinued'
          : 'area_not_served',
      detail: area.neighbourhood,
    })
  }

  const appliance = checkAppliance(req.appliance)
  if (appliance.status === 'refused') {
    problems.push({ code: 'appliance_refused', detail: appliance.reason })
  } else if (appliance.status === 'needs_info') {
    problems.push({ code: 'appliance_needs_info', detail: appliance.missing })
  }

  const fault = req.fault.trim()
  if (fault.length < 3 || fault.length > MAX_TEXT)
    problems.push({ code: 'fault_missing' })

  let sameDay = false
  if (!isIsoDate(req.date)) {
    problems.push({ code: 'date_invalid' })
  } else {
    const w = checkWindow(req.date, req.window, ctx.now)
    sameDay = w.sameDay
    if (!w.ok) problems.push({ code: w.reason! })
  }

  if (
    problems.length > 0 ||
    area.status !== 'served' ||
    appliance.status !== 'ok'
  ) {
    return { ok: false, problems }
  }

  // Capacity last: only meaningful once everything else is valid.
  const technician = pickTechnician(
    freeSlots(req.date, req.window, area.zone, appliance.type, ctx.jobs),
  )
  if (!technician) {
    return { ok: false, problems: [{ code: 'no_technician_available' }] }
  }

  const warrantyClaim = req.warrantyClaim === true
  return {
    ok: true,
    booking: {
      customerName,
      phone: phone.phone!,
      phoneDigits: phone.phone!.replace(/\D/g, ''),
      email: email.value,
      address,
      neighbourhood: area.neighbourhood,
      zone: area.zone,
      applianceType: appliance.type,
      brand: req.appliance.brand.trim(),
      fault,
      date: req.date,
      window: req.window,
      technician,
      sameDay,
      warrantyClaim,
      fees: warrantyClaim
        ? null
        : {
            diagnostic: PRICES.diagnosticVisit,
            travel: area.travelFee,
            sameDaySurcharge: sameDay ? PRICES.sameDaySurcharge : 0,
          },
    },
  }
}
