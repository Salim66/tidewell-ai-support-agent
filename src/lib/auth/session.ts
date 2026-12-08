import 'server-only'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { cache } from 'react'
import { logger } from '@/lib/logger'
import { clientIpForThrottling, isTrustedProxyEnvironment } from './client-ip'
import {
  LOGIN_WINDOW_MS,
  STAFF_COOKIE,
  STAFF_SESSION_TTL_MS,
} from './constants'
import {
  generateSessionToken,
  isLoginAllowed,
  passwordsMatch,
  sha256,
} from './crypto'
import { authStore } from './store'

/**
 * Staff session data-access layer.
 *
 * proxy.ts only does an optimistic "is there a cookie?" redirect. The real
 * check is here and must be called by every staff page, server action and
 * route handler: `requireStaff()` (pages, actions) or `getStaffSession()`
 * (route handlers, which answer 401 themselves).
 *
 * A session authorises a request only if its row exists (not revoked) AND
 * its expiry is in the future. Expiry is checked in the query and again
 * here, so a clock or query mistake cannot extend a session.
 */

export interface StaffSession {
  id: string
  expiresAt: Date
}

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/

export const getStaffSession = cache(async (): Promise<StaffSession | null> => {
  const token = (await cookies()).get(STAFF_COOKIE)?.value
  if (!token || !TOKEN_SHAPE.test(token)) return null

  try {
    const row = await authStore.findSession(sha256(token))
    if (!row || row.expiresAt.getTime() <= Date.now()) return null
    return row
  } catch (err) {
    logger.error('staff_session.lookup_failed', err)
    return null // fail closed
  }
})

export async function requireStaff(): Promise<StaffSession> {
  const session = await getStaffSession()
  if (!session) redirect('/staff/login')
  return session
}

async function createStaffSession(): Promise<void> {
  const token = generateSessionToken()
  const expiresAt = new Date(Date.now() + STAFF_SESSION_TTL_MS)
  await authStore.insertSession(sha256(token), expiresAt)

  ;(await cookies()).set(STAFF_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    expires: expiresAt,
  })
}

/**
 * Revokes the session in the database first, then clears the cookie.
 * If the database delete fails this throws and the cookie is kept, so the
 * user sees an error and can retry instead of believing they signed out
 * while the token stays valid.
 */
export async function destroyStaffSession(): Promise<void> {
  const store = await cookies()
  const token = store.get(STAFF_COOKIE)?.value
  if (token) await authStore.deleteSession(sha256(token))
  store.delete(STAFF_COOKIE)
}

export type LoginResult =
  { ok: true } | { ok: false; reason: 'throttled' | 'invalid' }

export async function attemptStaffLogin(
  password: string,
  expectedPassword: string,
): Promise<LoginResult> {
  const ip = clientIpForThrottling(await headers(), isTrustedProxyEnvironment())
  const ipHash = sha256(`tidewell-login:${ip}`)

  // Recorded as a failure before the password is even checked; marked
  // succeeded below only if it is right. Throws (fails closed) on DB error.
  const attempt = await authStore.beginLoginAttempt(
    ipHash,
    LOGIN_WINDOW_MS / 1000,
  )
  if (
    !isLoginAllowed({
      forIp: attempt.ipFailures,
      global: attempt.globalFailures,
    })
  ) {
    logger.warn('staff_login.throttled')
    return { ok: false, reason: 'throttled' }
  }

  if (!passwordsMatch(password, expectedPassword)) {
    logger.warn('staff_login.failed')
    return { ok: false, reason: 'invalid' }
  }

  await authStore.markLoginSucceeded(attempt.attemptId)
  await createStaffSession()
  logger.info('staff_login.succeeded')

  authStore
    .purgeExpired(new Date())
    .catch((err) => logger.error('staff_auth.purge_failed', err))
  return { ok: true }
}
