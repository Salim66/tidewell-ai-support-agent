import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  createTestDatabase,
  TEST_STAFF_PASSWORD,
  type TestDatabase,
} from '@/test/pglite-supabase'

/*
 * Staff auth against the REAL SQL of proposal 0004, in an in-memory PGlite
 * database, called as authenticator -> service_role like PostgREST.
 */

const h = vi.hoisted(() => ({
  db: null as unknown as TestDatabase,
  jar: new Map<string, { value: string; options?: Record<string, unknown> }>(),
  headers: new Headers(),
}))

vi.mock('@/lib/db/supabase', () => ({ getSupabase: () => h.db.client }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      h.jar.has(name) ? { name, value: h.jar.get(name)!.value } : undefined,
    set: (name: string, value: string, options?: Record<string, unknown>) =>
      h.jar.set(name, { value, options }),
    delete: (name: string) => h.jar.delete(name),
  }),
  headers: async () => h.headers,
}))
class RedirectError extends Error {}
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new RedirectError(url)
  },
}))

const {
  attemptStaffLogin,
  destroyStaffSession,
  getStaffSession,
  requireStaff,
} = await import('./session')
const { STAFF_COOKIE, STAFF_SESSION_TTL_MS, STAFF_TOKEN_SHAPE } =
  await import('./constants')

beforeAll(async () => {
  h.db = await createTestDatabase()
}, 60_000)

beforeEach(async () => {
  h.jar.clear()
  h.headers = new Headers()
  h.db.setFailing(false)
  // TEST-ONLY owner cleanup so login limits from one test do not leak.
  await h.db.asOwner('delete from tidewell.staff_login_attempts')
})
afterEach(() => vi.unstubAllEnvs())

async function loginOk(): Promise<string> {
  expect(await attemptStaffLogin(TEST_STAFF_PASSWORD)).toEqual({ ok: true })
  return h.jar.get(STAFF_COOKIE)!.value
}

describe('staff login (staff_login)', () => {
  it('creates a session and a secure cookie with the database expiry', async () => {
    const before = Date.now()
    const token = await loginOk()
    expect(token).toMatch(STAFF_TOKEN_SHAPE)
    const { options } = h.jar.get(STAFF_COOKIE)!
    expect(options).toMatchObject({
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
      secure: false,
    })
    const expires = (options!.expires as Date).getTime()
    expect(expires).toBeGreaterThan(before + STAFF_SESSION_TTL_MS - 60_000)
    expect(expires).toBeLessThan(Date.now() + STAFF_SESSION_TTL_MS + 60_000)
    expect(await getStaffSession()).not.toBeNull()
  })

  it('marks the cookie Secure in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    await attemptStaffLogin(TEST_STAFF_PASSWORD)
    const [entry] = [...h.jar.values()]
    expect(entry!.options).toMatchObject({
      secure: true,
      httpOnly: true,
      sameSite: 'strict',
    })
  })

  it('a wrong password creates no session and no cookie, but is counted', async () => {
    expect(await attemptStaffLogin('not the password')).toEqual({
      ok: false,
      reason: 'invalid',
    })
    expect(h.jar.size).toBe(0)
    const n = await h.db.asOwner<{ n: number }>(
      'select count(*)::int as n from tidewell.staff_login_attempts where not succeeded',
    )
    expect(n.rows[0]!.n).toBe(1)
  })

  it('throttles after 5 failures, even with the right password', async () => {
    for (let i = 0; i < 5; i++) await attemptStaffLogin('wrong')
    expect(await attemptStaffLogin(TEST_STAFF_PASSWORD)).toEqual({
      ok: false,
      reason: 'throttled',
    })
    expect(h.jar.size).toBe(0)
  })

  it('spoofed forwarding headers do not give a fresh allowance off Vercel', async () => {
    for (let i = 0; i < 5; i++) {
      h.headers = new Headers({
        'x-forwarded-for': `10.0.0.${i}`,
        'x-real-ip': `10.1.0.${i}`,
      })
      await attemptStaffLogin('wrong')
    }
    h.headers = new Headers({ 'x-forwarded-for': '203.0.113.7' })
    expect(await attemptStaffLogin(TEST_STAFF_PASSWORD)).toMatchObject({
      reason: 'throttled',
    })
  })
})

