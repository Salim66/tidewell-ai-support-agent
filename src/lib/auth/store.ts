import 'server-only'
import { z } from 'zod'
import { getSupabase } from '@/lib/db/supabase'
import { STAFF_TOKEN_SHAPE } from './constants'

/**
 * Staff authentication, entirely through database functions (proposal
 * 0004). The application never reads or writes staff_sessions,
 * staff_credentials or staff_login_attempts directly; it cannot.
 *
 * Errors are reported by code only: messages from the database or from
 * response parsing could contain values, and a value here may be a token.
 * Every function throws on any unexpected response, so callers fail closed.
 */

const toDate = (v: unknown) => (v instanceof Date ? v : new Date(String(v)))

const loginRow = z.object({
  status: z.enum(['ok', 'invalid', 'throttled', 'invalid_request']),
  token: z.string().nullable(),
  expires_at: z.unknown(),
})

const checkRow = z.object({
  valid: z.boolean(),
  expires_at: z.unknown(),
})

export type LoginOutcome =
  | { status: 'ok'; token: string; expiresAt: Date }
  | { status: 'invalid' | 'throttled' }

class StaffAuthError extends Error {}
const fail = (what: string, code?: string): never => {
  throw new StaffAuthError(`${what} failed: ${code ?? 'unexpected_response'}`)
}

export const staffAuthDb = {
  /** staff_login(p_password, p_client_key): bcrypt check + limits + session. */
  async login(password: string, clientKey: string): Promise<LoginOutcome> {
    const { data, error } = await getSupabase()
      .rpc('staff_login', { p_password: password, p_client_key: clientKey })
      .single()
    if (error) return fail('staff_login', error.code)
    const row = loginRow.safeParse(data)
    if (!row.success) return fail('staff_login')
    const { status, token, expires_at } = row.data
    if (status === 'ok') {
      if (!token || !STAFF_TOKEN_SHAPE.test(token) || expires_at == null) {
        return fail('staff_login')
      }
      return { status, token, expiresAt: toDate(expires_at) }
    }
    if (status === 'invalid_request')
      return fail('staff_login', 'invalid_request')
    return { status }
  },

  /** staff_session_check(p_token): exists, not revoked, not expired. */
  async check(
    token: string,
  ): Promise<{ valid: boolean; expiresAt: Date | null }> {
    const { data, error } = await getSupabase()
      .rpc('staff_session_check', { p_token: token })
      .single()
    if (error) return fail('staff_session_check', error.code)
    const row = checkRow.safeParse(data)
    if (!row.success) return fail('staff_session_check')
    return {
      valid: row.data.valid,
      expiresAt:
        row.data.expires_at == null ? null : toDate(row.data.expires_at),
    }
  },

  /** staff_logout(p_token): revokes; true if a live session was revoked. */
  async logout(token: string): Promise<boolean> {
    const { data, error } = await getSupabase().rpc('staff_logout', {
      p_token: token,
    })
    if (error) return fail('staff_logout', error.code)
    if (typeof data !== 'boolean') return fail('staff_logout')
    return data
  },

  /** purge_security_logs(): removes only rows outside every limit window. */
  async purge(): Promise<void> {
    const { error } = await getSupabase().rpc('purge_security_logs')
    if (error) fail('purge_security_logs', error.code)
  },
}
