/**
 * Validates supabase/migrations/0001_init.sql in a throwaway, in-memory
 * PostgreSQL (PGlite, Postgres compiled to WebAssembly).
 *
 *   npm run test:migration
 *
 * Isolation: no network, no files written, no env file loaded. Supabase
 * credentials are removed from this process before anything runs, so the
 * real project cannot be reached even by accident.
 *
 * What it cannot check (single connection, not Supabase): see the summary
 * printed at the end and supabase/tests/README.md.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'

for (const key of Object.keys(process.env)) {
  if (key.startsWith('SUPABASE_')) delete process.env[key]
}

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (path: string) => readFileSync(root + path, 'utf8')

/** Drops psql meta-commands (\set, \echo), which are not SQL. */
const stripPsql = (sql: string) =>
  sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith(String.fromCharCode(92)))
    .join('\n')

interface Section {
  name: string
  sql: string
}

function sections(sql: string): Section[] {
  return stripPsql(sql)
    .split(/^-- @check /m)
    .slice(1)
    .map((chunk) => {
      const newline = chunk.indexOf('\n')
      return { name: chunk.slice(0, newline).trim(), sql: chunk.slice(newline) }
    })
}

async function freshDatabase(
  extraSql = '',
  roles = 'supabase/tests/setup-roles.sql',
): Promise<PGlite> {
  // In-memory only. pgcrypto is bundled with Supabase (schema `extensions`).
  const db = new PGlite({ extensions: { pgcrypto } })
  await db.exec(stripPsql(read(roles)))
  await db.exec(read('supabase/migrations/0001_init.sql') + extraSql)
  return db
}

async function runChecks(db: PGlite, file = 'supabase/tests/schema.test.sql') {
  const results: { name: string; ok: boolean; error?: string }[] = []
  for (const s of sections(read(file))) {
    try {
      await db.exec(s.sql)
      results.push({ name: s.name, ok: true })
    } catch (err) {
      results.push({
        name: s.name,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      })
    }
    await db.exec('reset role') // never let one section's role leak
  }
  return results
}

