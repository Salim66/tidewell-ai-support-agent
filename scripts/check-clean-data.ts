/**
 * Proves the cleaned data fits the database schema: `npm run data:check`
 *
 * Loads data/clean/*.json into an in-memory PGlite database that has the
 * real migration applied, as service_role, so every column type, CHECK
 * constraint, enum and foreign key is enforced. Nothing touches Supabase:
 * SUPABASE_* variables are removed and no env file is read.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import type { CleanOrder, InternalNote } from '@/types/order'

for (const key of Object.keys(process.env)) {
  if (key.startsWith('SUPABASE_')) delete process.env[key]
}

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (p: string) => readFileSync(root + p, 'utf8')
const BACKSLASH = String.fromCharCode(92)
const stripPsql = (sql: string) =>
  sql
    .split('\n')
    .filter((l) => !l.trimStart().startsWith(BACKSLASH))
    .join('\n')

async function main() {
  let orders: CleanOrder[]
  let notes: InternalNote[]
  try {
    orders = JSON.parse(read('data/clean/orders.clean.json'))
    notes = JSON.parse(read('data/clean/order-notes.internal.json'))
  } catch {
    throw new Error('data/clean/ not found: run `npm run data:clean` first.')
  }

  const db = new PGlite()
  await db.exec(stripPsql(read('supabase/tests/setup-roles.sql')))
  await db.exec(read('supabase/migrations/0001_init.sql'))
  await db.exec('set role service_role')

  const failures: string[] = []
  for (const o of orders) {
    try {
      await db.query(
        `insert into tidewell.orders (order_id, customer_name, phone, phone_last4, email,
           address, neighbourhood, zone, appliance, issue, status, technician,
           scheduled_date, time_window, total_amount, paid, updated_at, raw, data_issues)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        [
          o.orderId,
          o.customerName,
          o.phone,
          o.phoneLast4,
          o.email,
          o.address,
          o.neighbourhood,
          o.zone,
          o.appliance,
          o.issue,
          o.status,
          o.technician,
          o.scheduledDate,
          o.timeWindow,
          o.totalAmount,
          o.paid,
          o.updatedAt,
          JSON.stringify(o.raw),
          o.dataIssues,
        ],
      )
    } catch (err) {
      failures.push(`${o.orderId}: ${err instanceof Error ? err.message : err}`)
    }
  }
  for (const n of notes) {
    try {
      await db.query(
        'insert into tidewell.order_internal_notes (order_id, note) values ($1, $2)',
        [n.orderId, n.note],
      )
    } catch (err) {
      failures.push(
        `note ${n.orderId}: ${err instanceof Error ? err.message : err}`,
      )
    }
  }

  const one = async (sql: string) =>
    Object.values(
      (await db.query<Record<string, unknown>>(sql)).rows[0] ?? {},
    )[0]
  const checks: [string, boolean][] = [
    ['every order inserted', failures.length === 0],
    [
      `order rows = ${orders.length}`,
      Number(await one('select count(*) from tidewell.orders')) ===
        orders.length,
    ],
    [
      `note rows = ${notes.length}`,
      Number(
        await one('select count(*) from tidewell.order_internal_notes'),
      ) === notes.length,
    ],
    [
      'no raw row carries the notes column',
      Number(
        await one(
          `select count(*) from tidewell.orders where raw->'row' ? 'notes' or raw::text like '%"notes"%'`,
        ),
      ) === 0,
    ],
    [
      'awaiting-parts orders have no visit date',
      Number(
        await one(
          `select count(*) from tidewell.orders where status='awaiting_parts' and (scheduled_date is not null or time_window is not null)`,
        ),
      ) === 0,
    ],
    [
      'every order can be verified (phone last 4 or email)',
      Number(
        await one(
          'select count(*) from tidewell.orders where phone_last4 is null and email is null',
        ),
      ) === 0,
    ],
    [
      'order IDs unique and well-formed',
      Number(
        await one(
          `select count(*) from tidewell.orders where order_id !~ '^TW-[0-9]{4}$'`,
        ),
      ) === 0,
    ],
  ]

  for (const [name, ok] of checks)
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  for (const f of failures) console.log(`      ${f}`)
  await db.close()
  if (checks.some(([, ok]) => !ok)) process.exit(1)
  console.log('\nClean data fits the schema.')
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
