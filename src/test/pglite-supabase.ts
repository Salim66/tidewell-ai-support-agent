import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'

/**
 * TEST ONLY. A minimal stand-in for the Supabase client that runs every
 * call against an in-memory PGlite database with the real migration 0001
 * and proposals 0002, 0002a, 0003, 0004 applied, and the Supabase-like
 * roles. Each call runs in its own transaction as
 * authenticator -> service_role, like PostgREST, so privileges and
 * SECURITY DEFINER functions behave as they would in production.
 *
 * It implements only what the application uses:
 *   rpc(fn, args) [.single()]
 *   from(table).select(cols).eq/.in/.gte/.lt(...) [.maybeSingle()] (awaitable)
 *   from(table).insert(row).select(cols).single()
 *   from(table).update(row).eq(col, value) (awaitable)
 */

const root = join(__dirname, '..', '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')
const BACKSLASH = String.fromCharCode(92)
const stripPsql = (sql: string) =>
  sql
    .split('\n')
    .filter((l) => !l.trimStart().startsWith(BACKSLASH))
    .join('\n')

export const TEST_STAFF_PASSWORD = 'test-only office password'

const SEQUENCE = [
  'supabase/migrations/0001_init.sql',
  'supabase/proposals/0002_capacity_verification_booking_status.sql',
  'supabase/proposals/0002a_harden_booking_writes.sql',
  'supabase/proposals/0003_privilege_based_booking_security.sql',
  'supabase/proposals/0004_harden_staff_sessions_and_security_logs.sql',
  'supabase/proposals/0005_staff_replies_and_handoff_resolution.sql',
]

export interface PgError {
  code: string
  message: string
}
type Result<T = unknown> = { data: T | null; error: PgError | null }

export interface CallLog {
  kind: 'rpc' | 'from'
  name: string
}

function toError(err: unknown): PgError {
  const e = err as { code?: string; message?: string }
  return { code: e.code ?? 'XX000', message: e.message ?? String(err) }
}

