import 'server-only'
import { z } from 'zod'
import { getSupabase } from '@/lib/db/supabase'

/**
 * Read-only data for the staff dashboard. service_role keeps SELECT on
 * conversations, messages, handoffs and bookings (proposal 0004 only
 * revoked DML on security tables and orders) — see ARCHITECTURE.md §3d.
 */

const conversationRow = z.object({
  id: z.string(),
  status: z.enum(['open', 'handed_off']),
  message_count: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
})

const messageRow = z.object({
  id: z.number(),
  role: z.enum(['user', 'assistant', 'staff']),
  content: z.string(),
  tool_calls: z.array(z.unknown()),
  created_at: z.string(),
})

const handoffRow = z.object({
  id: z.string(),
  conversation_id: z.string(),
  order_id: z.string().nullable(),
  reason: z.string(),
  summary: z.string(),
  status: z.enum(['open', 'resolved']),
  created_at: z.string(),
})

const bookingRow = z.object({
  id: z.string(),
  reference: z.string(),
  customer_name: z.string(),
  phone: z.string(),
  address: z.string(),
  neighbourhood: z.string(),
  appliance: z.string(),
  brand: z.string(),
  fault: z.string(),
  visit_date: z.string(),
  time_window: z.enum(['morning', 'afternoon', 'evening']),
  technician: z.string(),
  status: z.enum(['requested', 'confirmed', 'cancelled']),
  created_at: z.string(),
})

export type ConversationSummary = z.infer<typeof conversationRow>
export type Message = z.infer<typeof messageRow>
export type Handoff = z.infer<typeof handoffRow>
export type StaffBooking = z.infer<typeof bookingRow>

export async function listConversations(): Promise<ConversationSummary[]> {
  const { data, error } = await getSupabase()
    .from('conversations')
    .select('id, status, message_count, created_at, updated_at')
    .order('updated_at', { ascending: false })
  if (error) throw new Error(`conversations read failed: ${error.code}`)
  return z.array(conversationRow).parse(data ?? [])
}

export async function getTranscript(
  conversationId: string,
): Promise<Message[]> {
  const { data, error } = await getSupabase()
    .from('messages')
    .select('id, role, content, tool_calls, created_at')
    .eq('conversation_id', conversationId)
    .order('id', { ascending: true })
  if (error) throw new Error(`messages read failed: ${error.code}`)
  return z.array(messageRow).parse(data ?? [])
}

export async function listHandoffs(): Promise<Handoff[]> {
  const { data, error } = await getSupabase()
    .from('handoffs')
    .select(
      'id, conversation_id, order_id, reason, summary, status, created_at',
    )
    .order('created_at', { ascending: false })
  if (error) throw new Error(`handoffs read failed: ${error.code}`)
  return z.array(handoffRow).parse(data ?? [])
}

export async function listBookings(): Promise<StaffBooking[]> {
  const { data, error } = await getSupabase()
    .from('bookings')
    .select(
      'id, reference, customer_name, phone, address, neighbourhood, appliance, brand, fault, visit_date, time_window, technician, status, created_at',
    )
    .order('created_at', { ascending: false })
  if (error) throw new Error(`bookings read failed: ${error.code}`)
  return z.array(bookingRow).parse(data ?? [])
}
