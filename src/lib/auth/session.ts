import 'server-only'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { cache } from 'react'
import { logger } from '@/lib/logger'
import { clientKeyFor } from './client-ip'
import { STAFF_COOKIE, STAFF_TOKEN_SHAPE } from './constants'
import { staffAuthDb } from './store'

/**
 * Staff session data-access layer.
 *
 * proxy.ts only does an optimistic "is there a cookie?" redirect. The real
 * check is here, in the database (staff_session_check), and must be called
 * by every staff page, server action and route handler: `requireStaff()`
 * (pages, actions) or `getStaffSession()` (route handlers answer 401).
 *
 * The raw token exists only in the HttpOnly cookie and in calls to the
 * database functions. It is never logged, never returned to a client
 * component and never given to the AI agent.
 */

export interface StaffSession {
  expiresAt: Date
}

async function cookieToken(): Promise<string | null> {
  const token = (await cookies()).get(STAFF_COOKIE)?.value
  return token && STAFF_TOKEN_SHAPE.test(token) ? token : null
}

export const getStaffSession = cache(async (): Promise<StaffSession | null> => {
  const token = await cookieToken()
  if (!token) return null
  try {
    const { valid, expiresAt } = await staffAuthDb.check(token)
    if (!valid || !expiresAt || expiresAt.getTime() <= Date.now()) return null
    return { expiresAt }
  } catch (err) {
    logger.error('staff_session.check_failed', err)
    return null // fail closed
  }
})

export async function requireStaff(): Promise<StaffSession> {
  const session = await getStaffSession()
  if (!session) redirect('/staff/login')
  return session
}

/**
 * For staff-only database functions (confirm_booking, cancel_booking_staff)
 * that check the session again themselves. Server-side only.
 */
export async function staffTokenForDatabase(): Promise<string> {
  await requireStaff()
  const token = await cookieToken()
  if (!token) redirect('/staff/login')
  return token
}

export type LoginResult =
  { ok: true } | { ok: false; reason: 'throttled' | 'invalid' }

/**
 * Password check, limits and session creation all happen in staff_login().
 * Throws (caller shows "unavailable") on any database problem.
 */
export async function attemptStaffLogin(
  password: string,
): Promise<LoginResult> {
  const clientKey = clientKeyFor('staff-login', await headers())
  const outcome = await staffAuthDb.login(password, clientKey)

  if (outcome.status !== 'ok') {
    logger.warn(
      outcome.status === 'throttled'
        ? 'staff_login.throttled'
        : 'staff_login.failed',
    )
    return { ok: false, reason: outcome.status }
  }

  ;(await cookies()).set(STAFF_COOKIE, outcome.token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    expires: outcome.expiresAt,
  })
  logger.info('staff_login.succeeded')

  staffAuthDb
    .purge()
    .catch((err) => logger.error('staff_auth.purge_failed', err))
  return { ok: true }
}

/**
 * Revokes the session in the database first (staff_logout), then clears
 * the cookie. If the revoke fails this throws and the cookie is kept, so
 * the user sees an error instead of believing they signed out while the
 * token still works.
 */
export async function destroyStaffSession(): Promise<void> {
  const store = await cookies()
  const token = store.get(STAFF_COOKIE)?.value
  if (token && STAFF_TOKEN_SHAPE.test(token)) await staffAuthDb.logout(token)
  store.delete(STAFF_COOKIE)
}