export async function createTestDatabase() {
  const db = new PGlite({ extensions: { pgcrypto } })
  await db.exec(stripPsql(read('supabase/tests/setup-roles-supabase.sql')))
  await db.exec(SEQUENCE.map(read).join('\n'))
  await db.query(
    `select tidewell.set_staff_password_hash(
       extensions.crypt($1, extensions.gen_salt('bf', 4)))`,
    [TEST_STAFF_PASSWORD],
  )

  const calls: CallLog[] = []
  let failing = false

  /** Runs one statement as the API role, in its own transaction. */
  async function asServiceRole(
    sql: string,
    params: unknown[],
  ): Promise<Result<Record<string, unknown>[]>> {
    if (failing)
      return {
        data: null,
        error: { code: '08006', message: 'connection failure' },
      }
    try {
      const rows = await db.transaction(async (tx) => {
        await tx.exec(
          'set local role authenticator; set local role service_role;',
        )
        return (await tx.query<Record<string, unknown>>(sql, params)).rows
      })
      return { data: rows, error: null }
    } catch (err) {
      return { data: null, error: toError(err) }
    }
  }

  function rpc(fn: string, args: Record<string, unknown> = {}) {
    calls.push({ kind: 'rpc', name: fn })
    if (!/^[a-z_]+$/.test(fn)) throw new Error('bad function name')
    const names = Object.keys(args)
    const sql = `select * from tidewell.${fn}(${names
      .map((n, i) => `${n} => $${i + 1}`)
      .join(', ')})`
    const run = async (): Promise<Result> => {
      const r = await asServiceRole(
        sql,
        names.map((n) => args[n]),
      )
      if (r.error || !r.data) return r
      // Scalar functions come back as one row with one column named after
      // the function; return the bare value, like PostgREST.
      const first = r.data[0]
      if (
        r.data.length === 1 &&
        first &&
        Object.keys(first).length === 1 &&
        fn in first
      ) {
        return { data: first[fn], error: null }
      }
      return { data: r.data, error: null }
    }
    const promise = run()
    return {
      then: promise.then.bind(promise),
      single: async (): Promise<Result> => {
        const r = await promise
        if (r.error) return r
        const rows = Array.isArray(r.data) ? r.data : [r.data]
        if (rows.length !== 1) {
          return {
            data: null,
            error: { code: 'PGRST116', message: 'expected one row' },
          }
        }
        return { data: rows[0], error: null }
      },
    }
  }

  /**
   * Real Supabase (PostgREST) always sends values as JSON over HTTP, so a
   * jsonb column naturally gets a JSON array/object. The raw Postgres wire
   * protocol used here has no such column-type awareness, and node-pg's
   * default parameter binding would otherwise send a plain JS array as a
   * SQL array literal, not JSON — so any array/plain-object value is
   * JSON-encoded before binding (everything else passes through unchanged).
   */
  function toParam(value: unknown): unknown {
    if (
      value !== null &&
      typeof value === 'object' &&
      !(value instanceof Date)
    ) {
      return JSON.stringify(value)
    }
    return value
  }

  type FilterOp = 'eq' | 'in' | 'gte' | 'lt'
  interface Filter {
    col: string
    op: FilterOp
    value: unknown
  }

  function whereClause(filters: Filter[], paramsOut: unknown[]): string {
    if (!filters.length) return ''
    const parts = filters.map((f) => {
      if (f.op === 'in') {
        const arr = f.value as unknown[]
        const placeholders = arr.map((v) => {
          paramsOut.push(v)
          return `$${paramsOut.length}`
        })
        return `${f.col} in (${placeholders.join(', ')})`
      }
      paramsOut.push(f.value)
      const opSql = { eq: '=', gte: '>=', lt: '<' }[f.op]
      return `${f.col} ${opSql} $${paramsOut.length}`
    })
    return ` where ${parts.join(' and ')}`
  }

  function from(table: string) {
    calls.push({ kind: 'from', name: table })
    if (!/^[a-z_]+$/.test(table)) throw new Error('bad table name')
    return {
      select(cols: string) {
        const filters: Filter[] = []
        let orderBy = ''
        const builder = {
          eq(col: string, value: unknown) {
            filters.push({ col, op: 'eq', value })
            return builder
          },
          in(col: string, value: unknown[]) {
            filters.push({ col, op: 'in', value })
            return builder
          },
          gte(col: string, value: unknown) {
            filters.push({ col, op: 'gte', value })
            return builder
          },
          lt(col: string, value: unknown) {
            filters.push({ col, op: 'lt', value })
            return builder
          },
          order(col: string, opts?: { ascending?: boolean }) {
            orderBy = `${col} ${opts?.ascending === false ? 'desc' : 'asc'}`
            return builder
          },
          async run(): Promise<Result<Record<string, unknown>[]>> {
            const params: unknown[] = []
            const where = whereClause(filters, params)
            const order = orderBy ? ` order by ${orderBy}` : ''
            return asServiceRole(
              `select ${cols} from tidewell.${table}${where}${order}`,
              params,
            )
          },
          async maybeSingle(): Promise<Result> {
            const r = await builder.run()
            if (r.error || !r.data) return r
            return { data: r.data[0] ?? null, error: null }
          },
          then(
            onFulfilled: (r: Result<Record<string, unknown>[]>) => unknown,
            onRejected?: (e: unknown) => unknown,
          ) {
            return builder.run().then(onFulfilled, onRejected)
          },
        }
        return builder
      },
      insert(row: Record<string, unknown>) {
        const keys = Object.keys(row)
        const params = keys.map((k) => toParam(row[k]))
        const run = async (returning?: string): Promise<Result> => {
          const sql = keys.length
            ? `insert into tidewell.${table} (${keys.join(', ')}) values (${keys
                .map((_, i) => `$${i + 1}`)
                .join(', ')})${returning ? ` returning ${returning}` : ''}`
            : `insert into tidewell.${table} default values${returning ? ` returning ${returning}` : ''}`
          const r = await asServiceRole(sql, params)
          if (!returning) return { data: null, error: r.error }
          if (r.error || !r.data) return r
          return { data: r.data[0] ?? null, error: null }
        }
        return {
          // Bare `.insert(row)` is itself awaitable, matching real
          // supabase-js: no `.select()` means PostgREST's default
          // `Prefer: return=minimal` — no row data comes back.
          then(
            onFulfilled: (r: Result) => unknown,
            onRejected?: (e: unknown) => unknown,
          ) {
            return run().then(onFulfilled, onRejected)
          },
          select(cols: string) {
            return { single: () => run(cols) }
          },
        }
      },
      update(row: Record<string, unknown>) {
        const filters: Filter[] = []
        const builder = {
          eq(col: string, value: unknown) {
            filters.push({ col, op: 'eq', value })
            return builder
          },
          then(
            onFulfilled: (r: Result) => unknown,
            onRejected?: (e: unknown) => unknown,
          ) {
            const run = async (): Promise<Result> => {
              const keys = Object.keys(row)
              const params: unknown[] = keys.map((k) => toParam(row[k]))
              const set = keys.map((k, i) => `${k} = $${i + 1}`).join(', ')
              const where = whereClause(filters, params)
              const r = await asServiceRole(
                `update tidewell.${table} set ${set}${where}`,
                params,
              )
              return { data: null, error: r.error }
            }
            return run().then(onFulfilled, onRejected)
          },
        }
        return builder
      },
    }
  }

  return {
    db,
    client: { rpc, from },
    calls,
    /** Simulate the database being unreachable. */
    setFailing(on: boolean) {
      failing = on
    },
    /** Owner-level SQL for test setup only (e.g. syncing orders). */
    asOwner: <T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ) => db.query<T>(sql, params),
  }
}

export type TestDatabase = Awaited<ReturnType<typeof createTestDatabase>>
