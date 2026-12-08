import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STAFF_SESSION_TTL_MS } from './constants'
import { sha256 } from './crypto'

/*
 * Exercises the real session logic with the database replaced by an
 * in-memory store that follows the same contract as store.ts and the SQL
 * function begin_login_attempt (count prior failures, then record).
 */

// ---------------------------------------------------------------- fakes
const jar = new Map<
  string,
  { value: string; options?: Record<string, unknown> }
>()
let requestHeaders = new Headers()

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.has(name) ? { name, value: jar.get(name)!.value } : undefined,
    set: (name: string, value: string, options?: Record<string, unknown>) =>
      jar.set(name, { value, options }),
    delete: (name: string) => jar.delete(name),
  }),
  headers: async () => requestHeaders,
}))

class RedirectError extends Error {}
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new RedirectError(url)
  },
}))

const db = {
  sessions: new Map<string, { id: string; expiresAt: Date }>(),
  attempts: [] as {
    id: number
    ipHash: string
    succeeded: boolean
    at: number
  }[],
  failNextDelete: false,
  failLookups: false,
}

vi.mock('./store', () => ({
  authStore: {
    // Like the real query, but deliberately WITHOUT the expiry filter, so
    // the test proves session.ts re-checks expiry itself.
    findSession: async (hash: string) => {
      if (db.failLookups) throw new Error('db down')
      return db.sessions.get(hash) ?? null
    },
    insertSession: async (hash: string, expiresAt: Date) => {
      db.sessions.set(hash, { id: `s${db.sessions.size + 1}`, expiresAt })
    },
    deleteSession: async (hash: string) => {
      if (db.failNextDelete) {
        db.failNextDelete = false
        throw new Error('delete failed')
      }
      db.sessions.delete(hash)
    },
    beginLoginAttempt: async (ipHash: string, windowSeconds: number) => {
      const since = Date.now() - windowSeconds * 1000
      const failures = db.attempts.filter((a) => !a.succeeded && a.at >= since)
      const attempt = {
        id: db.attempts.length + 1,
        ipHash,
        succeeded: false,
        at: Date.now(),
      }
      db.attempts.push(attempt)
      return {
        attemptId: attempt.id,
        ipFailures: failures.filter((a) => a.ipHash === ipHash).length,
        globalFailures: failures.length,
      }
    },
    markLoginSucceeded: async (id: number) => {
      const a = db.attempts.find((x) => x.id === id)
      if (a) a.succeeded = true
    },
    purgeExpired: async () => {},
  },
}))

const {
  attemptStaffLogin,
  destroyStaffSession,
  getStaffSession,
  requireStaff,
} = await import('./session')
const { STAFF_COOKIE } = await import('./constants')

const PASSWORD = 'correct horse battery staple'

