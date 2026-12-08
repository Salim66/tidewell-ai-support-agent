import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/test/pglite-supabase'
import type { CleanOrder } from '@/types/order'
import { buildSyncPayload } from './lib/seed-mapping'

/**
 * Integration test: the exact payload buildSyncPayload() produces is sent
 * to the REAL tidewell.sync_orders(jsonb) function (proposal 0004) in an
 * in-memory PGlite database — the same function seed-orders.ts calls over
 * a real Postgres connection. This proves the mapping is accepted by the
 * actual database and that re-running the import is idempotent, without
 * needing a live tidewell_order_sync login role or a TCP connection.
 */
function order(overrides: Partial<CleanOrder> = {}): CleanOrder {
  return {
    orderId: 'TW-9101',
    customerName: 'Synthetic Person',
    phone: '(202) 555-0191',
    phoneLast4: '0191',
    email: null,
    address: '1 Example Lane, Eastgate',
    neighbourhood: 'Eastgate',
    zone: 'A',
    appliance: 'dishwasher',
    issue: 'not draining',
    status: 'scheduled',
    technician: null,
    scheduledDate: '2026-12-10',
    timeWindow: 'morning',
    totalAmount: null,
    paid: null,
    updatedAt: '2026-11-30',
    raw: { line: 2, row: { order_id: 'TW-9101' } },
    dataIssues: [],
    ...overrides,
  }
}

let db: TestDatabase
beforeAll(async () => {
  db = await createTestDatabase()
}, 30_000)

/** Runs one statement as the given role, inside one transaction (SET LOCAL
 *  only applies for the rest of the current transaction). */
async function asRole<T = Record<string, unknown>>(
  role: 'service_role' | 'tidewell_order_sync',
  sql: string,
  params: unknown[] = [],
): Promise<{ rows: T[] }> {
  const rows = await db.db.transaction(async (tx) => {
    await tx.exec(`set local role ${role}`)
    return (await tx.query<T>(sql, params)).rows
  })
  return { rows }
}

async function syncAs(
  role: 'service_role' | 'tidewell_order_sync',
  payloadJson: string,
) {
  return asRole<{ sync_orders: number }>(
    role,
    'select tidewell.sync_orders($1::jsonb) as sync_orders',
    [payloadJson],
  )
}

describe('seed-orders mapping against the real sync_orders function', () => {
  it('imports a valid batch and reports the count', async () => {
    const { valid, invalid } = buildSyncPayload(
      [order()],
      [{ orderId: 'TW-9101', note: 'Customer prefers mornings.', flags: [] }],
    )
    expect(invalid).toEqual([])
    const r = await syncAs('tidewell_order_sync', JSON.stringify(valid))
    expect(r.rows[0]!.sync_orders).toBe(1)

    const row = await asRole<{ order_id: string; data_issues: string[] }>(
      'service_role',
      "select order_id, data_issues from tidewell.orders where order_id = 'TW-9101'",
    )
    expect(row.rows[0]).toMatchObject({ order_id: 'TW-9101' })
    const note = await asRole<{ note: string }>(
      'service_role',
      "select note from tidewell.order_internal_notes where order_id = 'TW-9101'",
    )
    expect(note.rows[0]!.note).toBe('Customer prefers mornings.')
  })

  it('is idempotent: re-importing the same batch does not duplicate or error', async () => {
    const { valid } = buildSyncPayload([order()], [])
    await syncAs('tidewell_order_sync', JSON.stringify(valid))
    await syncAs('tidewell_order_sync', JSON.stringify(valid))
    const count = await asRole<{ n: number }>(
      'service_role',
      "select count(*)::int as n from tidewell.orders where order_id = 'TW-9101'",
    )
    expect(count.rows[0]!.n).toBe(1)
  })

  it('re-importing with an updated status updates the existing row rather than inserting a new one', async () => {
    const { valid: first } = buildSyncPayload(
      [order({ status: 'scheduled' })],
      [],
    )
    await syncAs('tidewell_order_sync', JSON.stringify(first))
    const { valid: second } = buildSyncPayload(
      [
        order({
          status: 'completed',
          totalAmount: 214,
          paid: true,
          scheduledDate: '2026-11-20',
          updatedAt: '2026-11-20',
        }),
      ],
      [],
    )
    await syncAs('tidewell_order_sync', JSON.stringify(second))
    const row = await asRole<{ status: string; total_amount: string }>(
      'service_role',
      "select status::text, total_amount from tidewell.orders where order_id = 'TW-9101'",
    )
    expect(row.rows[0]).toMatchObject({
      status: 'completed',
      total_amount: '214.00',
    })
    const count = await asRole<{ n: number }>(
      'service_role',
      "select count(*)::int as n from tidewell.orders where order_id = 'TW-9101'",
    )
    expect(count.rows[0]!.n).toBe(1)
  })

  it('invalid rows (caught before sending) never reach the database at all', async () => {
    const bad = order({ orderId: 'TW-9102', address: '' })
    const { valid, invalid } = buildSyncPayload([bad], [])
    expect(valid).toEqual([])
    expect(invalid).toHaveLength(1)
    const row = await asRole<{ n: number }>(
      'service_role',
      "select count(*)::int as n from tidewell.orders where order_id = 'TW-9102'",
    )
    expect(row.rows[0]!.n).toBe(0)
  })

  it('only tidewell_order_sync (not service_role) can call sync_orders', async () => {
    const { valid } = buildSyncPayload([order({ orderId: 'TW-9103' })], [])
    await expect(
      syncAs('service_role', JSON.stringify(valid)),
    ).rejects.toThrow()
  })
})
