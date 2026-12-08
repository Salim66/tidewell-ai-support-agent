/**
 * Shared by proxy.ts and the session code. Kept free of imports so the proxy
 * stays light.
 *
 * In production the cookie uses the `__Host-` prefix: the browser then only
 * accepts it over HTTPS, for path "/", with no Domain attribute.
 */
export const STAFF_COOKIE =
  process.env.NODE_ENV === 'production' ? '__Host-tw_staff' : 'tw_staff'

/**
 * Session lifetime. The database (staff_login) decides the real expiry and
 * returns it; this mirrors it (8 hours) for documentation and tests.
 */
export const STAFF_SESSION_TTL_MS = 8 * 60 * 60 * 1000

/** Shape of a session token: 256 random bits, base64url, no padding. */
export const STAFF_TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/
