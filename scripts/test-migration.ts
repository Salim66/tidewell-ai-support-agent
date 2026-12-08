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

async function freshDatabase(extraSql = ''): Promise<PGlite> {
  const db = new PGlite() // in-memory only
  await db.exec(stripPsql(read('supabase/tests/setup-roles.sql')))
  await db.exec(read('supabase/migrations/0001_init.sql') + extraSql)
  return db
}

async function runChecks(db: PGlite) {
  const results: { name: string; ok: boolean; error?: string }[] = []
  for (const s of sections(read('supabase/tests/schema.test.sql'))) {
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

  const passed = results.filter((r) => r.ok).length
  console.log(
    `\n${passed}/${results.length} checks passed; negative control ${controlOk ? 'passed' : 'FAILED'}.`,
  )
  console.log(
    'Not validated here: real concurrency (PGlite is single-connection),\n' +
      'Supabase roles/API/default grants (emulated by setup-roles.sql).',
  )
  if (passed !== results.length || !controlOk) process.exit(1)
}

main().catch((err) => {
  console.error(
    'Migration test crashed:',
    err instanceof Error ? err.message : err,
  )
  process.exit(1)
})
