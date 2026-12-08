import 'server-only'
import { z } from 'zod'
import { getSupabase } from '@/lib/db/supabase'

/**
 * Conversation IDs are issued by the server (startConversation) and every
 * ID that arrives with a request is checked against the database before it
 * is used, e.g. as the per-conversation key of an attempt limit. A
 * client-invented ID is rejected, not silently accepted.
 */

export class InvalidConversationError extends Error {
  constructor() {
    super('invalid_conversation')
  }
}

const UUID = z.uuid()

export async function startConversation(): Promise<string> {
  const { data, error } = await getSupabase()
    .from('conversations')
    .insert({})
    .select('id')
    .single()
  const row = z.object({ id: UUID }).safeParse(data)
  if (error || !row.success) {
    throw new Error(
      `start_conversation failed: ${error?.code ?? 'unexpected_response'}`,
    )
  }
  return row.data.id
}

/** Returns the ID if it is a UUID that the server issued; throws otherwise. */
export async function requireConversation(id: unknown): Promise<string> {
  const parsed = UUID.safeParse(id)
  if (!parsed.success) throw new InvalidConversationError()
  const { data, error } = await getSupabase()
    .from('conversations')
    .select('id')
    .eq('id', parsed.data)
    .maybeSingle()
  if (error) throw new Error(`conversation lookup failed: ${error.code}`)
  if (!data) throw new InvalidConversationError()
  return parsed.data
}

export type PollMessage = {
  id: number
  role: 'user' | 'assistant' | 'staff'
  content: string
  createdAt: string
}

export interface ConversationUpdate {
  status: 'open' | 'handed_off'
  messages: PollMessage[]
}

const pollRow = z.object({
  id: z.number(),
  role: z.enum(['user', 'assistant', 'staff']),
  content: z.string(),
  created_at: z.unknown(),
})

const toIso = (v: unknown): string =>
  v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString()

/**
 * Read-only poll: the conversation's current status plus any message with
 * an id greater than `afterId` (0 means "everything"). This is the same
 * access model the rest of the customer chat already uses — the
 * conversation id is an unguessable server-issued UUID, treated as a
 * capability, not merely validated as a well-formed UUID. It deliberately
 * returns only role/content/createdAt: never tool_calls (that is a
 * staff-only transcript detail), and never any other table's data.
 */
export async function getConversationUpdates(
  conversationId: string,
  afterId: number,
): Promise<ConversationUpdate> {
  const db = getSupabase()

  const conv = await db
    .from('conversations')
    .select('status')
    .eq('id', conversationId)
    .maybeSingle()
  if (conv.error) throw new Error(`conversation read failed: ${conv.error.code}`)
  if (!conv.data) throw new InvalidConversationError()
  const status = z.object({ status: z.enum(['open', 'handed_off']) }).parse(
    conv.data,
  ).status

  const query = db
    .from('messages')
    .select('id, role, content, created_at')
    .eq('conversation_id', conversationId)
  const result = await (afterId > 0
    ? query.gte('id', afterId + 1).order('id', { ascending: true })
    : query.order('id', { ascending: true }))
  if (result.error)
    throw new Error(`messages read failed: ${result.error.code}`)

  const rows = z.array(pollRow).parse(result.data ?? [])
  return {
    status,
    messages: rows.map((r) => ({
      id: r.id,
      role: r.role,
      content: r.content,
      createdAt: toIso(r.created_at),
    })),
  }
}
