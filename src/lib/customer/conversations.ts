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