async function main() {
  // 1. The real migration: every check must pass.
  const db = await freshDatabase()
  const version = (await db.query<{ v: string }>('select version() as v'))
    .rows[0]?.v
  const asserts = (
    await db.query<{ v: string }>(
      "select current_setting('plpgsql.check_asserts') as v",
    )
  ).rows[0]?.v
  console.log(`Engine: ${version?.split(' on ')[0]}`)
  console.log(`plpgsql.check_asserts = ${asserts}\n`)
  if (asserts !== 'on')
    throw new Error('ASSERT is disabled; checks would be vacuous')

  console.log('Migration applied. Checks:')
  const results = await runChecks(db)
  for (const r of results) {
    console.log(
      `  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n        ${r.error}`}`,
    )
  }
  await db.close()

  // 2. Negative control: a deliberately insecure variant must FAIL the
  //    security checks, proving they are not vacuous.
  const broken = await freshDatabase(`
    grant usage on schema tidewell to anon;
    grant select on tidewell.orders to anon;
    alter table tidewell.bookings disable row level security;
    create policy leak on tidewell.handoffs for select to anon using (true);
    alter table tidewell.bookings drop constraint bookings_no_sunday;
    drop index tidewell.bookings_technician_slot_uniq;
    drop index tidewell.bookings_customer_window_uniq;
  `)
  const brokenResults = await runChecks(broken)
  await broken.close()
  const mustFail = [
    'tables exist, RLS enabled, no policies, no extra tables',
    'grants: anon/authenticated have nothing, service_role has CRUD',
    'anon is refused at runtime (schema, table, function)',
    'indexes (incl. partial unique indexes)',
    'named check constraints exist',
    'booking: same customer twice in one window is duplicate_booking',
    'booking: Sunday and Saturday evening rejected by constraints',
    'booking: unique index blocks a direct duplicate slot insert',
  ]
  console.log('\nNegative control (insecure or broken variant must be caught):')
  let controlOk = true
  for (const name of mustFail) {
    const r = brokenResults.find((x) => x.name === name)
    const caught = r !== undefined && !r.ok
    controlOk &&= caught
    console.log(`  ${caught ? 'PASS' : 'FAIL'}  caught: ${name}`)
  }

  // 3. Known gap in 0001: two stale booking requests overbook a window
  //    whose only eligible technician is also needed by an unassigned job.
  const gapDb = await freshDatabase()
  const gap = await runChecks(gapDb, 'supabase/tests/gap-0001.test.sql')
  await gapDb.close()
  console.log(
    '\nKnown gap in 0001 (expected to be reproduced until 0002 is applied):',
  )
  for (const r of gap) {
    console.log(
      `  ${r.ok ? 'REPRODUCED' : 'NOT REPRODUCED'}  ${r.name}${r.ok ? '' : `\n        ${r.error}`}`,
    )
  }

  // 4. PROPOSED 0002 (not applied): applied on top of 0001 in PGlite only.
  const proposalDb = await freshDatabase(
    '\n' +
      read('supabase/proposals/0002_capacity_verification_booking_status.sql'),
  )
  const proposal = await runChecks(
    proposalDb,
    'supabase/tests/proposal-0002.test.sql',
  )
  await proposalDb.close()
  console.log('\nProposed 0002 (supabase/proposals/, NOT applied):')
  for (const r of proposal) {
    console.log(
      `  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n        ${r.error}`}`,
    )
  }

  // 5. PROPOSED 0002 + 0002a (not applied): the 0002 checks must still
  //    pass with the amendment, plus the amendment's own checks.
  const amendedDb = await freshDatabase(
    '\n' +
      read('supabase/proposals/0002_capacity_verification_booking_status.sql') +
      '\n' +
      read('supabase/proposals/0002a_harden_booking_writes.sql'),
  )
  const amended = [
    ...(await runChecks(amendedDb, 'supabase/tests/proposal-0002.test.sql')),
    ...(await runChecks(amendedDb, 'supabase/tests/proposal-0002a.test.sql')),
  ]
  await amendedDb.close()
  console.log('\nProposed 0002 + 0002a (supabase/proposals/, NOT applied):')
  for (const r of amended) {
    console.log(
      `  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n        ${r.error}`}`,
    )
  }

  // 6. PROPOSED 0003 (not applied) on 0001 + 0002 + 0002a, with the
  //    Supabase-like role layout (authenticator, memberships).
  const stack0002a =
    '\n' +
    read('supabase/proposals/0002_capacity_verification_booking_status.sql') +
    '\n' +
    read('supabase/proposals/0002a_harden_booking_writes.sql')
  const supabaseRoles = 'supabase/tests/setup-roles-supabase.sql'
  const p3Db = await freshDatabase(
    stack0002a +
      '\n' +
      read('supabase/proposals/0003_privilege_based_booking_security.sql'),
    supabaseRoles,
  )
  const p3 = await runChecks(p3Db, 'supabase/tests/proposal-0003.test.sql')
  await p3Db.close()
  console.log(
    '\nProposed 0003 on 0001+0002+0002a, Supabase-like roles (NOT applied):',
  )
  for (const r of p3) {
    console.log(
      `  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n        ${r.error}`}`,
    )
  }

  // Negative control: without 0003 the security checks must fail.
  const p3ControlDb = await freshDatabase(stack0002a, supabaseRoles)
  const p3Control = await runChecks(
    p3ControlDb,
    'supabase/tests/proposal-0003.test.sql',
  )
  await p3ControlDb.close()
  const p3MustFail = [
    'privileges: no write privilege on bookings for any API role, direct or inherited',
    'functions: SECURITY DEFINER, fixed search_path, owner, EXECUTE, no custom setting',
    'direct INSERT, UPDATE (every capacity field and status), DELETE, TRUNCATE fail as service_role',
    'no custom setting can bypass the privilege boundary',
    'cancellation only through cancel_booking, by staff or the customer',
  ]
  console.log(
    '\nNegative control for 0003 (same checks on 0002a only must fail):',
  )
  let p3ControlOk = true
  for (const name of p3MustFail) {
    const r = p3Control.find((x) => x.name === name)
    const caught = r !== undefined && !r.ok
    p3ControlOk &&= caught
    console.log(`  ${caught ? 'PASS' : 'FAIL'}  fails without 0003: ${name}`)
  }

  // 7. PROPOSED 0004 (not applied) on 0001..0003, Supabase-like roles.
  const stack0003 =
    stack0002a +
    '\n' +
    read('supabase/proposals/0003_privilege_based_booking_security.sql')
  const p4Db = await freshDatabase(
    stack0003 +
      '\n' +
      read(
        'supabase/proposals/0004_harden_staff_sessions_and_security_logs.sql',
      ),
    supabaseRoles,
  )
  const p4 = await runChecks(p4Db, 'supabase/tests/proposal-0004.test.sql')
  await p4Db.close()
  console.log(
    '\nProposed 0004 on 0001..0003, Supabase-like roles (NOT applied):',
  )
  for (const r of p4) {
    console.log(
      `  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n        ${r.error}`}`,
    )
  }
  const p4ControlDb = await freshDatabase(stack0003, supabaseRoles)
  const p4Control = await runChecks(
    p4ControlDb,
    'supabase/tests/proposal-0004.test.sql',
  )
  await p4ControlDb.close()
  const p4MustFail = [
    'privileges: security tables cannot be written (or sessions read) by API roles, directly or inherited',
    'functions: definer, fixed search_path, no PUBLIC EXECUTE, exact service_role surface',
    'direct session minting, revocation, counter resets and order edits fail as service_role',
  ]
  console.log(
    '\nNegative control for 0004 (same checks on 0003 only must fail):',
  )
  let p4ControlOk = true
  for (const name of p4MustFail) {
    const r = p4Control.find((x) => x.name === name)
    const caught = r !== undefined && !r.ok
    p4ControlOk &&= caught
    console.log(`  ${caught ? 'PASS' : 'FAIL'}  fails without 0004: ${name}`)
  }

  // 8. PROPOSED 0005 (not applied) on 0001..0004, Supabase-like roles.
  const stack0004 =
    stack0003 +
    '\n' +
    read(
      'supabase/proposals/0004_harden_staff_sessions_and_security_logs.sql',
    )
  const p5Db = await freshDatabase(
    stack0004 +
      '\n' +
      read(
        'supabase/proposals/0005_staff_replies_and_handoff_resolution.sql',
      ),
    supabaseRoles,
  )
  const p5 = await runChecks(p5Db, 'supabase/tests/proposal-0005.test.sql')
  await p5Db.close()
  console.log(
    '\nProposed 0005 on 0001..0004, Supabase-like roles (NOT applied):',
  )
  for (const r of p5) {
    console.log(
      `  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n        ${r.error}`}`,
    )
  }
  const p5ControlDb = await freshDatabase(stack0004, supabaseRoles)
  const p5Control = await runChecks(
    p5ControlDb,
    'supabase/tests/proposal-0005.test.sql',
  )
  await p5ControlDb.close()
  const p5MustFail = [
    "message_role: 'staff' added, existing user/assistant rows preserved",
    'functions: definer, fixed search_path, no PUBLIC/anon/authenticated EXECUTE, service_role only',
    'send_staff_reply: validates content, inserts atomically, bumps conversation counters',
    'resolve_handoff: requires a live session, only resolves an open handoff, keeps statuses consistent',
  ]
  console.log(
    '\nNegative control for 0005 (same checks on 0004 only must fail):',
  )
  let p5ControlOk = true
  for (const name of p5MustFail) {
    const r = p5Control.find((x) => x.name === name)
    const caught = r !== undefined && !r.ok
    p5ControlOk &&= caught
    console.log(`  ${caught ? 'PASS' : 'FAIL'}  fails without 0005: ${name}`)
  }

  const passed = results.filter((r) => r.ok).length
  const proposalPassed = proposal.filter((r) => r.ok).length
  const amendedPassed = amended.filter((r) => r.ok).length
  const p3Passed = p3.filter((r) => r.ok).length
  const p4Passed = p4.filter((r) => r.ok).length
  const p5Passed = p5.filter((r) => r.ok).length
  console.log(
    `\n${passed}/${results.length} checks passed; negative control ${controlOk ? 'passed' : 'FAILED'}; ` +
      `0002 proposal ${proposalPassed}/${proposal.length}; 0002+0002a ${amendedPassed}/${amended.length}; ` +
      `0003 ${p3Passed}/${p3.length}, 0003 negative control ${p3ControlOk ? 'passed' : 'FAILED'}; ` +
      `0004 ${p4Passed}/${p4.length}, 0004 negative control ${p4ControlOk ? 'passed' : 'FAILED'}; ` +
      `0005 ${p5Passed}/${p5.length}, 0005 negative control ${p5ControlOk ? 'passed' : 'FAILED'}.`,
  )
  console.log(
    'Not validated here: real concurrency (PGlite is single-connection: these\n' +
      'checks run transactions one after another and do NOT prove parallel\n' +
      'safety), and Supabase roles/API/default grants (emulated by setup-roles.sql).',
  )
  if (
    passed !== results.length ||
    !controlOk ||
    proposalPassed !== proposal.length ||
    amendedPassed !== amended.length ||
    p3Passed !== p3.length ||
    !p3ControlOk ||
    p4Passed !== p4.length ||
    !p4ControlOk ||
    p5Passed !== p5.length ||
    !p5ControlOk ||
    gap.some((r) => !r.ok)
  )
    process.exit(1)
}

main().catch((err) => {
  console.error(
    'Migration test crashed:',
    err instanceof Error ? err.message : err,
  )
  process.exit(1)
})
