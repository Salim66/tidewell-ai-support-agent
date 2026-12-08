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
  /status:\s*['"]confirmed['"]/,
  /['"]confirmed['"]/,
]

describe('eligible is not confirmed', () => {
  it('no application code claims or sets a confirmed booking', () => {
    const hits: string[] = []
    // src/lib/staff/ is the staff-only path where a booking really becomes
    // 'confirmed' (tidewell.confirm_booking, live staff session required).
    // integration-guards.test.ts keeps customer and agent code from
    // importing it.
    const staffOnly = join(root, 'src', 'lib', 'staff')
    for (const f of sourceFiles(join(root, 'src')).filter(
      (x) => !x.startsWith(staffOnly),
    )) {
      // Comments may discuss confirmation; only code and strings count.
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