beforeEach(() => {
  jar.clear()
  db.sessions.clear()
  db.attempts.length = 0
  db.failNextDelete = false
  db.failLookups = false
  requestHeaders = new Headers()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-01T09:00:00Z'))
  vi.unstubAllEnvs()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

async function loginOk() {
  const result = await attemptStaffLogin(PASSWORD, PASSWORD)
  expect(result).toEqual({ ok: true })
  return jar.get(STAFF_COOKIE)!.value
}

// ---------------------------------------------------------------- tests
describe('session validation', () => {
  it('rejects requests with no cookie or a malformed token', async () => {
    expect(await getStaffSession()).toBeNull()
    jar.set(STAFF_COOKIE, { value: "' or 1=1 --" })
    expect(await getStaffSession()).toBeNull()
  })

  it('accepts a live session and stores only the token hash', async () => {
    const token = await loginOk()
    expect(db.sessions.has(token)).toBe(false)
    expect(db.sessions.has(sha256(token))).toBe(true)
    expect(await getStaffSession()).not.toBeNull()
  })

  it('sets a HttpOnly, SameSite=Strict cookie that expires with the session', async () => {
    await loginOk()
    const { options } = jar.get(STAFF_COOKIE)!
    expect(options).toMatchObject({
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
    })
    expect((options!.expires as Date).getTime()).toBe(
      Date.now() + STAFF_SESSION_TTL_MS,
    )
  })

  it('rejects an expired session even if the database returns the row', async () => {
    await loginOk()
    vi.setSystemTime(Date.now() + STAFF_SESSION_TTL_MS + 1)
    expect(await getStaffSession()).toBeNull()
    await expect(requireStaff()).rejects.toThrow('/staff/login')
  })

  it('accepts a session one millisecond before expiry', async () => {
    await loginOk()
    vi.setSystemTime(Date.now() + STAFF_SESSION_TTL_MS - 1)
    expect(await getStaffSession()).not.toBeNull()
  })

  it('rejects a revoked session (row deleted) even with the original cookie', async () => {
    const token = await loginOk()
    db.sessions.delete(sha256(token))
    expect(await getStaffSession()).toBeNull()
  })

  it('fails closed when the database is unavailable', async () => {
    await loginOk()
    db.failLookups = true
    expect(await getStaffSession()).toBeNull()
    await expect(requireStaff()).rejects.toBeInstanceOf(RedirectError)
  })
})

describe('logout', () => {
  it('deletes the database session and the cookie; the old token is dead', async () => {
    const token = await loginOk()
    await destroyStaffSession()
    expect(db.sessions.size).toBe(0)
    expect(jar.has(STAFF_COOKIE)).toBe(false)

    // Replaying the captured token after logout does not authorise.
    jar.set(STAFF_COOKIE, { value: token })
    expect(await getStaffSession()).toBeNull()
  })

  it('keeps the cookie and reports failure if the revoke fails', async () => {
    await loginOk()
    db.failNextDelete = true
    await expect(destroyStaffSession()).rejects.toThrow('delete failed')
    expect(jar.has(STAFF_COOKIE)).toBe(true)
    expect(db.sessions.size).toBe(1)
  })
})

describe('login throttling', () => {
  it('blocks the 6th attempt after 5 failures, even with the right password', async () => {
    for (let i = 0; i < 5; i++) {
      expect(await attemptStaffLogin('wrong', PASSWORD)).toEqual({
        ok: false,
        reason: 'invalid',
      })
    }
    expect(await attemptStaffLogin(PASSWORD, PASSWORD)).toEqual({
      ok: false,
      reason: 'throttled',
    })
    expect(db.sessions.size).toBe(0)
  })

  it('cannot be bypassed by rotating spoofed IP headers outside Vercel', async () => {
    for (let i = 0; i < 5; i++) {
      requestHeaders = new Headers({
        'x-forwarded-for': `10.0.0.${i}`,
        'x-real-ip': `10.0.1.${i}`,
      })
      await attemptStaffLogin('wrong', PASSWORD)
    }
    requestHeaders = new Headers({ 'x-forwarded-for': '203.0.113.99' })
    expect(await attemptStaffLogin(PASSWORD, PASSWORD)).toMatchObject({
      reason: 'throttled',
    })
  })

  it('on Vercel, the global cap stops attackers rotating real IPs', async () => {
    vi.stubEnv('VERCEL', '1')
    for (let i = 0; i < 50; i++) {
      requestHeaders = new Headers({ 'x-real-ip': `198.51.100.${i}` })
      await attemptStaffLogin('wrong', PASSWORD)
    }
    requestHeaders = new Headers({ 'x-real-ip': '192.0.2.1' })
    expect(await attemptStaffLogin(PASSWORD, PASSWORD)).toMatchObject({
      reason: 'throttled',
    })
  })

  it('failures older than the 15-minute window stop counting', async () => {
    for (let i = 0; i < 5; i++) await attemptStaffLogin('wrong', PASSWORD)
    vi.setSystemTime(Date.now() + 15 * 60 * 1000 + 1)
    expect(await attemptStaffLogin(PASSWORD, PASSWORD)).toEqual({ ok: true })
  })

  it('a successful login is not counted as a failure', async () => {
    await loginOk()
    expect(db.attempts.filter((a) => !a.succeeded)).toHaveLength(0)
  })
})