describe('session checks (staff_session_check)', () => {
  it('rejects a missing or malformed cookie without asking the database', async () => {
    const callsBefore = h.db.calls.length
    expect(await getStaffSession()).toBeNull()
    h.jar.set(STAFF_COOKIE, { value: "' or 1=1 --" })
    expect(await getStaffSession()).toBeNull()
    expect(h.db.calls.length).toBe(callsBefore)
  })

  it('rejects a fabricated token of the right shape', async () => {
    h.jar.set(STAFF_COOKIE, { value: 'A'.repeat(43) })
    expect(await getStaffSession()).toBeNull()
    await expect(requireStaff()).rejects.toBeInstanceOf(RedirectError)
  })

  it('rejects an expired session', async () => {
    const token = 'E'.repeat(43)
    await h.db.asOwner(
      `insert into tidewell.staff_sessions (token_hash, created_at, expires_at)
       values (tidewell.token_hash($1), now() - interval '9 hours', now() - interval '1 hour')`,
      [token],
    )
    h.jar.set(STAFF_COOKIE, { value: token })
    expect(await getStaffSession()).toBeNull()
  })

  it('fails closed when the database is unavailable', async () => {
    await loginOk()
    h.db.setFailing(true)
    expect(await getStaffSession()).toBeNull()
    await expect(requireStaff()).rejects.toBeInstanceOf(RedirectError)
    await expect(attemptStaffLogin(TEST_STAFF_PASSWORD)).rejects.toThrow(
      'staff_login failed',
    )
  })
})

describe('logout (staff_logout)', () => {
  it('revokes in the database, clears the cookie, and the old token is dead', async () => {
    const token = await loginOk()
    await destroyStaffSession()
    expect(h.jar.has(STAFF_COOKIE)).toBe(false)
    h.jar.set(STAFF_COOKIE, { value: token })
    expect(await getStaffSession()).toBeNull()
    const row = await h.db.asOwner<{ revoked: boolean }>(
      'select revoked_at is not null as revoked from tidewell.staff_sessions where token_hash = tidewell.token_hash($1)',
      [token],
    )
    expect(row.rows[0]!.revoked).toBe(true)
  })

  it('keeps the cookie and reports failure if the revoke fails', async () => {
    const token = await loginOk()
    h.db.setFailing(true)
    await expect(destroyStaffSession()).rejects.toThrow('staff_logout failed')
    expect(h.jar.get(STAFF_COOKIE)!.value).toBe(token)
    h.db.setFailing(false)
    expect(await getStaffSession()).not.toBeNull()
  })
})

describe('no direct table access and no secrets in logs', () => {
  it('uses only database functions for staff auth', async () => {
    const start = h.db.calls.length
    const token = await loginOk()
    await getStaffSession()
    await destroyStaffSession()
    h.jar.set(STAFF_COOKIE, { value: token })
    await getStaffSession()
    const used = h.db.calls.slice(start)
    expect(used.every((c) => c.kind === 'rpc')).toBe(true)
    expect(new Set(used.map((c) => c.name))).toEqual(
      new Set([
        'staff_login',
        'staff_session_check',
        'staff_logout',
        'purge_security_logs',
      ]),
    )
  })

  it('never logs the password or the token, on success or failure', async () => {
    const lines: string[] = []
    const spies = (['info', 'warn', 'error', 'log'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...args) => {
        lines.push(args.map(String).join(' '))
      }),
    )
    try {
      await attemptStaffLogin('wrong-secret-attempt')
      const token = await loginOk()
      h.db.setFailing(true)
      await getStaffSession()
      await attemptStaffLogin(TEST_STAFF_PASSWORD).catch(() => undefined)
      await destroyStaffSession().catch(() => undefined)
      h.db.setFailing(false)
      const all = lines.join('\n')
      expect(lines.length).toBeGreaterThan(0)
      for (const secret of [
        TEST_STAFF_PASSWORD,
        'wrong-secret-attempt',
        token,
      ]) {
        expect(all).not.toContain(secret)
      }
    } finally {
      spies.forEach((s) => s.mockRestore())
    }
  })
})
