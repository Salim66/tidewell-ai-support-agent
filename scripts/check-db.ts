/**
 * Read-only smoke test for Supabase: `npm run db:check`.
 * Confirms the service-role key works, every table in the `tidewell` schema
 * exists, and the anon role cannot read anything (if SUPABASE_ANON_KEY is
 * provided). It never writes.
 *
 * After proposal 0004, service_role is deliberately NOT allowed to read
 * staff_sessions (token hashes): "permission denied" there is a pass.
 */
import { createClient } from '@supabase/supabase-js'

const TABLES = [
  'orders',
  'order_internal_notes',
  'conversations',
  'messages',
  'bookings',
  'handoffs',
  'staff_sessions',
  'staff_login_attempts',
]

/** Tables service_role must not read once proposal 0004 is applied. */
const RESTRICTED_AFTER_0004 = new Set(['staff_sessions'])

async function main() {
  const url = process.env.SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !serviceKey) {
    throw new Error(
      'Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local',
    )
  }

  const admin = createClient(url, serviceKey, {
    db: { schema: 'tidewell' },
    auth: { persistSession: false },
  })
  let failed = 0

  for (const table of TABLES) {
    const { error, count } = await admin
      .from(table)
      .select('*', { count: 'exact', head: true })
    if (error && error.code === '42501' && RESTRICTED_AFTER_0004.has(table)) {
      console.log(
        `ok    ${table} (not readable by service_role, as intended by 0004)`,
      )
    } else if (error) {
      failed++
      console.log(`FAIL  ${table}: ${error.code}`)
    } else {
      console.log(`ok    ${table} (${count ?? 0} rows)`)
    }
  }

  const anonKey = process.env.SUPABASE_ANON_KEY
  if (anonKey) {
    const anon = createClient(url, anonKey, {
      db: { schema: 'tidewell' },
      auth: { persistSession: false },
    })
    for (const table of TABLES) {
      // Must be refused outright (no schema usage), not merely return
      // zero rows: an empty result could hide a missing grant revoke.
      const { error } = await anon.from(table).select('*').limit(1)
      const blocked = Boolean(error)
      if (!blocked) failed++
      console.log(`${blocked ? 'ok  ' : 'FAIL'}  anon cannot read ${table}`)
    }
  } else {
    console.log('skip  anon checks (set SUPABASE_ANON_KEY to run them)')
  }

  if (failed > 0) {
    console.log(`\n${failed} check(s) failed`)
    process.exit(1)
  }
  console.log('\nDatabase looks good.')
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
