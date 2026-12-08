/**
 * Shared by proxy.ts and the session code. Kept free of imports so the proxy
 * stays light.
 *
 * In production the cookie uses the `__Host-` prefix: the browser then only
 * accepts it over HTTPS, for path "/", with no Domain attribute.
 */
export const STAFF_COOKIE =
  process.env.NODE_ENV === 'production' ? '__Host-tw_staff' : 'tw_staff'

/** Absolute session lifetime: one working day. */
export const STAFF_SESSION_TTL_MS = 8 * 60 * 60 * 1000

/** Login throttling window and limits. */
export const LOGIN_WINDOW_MS = 15 * 60 * 1000
export const LOGIN_MAX_FAILURES_PER_IP = 5
export const LOGIN_MAX_FAILURES_GLOBAL = 50
