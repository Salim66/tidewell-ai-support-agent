import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Static guards for the proposal-0004 boundary. They read the application
 * source (not tests) and fail if code starts writing security tables or
 * orders directly, calls superseded counter functions, routes order sync
 * through the Supabase client, or lets customer-facing code touch staff
 * tokens.
 */
const root = join(__dirname, '..', '..')

function files(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...files(p))
    else if (
      /\.(ts|tsx)$/.test(e.name) &&
      !/\.test\.tsx?$/.test(e.name) &&
      !p.includes(`${sep}test${sep}`)
    ) {
      out.push(p)
    }
  }
  return out
}

const source = [...files('src'), ...files('scripts')].map((f) => ({
  file: relative(root, join(root, f)).split(sep).join('/'),
  text: readFileSync(join(root, f), 'utf8'),
}))

const hits = (re: RegExp, only?: (f: string) => boolean) =>
  source
    .filter((s) => (!only || only(s.file)) && re.test(s.text))
    .map((s) => s.file)

describe('proposal 0004 boundary in application code', () => {
  it('never reads or writes staff/security tables directly', () => {
    expect(
      hits(
        /from\(\s*['"](staff_sessions|staff_credentials|staff_login_attempts|verification_attempts|cancellation_attempts)['"]/,
      ),
    ).toEqual([])
  })

  it('never calls the superseded counter functions', () => {
    expect(
      hits(
        /['"](begin_login_attempt|begin_verification_attempt|cancel_booking)['"]/,
      ),
    ).toEqual([])
  })

  it('never writes orders, notes or bookings directly', () => {
    expect(
      hits(
        /from\(\s*['"](orders|order_internal_notes|bookings)['"]\s*\)\s*\.\s*(insert|update|upsert|delete)/,
      ),
    ).toEqual([])
  })

  it('never syncs orders through the Supabase client or the service-role key', () => {
    expect(hits(/['"]sync_orders['"]/)).toEqual([])
    expect(
      hits(
        /sync_orders[\s\S]*SUPABASE_SERVICE_ROLE_KEY|SUPABASE_SERVICE_ROLE_KEY[\s\S]*sync_orders/,
      ),
    ).toEqual([])
  })

  it('keeps staff tokens out of customer-facing code', () => {
    const customer = (f: string) =>
      f.startsWith('src/lib/customer/') ||
      f.startsWith('src/lib/agent/') ||
      f.startsWith('src/views/chat/')
    expect(
      hits(
        // Identifiers and imports, not comments that merely mention a path.
        /STAFF_COOKIE|staffTokenForDatabase|from\s+['"]@\/lib\/(auth\/session|auth\/store|staff\/)/,
        customer,
      ),
    ).toEqual([])
  })

  it('reads the staff cookie only in the session module and the proxy', () => {
    expect(hits(/STAFF_COOKIE/).sort()).toEqual(
      [
        'src/lib/auth/constants.ts',
        'src/lib/auth/session.ts',
        'src/proxy.ts',
      ].sort(),
    )
  })

  it('has no staff password in the environment schema any more', () => {
    expect(hits(/STAFF_PASSWORD/)).toEqual([])
  })
})
