import 'server-only'
import { tool } from 'ai'
import { z } from 'zod'
import { getSupabase } from '@/lib/db/supabase'
import {
  cancelBookingAsCustomer,
  CANCELLATION_MESSAGES,
} from '@/lib/customer/cancellation'
import { verifyAndViewOrder, ACCESS_MESSAGES } from '@/lib/customer/access'
import {
  availableSlotsFor,
  createBookingAsCustomer,
} from '@/lib/customer/booking'
import type { BusinessNow } from '@/lib/domain/clock'
import { windowSpec } from '@/lib/domain/calendar'
import type { BookingProblem } from '@/lib/domain/booking'
import { logger } from '@/lib/logger'

/**
 * Agent tools. Each one wraps a database-backed, already-tested function
 * (src/lib/customer/*, same code the staff/API layer uses) — the model
 * never touches the database or the domain rules directly, and nothing
 * here can be bypassed by anything the model is told in the conversation.
 *
 * A tool result holds only customer-safe text and structured facts: no
 * order notes, no technician personal details, no raw database errors.
 */

export interface AgentContext {
  headers: Pick<Headers, 'get'>
  conversationId: string
  now: BusinessNow
}

const applianceSchema = z.object({
  category: z.enum([
    'washing machine',
    'dryer',
    'dishwasher',
    'refrigerator',
    'freezer',
    'oven',
    'cooktop',
    'microwave',
    'other',
  ]),
  brand: z.string().max(100),
  powerSource: z.enum(['electric', 'gas', 'unknown']).optional(),
  microwaveKind: z.enum(['built-in', 'countertop', 'unknown']).optional(),
  commercial: z.boolean().optional(),
})

function problemText(p: BookingProblem): string {
  switch (p.code) {
    case 'area_not_served':
    case 'area_discontinued':
      return `We do not currently send technicians to ${p.detail ?? 'that area'}.`
    case 'appliance_refused':
      if (p.detail === 'gas_appliance')
        return 'We do not repair gas appliances — we only service electric ones.'
      if (p.detail === 'brand_not_serviced')
        return 'That brand needs factory certification we do not have.'
      if (p.detail === 'commercial_equipment')
        return 'We only repair household appliances, not commercial equipment.'
      if (p.detail === 'small_appliance')
        return 'We only repair built-in microwaves, not countertop ones.'
      return 'We do not repair that type of appliance.'
    case 'appliance_needs_info':
      if (p.detail === 'power_source')
        return 'Please ask whether the appliance is gas or electric — we only service electric.'
      if (p.detail === 'microwave_kind')
        return 'Please ask whether the microwave is built-in or countertop — we only service built-in.'
      return 'Please ask for the appliance brand.'
    case 'sunday':
    case 'holiday_closure':
      return 'We have no visits on that date (Sunday or a holiday closure).'
    case 'window_not_offered':
      return 'That time window is not available on that day (e.g. no Saturday evening window).'
    case 'same_day_after_cutoff':
      return 'Same-day visits must be requested before 10:00.'
    case 'date_in_past':
      return 'That date has already passed.'
    case 'no_technician_available':
      return 'No technician is free for that date and window.'
    case 'name_missing':
      return 'Please ask for the customer’s full name.'
    case 'phone_invalid':
      return 'Please ask for a valid phone number.'
    case 'email_invalid':
      return 'That email address does not look valid.'
    case 'address_missing':
      return 'Please ask for the full address.'
    case 'fault_missing':
      return 'Please ask for a short description of the fault.'
    case 'date_invalid':
      return 'Please give a valid date.'
    default:
      return 'That request could not be completed.'
  }
}

