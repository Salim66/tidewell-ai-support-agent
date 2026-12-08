import 'server-only'
import { z } from 'zod'
import { staffTokenForDatabase } from '@/lib/auth/session'
import { getSupabase } from '@/lib/db/supabase'

/**
 * Staff handoff resolution, through tidewell.resolve_handoff (proposal
 * 0005), which re-checks the staff session and only resolves a currently
 * 'open' handoff (a duplicate or already-resolved call is refused, not a
 * silent no-op). Nothing here is reachable from the customer chat or the
 * AI agent.
 */

export type ResolveHandoffResult =
  | { ok: true }
  | { ok: false; reason: 'session_invalid' | 'not_open' }

const KNOWN: Record<string, ResolveHandoffResult> = {
  staff_session_invalid: { ok: false, reason: 'session_invalid' },
  handoff_not_open: { ok: false, reason: 'not_open' },
}

const UUID = z.uuid()

export async function resolveHandoffAsStaff(
  handoffId: string,
): Promise<ResolveHandoffResult> {
  const id = UUID.parse(handoffId)
  const { error } = await getSupabase()
    .rpc('resolve_handoff', {
      p_handoff_id: id,
      p_staff_token: await staffTokenForDatabase(),
    })
    .single()
  if (error) {
    const known = error.code === 'P0001' ? KNOWN[error.message] : undefined
    if (known) return known
    throw new Error(`resolve_handoff failed: ${error.code}`)
  }
  return { ok: true }
}
