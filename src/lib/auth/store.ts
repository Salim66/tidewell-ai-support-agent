import 'server-only'
import { getSupabase } from '@/lib/db/supabase'

/**
 * Database access for staff auth. Every function throws on a database
 * error, so callers fail closed instead of treating "error" as "no rows".
 */

export interface StoredSession {
  id: string
  expiresAt: Date
}

export interface LoginAttempt {
  attemptId: number
  ipFailures: number
  globalFailures: number
}

export const authStore = {
  async findSession(tokenHash: string): Promise<StoredSession | null> {
    const { data, error } = await getSupabase()
      .from('staff_sessions')
      .select('id, expires_at')
      .eq('token_hash', tokenHash)
      .gt('expires_at', new Date().toISOString())
      .maybeSingle()
    if (error) throw new Error(`session lookup failed: ${error.code}`)
    return data ? { id: data.id, expiresAt: new Date(data.expires_at) } : null
  },

  async insertSession(tokenHash: string, expiresAt: Date): Promise<void> {
    const { error } = await getSupabase()
      .from('staff_sessions')
      .insert({ token_hash: tokenHash, expires_at: expiresAt.toISOString() })
    if (error) throw new Error(`session insert failed: ${error.code}`)
  },

  async deleteSession(tokenHash: string): Promise<void> {
    const { error } = await getSupabase()
      .from('staff_sessions')
      .delete()
      .eq('token_hash', tokenHash)
    if (error) throw new Error(`session delete failed: ${error.code}`)
  },

  /** Atomic: records the attempt and returns prior failures (see SQL). */
  async beginLoginAttempt(
    ipHash: string,
    windowSeconds: number,
  ): Promise<LoginAttempt> {
    const { data, error } = await getSupabase()
      .rpc('begin_login_attempt', {
        p_ip_hash: ipHash,
        p_window_seconds: windowSeconds,
      })
      .single<{
        attempt_id: number
        ip_failures: number
        global_failures: number
      }>()
    if (error || !data) throw new Error(`login attempt failed: ${error?.code}`)
    return {
      attemptId: data.attempt_id,
      ipFailures: data.ip_failures,
      globalFailures: data.global_failures,
    }
  },

  async markLoginSucceeded(attemptId: number): Promise<void> {
    const { error } = await getSupabase()
      .from('staff_login_attempts')
      .update({ succeeded: true })
      .eq('id', attemptId)
    if (error) throw new Error(`login attempt update failed: ${error.code}`)
  },

  async purgeExpired(now: Date): Promise<void> {
    const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000)
    const db = getSupabase()
    await Promise.all([
      db.from('staff_sessions').delete().lt('expires_at', now.toISOString()),
      db
        .from('staff_login_attempts')
        .delete()
        .lt('created_at', dayAgo.toISOString()),
    ])
  },
}
