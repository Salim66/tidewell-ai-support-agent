import { createHash } from 'node:crypto'

/**
 * Which client IP to throttle on.
 *
 * Request headers are attacker-controlled unless a trusted proxy sets them.
 * On Vercel, the platform overwrites `x-forwarded-for` / `x-real-ip` with the
 * real client address, so they are trusted only when running there
 * (`VERCEL=1`). Anywhere else every request lands in one shared bucket, so
 * rotating fake headers gains an attacker nothing.
 *
 * The global failure cap does not depend on headers at all.
 */
export const UNTRUSTED_BUCKET = 'untrusted-network'

export function clientIpForThrottling(
  headers: Pick<Headers, 'get'>,
  trustProxyHeaders: boolean,
): string {
  if (!trustProxyHeaders) return UNTRUSTED_BUCKET
  const ip =
    headers.get('x-real-ip')?.trim() ||
    headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return ip || UNTRUSTED_BUCKET
}

export function isTrustedProxyEnvironment(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.VERCEL === '1'
}

export type RateLimitPurpose = 'staff-login' | 'verify' | 'cancel' | 'poll'

/**
 * Client key for a database rate limit (staff_login, verify_order_access,
 * cancel_booking_customer). Derived ONLY on the server from the request
 * headers, with the trust rule above: never from the request body, query,
 * cookies or a client-chosen ID, so a new browser session or a forged
 * header cannot reset it. Off Vercel every request shares one key. Hashed
 * (64 hex characters, the format the database requires); no raw IP stored.
 */
export function clientKeyFor(
  purpose: RateLimitPurpose,
  headers: Pick<Headers, 'get'>,
  env: Record<string, string | undefined> = process.env,
): string {
  const ip = clientIpForThrottling(headers, isTrustedProxyEnvironment(env))
  return createHash('sha256')
    .update(`tidewell-${purpose}-client:${ip}`, 'utf8')
    .digest('hex')
}

/** Kept for existing callers: the identity-verification client key. */
export function verificationClientKey(
  headers: Pick<Headers, 'get'>,
  env: Record<string, string | undefined> = process.env,
): string {
  return clientKeyFor('verify', headers, env)
}