export function buildTools(ctx: AgentContext) {
  return {
    lookup_order: tool({
      description:
        'Look up a customer order by order ID and verify identity, then return the status, appliance, fault, visit window, and amount/paid when completed. Requires the last 4 digits of the phone on the order; if the tool says there is no phone on file, ask for the email on the order instead.',
      inputSchema: z.object({
        orderId: z.string().describe('e.g. TW-1042'),
        phoneLast4: z
          .string()
          .optional()
          .describe('Last 4 digits of the phone number on the order.'),
        email: z
          .string()
          .optional()
          .describe('Only if the order has no phone on file.'),
      }),
      execute: async ({ orderId, phoneLast4, email }) => {
        try {
          const r = await verifyAndViewOrder(
            { orderId, phoneLast4, email },
            {
              headers: ctx.headers,
              conversationId: ctx.conversationId,
              today: ctx.now.date,
            },
          )
          if (r.status !== 'verified') {
            return { ok: false, message: ACCESS_MESSAGES[r.status] }
          }
          return { ok: true, order: r.order }
        } catch (err) {
          logger.error('tool.lookup_order_failed', err)
          return {
            ok: false,
            message:
              'I could not check that order right now. Please try again shortly, or I can pass you to the office.',
          }
        }
      },
    }),

    check_availability: tool({
      description:
        'Find the next available visit windows for an appliance repair in a neighbourhood, without booking anything. Use this to show the customer options before creating a booking.',
      inputSchema: z.object({
        neighbourhood: z.string().describe('e.g. Eastgate, Pinecrest'),
        appliance: applianceSchema,
      }),
      execute: async ({ neighbourhood, appliance }) => {
        try {
          const slots = await availableSlotsFor(
            { neighbourhood, appliance },
            ctx.now,
          )
          if (slots.length === 0) {
            return {
              ok: true,
              slots: [],
              message:
                'No windows found in the next three weeks for that area and appliance — I can pass this to the office.',
            }
          }
          return {
            ok: true,
            slots: slots.map((s) => ({
              date: s.date,
              window: s.window,
              windowTime: windowSpec(s.window).label,
              sameDay: s.sameDay,
            })),
          }
        } catch (err) {
          logger.error('tool.check_availability_failed', err)
          return {
            ok: false,
            message: 'I could not check availability right now.',
          }
        }
      },
    }),

    create_booking: tool({
      description:
        'Book a repair visit. Only call this once you have confirmed the appliance is serviceable (ask gas/electric or built-in/countertop first where needed) and have collected name, phone, full address with neighbourhood, appliance details, fault, and a chosen date/window (use check_availability first to offer real options). The result is a REQUEST, not a confirmed appointment.',
      inputSchema: z.object({
        customerName: z.string(),
        phone: z.string(),
        email: z.string().optional(),
        address: z
          .string()
          .describe('Street address, not including the neighbourhood.'),
        neighbourhood: z.string(),
        appliance: applianceSchema,
        fault: z.string().max(500),
        date: z
          .string()
          .describe('YYYY-MM-DD, from a slot check_availability returned.'),
        window: z.enum(['morning', 'afternoon', 'evening']),
        warrantyClaim: z
          .boolean()
          .optional()
          .describe(
            'True only if the customer says the same fault returned after a Tidewell repair.',
          ),
      }),
      execute: async (input) => {
        try {
          const r = await createBookingAsCustomer(
            {
              customerName: input.customerName,
              phone: input.phone,
              email: input.email,
              address: input.address,
              neighbourhood: input.neighbourhood,
              appliance: input.appliance,
              fault: input.fault,
              date: input.date,
              window: input.window,
              warrantyClaim: input.warrantyClaim,
            },
            { now: ctx.now, conversationId: ctx.conversationId },
          )
          if (r.ok) {
            return {
              ok: true,
              reference: r.reference,
              sameDay: r.sameDay,
              message: `Booking requested: ${r.reference}, ${input.date} ${windowSpec(input.window).label}. The office confirms every booking.`,
            }
          }
          if (r.reason === 'no_capacity') {
            return {
              ok: false,
              message:
                'That window just filled up — please call check_availability again for other options.',
            }
          }
          return { ok: false, message: r.problems.map(problemText).join(' ') }
        } catch (err) {
          logger.error('tool.create_booking_failed', err)
          return {
            ok: false,
            message:
              'I could not create that booking right now. I can pass this to the office.',
          }
        }
      },
    }),

    cancel_booking: tool({
      description:
        'Cancel a booking the customer made, using the booking reference (e.g. BK-1001) and the last 4 digits of the phone used to book.',
      inputSchema: z.object({
        reference: z.string(),
        phoneLast4: z.string(),
        reason: z.string().max(300).optional(),
      }),
      execute: async ({ reference, phoneLast4, reason }) => {
        try {
          const r = await cancelBookingAsCustomer(
            {
              reference,
              phoneLast4,
              reason: reason ?? 'Customer requested cancellation via chat.',
            },
            { headers: ctx.headers, conversationId: ctx.conversationId },
          )
          if (r.status === 'cancelled')
            return { ok: true, message: `Booking ${r.reference} is cancelled.` }
          return { ok: false, message: CANCELLATION_MESSAGES[r.status] }
        } catch (err) {
          logger.error('tool.cancel_booking_failed', err)
          return {
            ok: false,
            message: 'I could not cancel that booking right now.',
          }
        }
      },
    }),

    handoff_to_human: tool({
      description:
        'Hand the conversation to Lena in the office. Use this whenever the rules in your instructions say to hand off (asked for a person, complaint, injury/damage, legal threat, refund request, unanswerable question, upset customer not progressing, or verification locked out). Always tell the customer the office number and reply time in the same message.',
      inputSchema: z.object({
        reason: z.enum([
          'customer_request',
          'complaint',
          'injury_or_damage',
          'legal',
          'refund_request',
          'safety',
          'not_in_docs',
          'unverified',
          'upset',
          'other',
        ]),
        summary: z
          .string()
          .max(2000)
          .describe(
            'Who the customer is (name/order if known), what they asked, what was already said, and why this is handed over. No internal notes, no technician personal details.',
          ),
      }),
      execute: async ({ reason, summary }) => {
        try {
          const db = getSupabase()
          const { error } = await db
            .from('handoffs')
            .insert({ conversation_id: ctx.conversationId, reason, summary })
            .select('id')
            .single()
          if (error) throw new Error(error.code)
          await db
            .from('conversations')
            .update({ status: 'handed_off' })
            .eq('id', ctx.conversationId)
          return { ok: true, message: 'Handed to the office.' }
        } catch (err) {
          logger.error('tool.handoff_failed', err)
          return {
            ok: false,
            message: 'Please call the office directly on (555) 010-0100.',
          }
        }
      },
    }),
  }
}

export type AgentTools = ReturnType<typeof buildTools>
