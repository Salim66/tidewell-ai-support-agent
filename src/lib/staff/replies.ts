import 'server-only'
import { z } from 'zod'
import { staffTokenForDatabase } from '@/lib/auth/session'
import { getSupabase } from '@/lib/db/supabase'

/**
 * Staff reply to a customer, through tidewell.send_staff_reply (proposal
 * 0005), which re-checks the staff session itself. Nothing here is
 * reachable from the customer chat or the AI agent.
 */

export type StaffReplyResult =
  | { ok: true }
  | {
      ok: false
      reason: 'session_invalid' | 'empty_content' | 'too_long' | 'not_found'
    }

const KNOWN: Record<string, StaffReplyResult> = {
  staff_session_invalid: { ok: false, reason: 'session_invalid' },
  empty_content: { ok: false, reason: 'empty_content' },
  content_too_long: { ok: false, reason: 'too_long' },
  conversation_not_found: { ok: false, reason: 'not_found' },
}

const UUID = z.uuid()

export async function sendStaffReply(
  conversationId: string,
  content: string,
): Promise<StaffReplyResult> {
  const id = UUID.parse(conversationId)
  const { error } = await getSupabase()
    .rpc('send_staff_reply', {
      p_conversation_id: id,
      p_content: content,
      p_staff_token: await staffTokenForDatabase(),
    })
    .single()
  if (error) {
    const known = error.code === 'P0001' ? KNOWN[error.message] : undefined
    if (known) return known
    throw new Error(`send_staff_reply failed: ${error.code}`)
  }
  return { ok: true }
}
