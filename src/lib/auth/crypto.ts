import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  LOGIN_MAX_FAILURES_GLOBAL,
  LOGIN_MAX_FAILURES_PER_IP,
} from './constants'

/** 256-bit random session token for the cookie. */
export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url')
}

/** Only this hash is stored in the database, never the token itself. */
export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/**
 * Constant-time password check. Both sides are hashed first so the
 * comparison does not leak the password length.
 */
export function passwordsMatch(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given, 'utf8').digest()
  const b = createHash('sha256').update(expected, 'utf8').digest()
  return timingSafeEqual(a, b)
}

/** Decides whether another login attempt is allowed. Pure, for testing. */
export function isLoginAllowed(failures: {
  forIp: number
  global: number
}): boolean {
  return (
    failures.forIp < LOGIN_MAX_FAILURES_PER_IP &&
    failures.global < LOGIN_MAX_FAILURES_GLOBAL
  )
}
