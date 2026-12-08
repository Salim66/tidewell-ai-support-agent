import 'server-only'

/**
 * Lightweight rate limit for GET /api/chat (polling). This is NOT the
 * project's usual security boundary (that's always database-enforced —
 * see verify_order_access, staff_login, cancel_booking_customer). Polling
 * is read-only and the conversation id is an unguessable 128-bit value
 * (the same capability-URL model the rest of the customer chat already
 * relies on), so the actual risk here is API abuse/cost, not an auth
 * bypass — a proportionate, in-process limiter is enough.
 *
 * Caveat, documented rather than hidden: this state is per server
 * instance. On a single long-running process (local dev, a single
 * container) it works as described; on a platform that runs multiple
 * serverless instances concurrently (e.g. Vercel under load) each
 * instance has its own counters, so the effective limit is "per instance"
 * not "globally per client". A hardened version would move this into the
 * database (like every other limit in this project) — out of scope for a
 * read-only polling endpoint.
 */

const WINDOW_MS = 10_000
const MAX_PER_WINDOW = 8 // ~1 poll every 1.25s, generously above the client's own interval

interface Bucket {
  windowStart: number
  count: number
}

const buckets = new Map<string, Bucket>()

// Keeps the map from growing unboundedly over a long-running process.
const MAX_TRACKED_KEYS = 10_000

export function checkPollRateLimit(key: string): { allowed: boolean } {
  const now = Date.now()
  const existing = buckets.get(key)

  if (!existing || now - existing.windowStart >= WINDOW_MS) {
    if (buckets.size >= MAX_TRACKED_KEYS) buckets.clear()
    buckets.set(key, { windowStart: now, count: 1 })
    return { allowed: true }
  }

  if (existing.count >= MAX_PER_WINDOW) return { allowed: false }
  existing.count += 1
  return { allowed: true }
}
