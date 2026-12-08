# Tidewell Appliance Repair — support agent

A small AI support agent for a fictional appliance-repair company: a customer
chat (pricing/area/policy questions, order status, booking, cancellation) and
a staff view (conversations, handoffs, bookings) for the office. Built for a
take-home assignment — see `PLAN.md`, `ARCHITECTURE.md` and `DECISIONS.md` for
the full design record.

## Stack

Next.js 16 (App Router) · TypeScript · Supabase Postgres · OpenAI via the
Vercel AI SDK · Tailwind.

## Status: database migration — action required before the app will run

The application code is written against **proposals 0002–0004**
(`supabase/proposals/`), which harden the booking and staff-auth boundary
found in the original `supabase/migrations/0001_init.sql` during review (see
`ARCHITECTURE.md` §3c/§3d). They've been tested in an in-memory PGlite
database (`npm run test:migration`, 44/44 checks) but **never applied to
real Postgres or Supabase** — no disposable server was available while
building this. Required, in order, in the Supabase SQL editor:

1. `supabase/migrations/0001_init.sql`
2. `supabase/proposals/0002_capacity_verification_booking_status.sql`
3. `supabase/proposals/0002a_harden_booking_writes.sql`
4. `supabase/proposals/0003_privilege_based_booking_security.sql`
5. `supabase/proposals/0004_harden_staff_sessions_and_security_logs.sql`

**Then — this is the step every part of the live app depends on and is
easy to miss:** Project Settings → **Data API → Exposed schemas → add
`tidewell`**. Confirmed directly against this project: a live read attempt
against the `tidewell.orders` table returned `PGRST106: "Invalid schema:
tidewell" — "Only the following schemas are exposed: public,
graphql_public"`. Until this one setting is changed, **every** database
call the app makes (customer chat, booking, staff login, the staff
dashboard) will fail, regardless of which migrations have been applied —
this is a project-level API setting, not something any SQL script can fix.

Then set the office password (the owner does this once, never through the
app): `select tidewell.set_staff_password_hash(crypt('<password>',
gen_salt('bf', 12)));` (needs `pgcrypto`, created by 0004).

## Running locally

```bash
npm install
cp .env.example .env.local   # fill in the values below
```

You need, in `.env.local`:

- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` — your Supabase project
- `OPENAI_API_KEY`, `OPENAI_MODEL` — a small/cheap chat model is enough
- `BUSINESS_TIMEZONE` — an IANA zone name (the client has not confirmed one;
  see DECISIONS.md)
- `TIDEWELL_TODAY=2026-12-01` — the assignment's fixed "today"

Apply the migrations and the exposed-schemas setting above first, then:

```bash
npm run dev       # customer chat at /, staff view at /staff
```

### Seeding the order data

```bash
npm run data:clean    # if data/clean/ doesn't exist yet: cleans data/source/orders.csv
npm run seed:orders   # imports data/clean/ into Supabase
```

`seed-orders.ts` is the **only** way orders get into the database — it calls
`tidewell.sync_orders(jsonb)`, which only a dedicated login role may call
(never the service-role key; see `ARCHITECTURE.md` §3d). The project owner
creates that role once, in the SQL editor:

```sql
create role tidewell_sync_import login password '<choose your own password>'
  in role tidewell_order_sync;
```

Then set `TIDEWELL_SYNC_DATABASE_URL` (a direct Postgres connection string
for that role — not the REST URL, and not exposed-schema-dependent, since it
bypasses PostgREST entirely) in `.env.local`, and run `npm run seed:orders`.
It validates every record, reports any invalid one with a reason (never
silently drops one), and is safe to re-run (idempotent upsert by order ID).

## Running the evals

```bash
npm run eval
```

One command, runs 23 scripted conversations against the real OpenAI model
and an in-memory database (no Supabase needed), and prints a pass rate. Costs
a small amount of real API usage (see DECISIONS.md for the measured cost).

## Other commands

```bash
npm test              # unit tests (no network, no OpenAI)
npm run test:migration  # migration/proposal checks in an in-memory PGlite database
npm run typecheck
npm run lint
npm run build
npm run data:clean     # cleans data/source/orders.csv into data/clean/ (git-ignored)
npm run data:check     # checks the cleaned data fits the schema (in-memory)
npm run seed:orders    # imports data/clean/ into Supabase (needs TIDEWELL_SYNC_DATABASE_URL)
```

`npm run verify` runs typecheck, lint, `npm test` and `npm run test:migration`
together; it's what CI (and this project's own development) relies on. It
never touches Supabase or OpenAI.

## Project layout

See `ARCHITECTURE.md` for the full folder structure and design rationale.
Briefly: `src/lib/domain/` is pure business-rule code (no I/O, no AI);
`src/lib/customer/` and `src/lib/staff/` call the database through typed,
tested functions; `src/lib/agent/` is the OpenAI-backed agent and its tools;
`supabase/` holds the schema and its security hardening.
