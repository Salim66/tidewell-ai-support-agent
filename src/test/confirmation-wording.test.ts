import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Booking confirmation authority is an open client question. Until it is
 * answered, nothing a customer or the agent sees may call a booking
 * confirmed, and code must not create bookings with status 'confirmed'.
 */
const root = join(__dirname, '..', '..')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name))
      out.push(p)
  }
  return out
}

const CLAIMS = [
  /booking (is |has been |was )?confirmed/i,
  /confirmed (your )?booking/i,
  /your (visit|booking|appointment) is confirmed/i,
  // An object literal assigning the status, e.g. constructing an insert —
  // not a read/filter/display of the real enum value (.eq, .in, ===, a
  // staff-facing badge), which legitimately mention 'confirmed'.
  /status:\s*['"]confirmed['"]/,
]

describe('eligible is not confirmed', () => {
  it('no application code claims or sets a confirmed booking', () => {
    const hits: string[] = []
    // src/lib/staff/ and src/views/staff/ are the staff-only paths where a
    // booking really becomes 'confirmed' (tidewell.confirm_booking, a live
    // staff session, or the dashboard displaying the real status to staff).
    // integration-guards.test.ts keeps customer and agent code from
    // importing src/lib/staff/.
    const staffOnlyDirs = [
      join(root, 'src', 'lib', 'staff'),
      join(root, 'src', 'views', 'staff'),
    ]
    for (const f of sourceFiles(join(root, 'src')).filter(
      (x) => !staffOnlyDirs.some((d) => x.startsWith(d)),
    )) {
      // Comments may discuss confirmation in English prose; only code and
      // user-facing strings count. (The system prompt's own instruction —
      // "never say a visit is confirmed" — does not match any CLAIMS
      // pattern, since it is phrased as a negative, so it needs no
      // exemption here.)
      const text = readFileSync(f, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
      for (const re of CLAIMS) {
        if (re.test(text))
          hits.push(`${relative(root, f).split(sep).join('/')}: ${re}`)
      }
    }
    expect(hits).toEqual([])
  })

  it('the proposed migration stores new bookings as requested', () => {
    const sql = readFileSync(
      join(
        root,
        'supabase/proposals/0002_capacity_verification_booking_status.sql',
      ),
      'utf8',
    )
    expect(sql).toContain("alter column status set default 'requested'")
  })
})
