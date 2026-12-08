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
