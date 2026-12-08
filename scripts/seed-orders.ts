/**
 * Imports the cleaned orders into Supabase: `npm run seed:orders`
 *
 *   in:  data/clean/orders.clean.json, data/clean/order-notes.internal.json
 *        (produced by `npm run data:clean`; never written by this script)
 *   out: every valid row upserted via tidewell.sync_orders(jsonb) — the
 *        ONLY way to write orders (proposal 0004 revokes direct DML on
 *        tidewell.orders from service_role and every API role).
 *
 * Connects directly to Postgres (not the Supabase REST client: sync_orders
 * is granted only to the tidewell_order_sync role, which the service-role
 * key cannot assume). Requires TIDEWELL_SYNC_DATABASE_URL — a connection
 * string for a LOGIN role that is a member of tidewell_order_sync, created
 * once by the project owner in the SQL editor (see ARCHITECTURE.md §3d):
 *
 *   create role tidewell_sync_import login password '<chosen by the owner>'
 *     in role tidewell_order_sync;
 *
 * Idempotent: sync_orders does `insert ... on conflict (order_id) do
 * update`, so running this script again re-applies the same cleaned data
 * without creating duplicates. Nothing is ever silently dropped: every
 * input record ends up either imported or listed as invalid, with a reason.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import type { CleanOrder, InternalNote } from '@/types/order'
import { buildSyncPayload, syncOrderRowSchema } from './lib/seed-mapping'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (p: string) => readFileSync(root + p, 'utf8')

async function main() {
  const connectionString = process.env.TIDEWELL_SYNC_DATABASE_URL
  if (!connectionString) {
    throw new Error(
      'Set TIDEWELL_SYNC_DATABASE_URL (a connection string for a login role ' +
        'in tidewell_order_sync — see the file header and ARCHITECTURE.md §3d). ' +
        'Never the service-role key or the postgres superuser.',
    )
  }

  let orders: CleanOrder[]
  let notes: InternalNote[]
  try {
    orders = JSON.parse(read('data/clean/orders.clean.json'))
    notes = JSON.parse(read('data/clean/order-notes.internal.json'))
  } catch {
    throw new Error('data/clean/ not found. Run `npm run data:clean` first.')
  }

  const { valid, invalid } = buildSyncPayload(orders, notes)
  // Defensive re-check: every row about to be sent matches the exact shape
  // sync_orders expects, so a mapping bug is caught here, not inside Postgres.
  for (const row of valid) syncOrderRowSchema.parse(row)

  console.log(
    `Source: ${orders.length} cleaned orders, ${notes.length} internal notes`,
  )
  console.log(`Valid and ready to import: ${valid.length}`)
  if (invalid.length > 0) {
    console.log(`Invalid, NOT imported (${invalid.length}):`)
    for (const r of invalid)
      console.log(`  - ${r.orderId}: ${r.reasons.join('; ')}`)
  }
  if (valid.length === 0) {
    console.log('Nothing to import.')
    process.exitCode = invalid.length > 0 ? 1 : 0
    return
  }

  const client = new pg.Client({
    connectionString,
    ssl: connectionString.includes('localhost')
      ? undefined
      : { rejectUnauthorized: true },
  })
  await client.connect()
  try {
    const whoami = await client.query('select current_user')
    const user = whoami.rows[0]?.current_user as string
    if (/^(postgres|service_role)$/i.test(user)) {
      throw new Error(
        `Refusing to import as "${user}": use the dedicated tidewell_sync_import ` +
          'role (member of tidewell_order_sync), not an admin role.',
      )
    }
    const result = await client.query<{ sync_orders: number }>(
      'select tidewell.sync_orders($1::jsonb) as sync_orders',
      [JSON.stringify(valid)],
    )
    const n = result.rows[0]?.sync_orders ?? 0
    console.log(`Imported (inserted or updated): ${n} orders.`)
  } finally {
    await client.end()
  }

  if (invalid.length > 0) process.exitCode = 1
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
