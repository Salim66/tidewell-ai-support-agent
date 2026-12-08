# Tidewell: architecture

Next.js **16.4.6** (App Router), pinned exactly. Milestone 1 (foundation) is implemented. `PLAN.md` is the source for business rules and data decisions.

## 1. Code conventions

### Layout

| Area | Convention |
| --- | --- |
| Routing | App Router only. Route files in `src/app/` stay thin: `app/page.tsx` renders `views/chat/ChatView`, and `app/staff/...` renders `views/staff/...`. |
| Features | `src/views/<feature>/` holds the real UI, with feature-local `components/`, hooks and types. |
| Shared UI | Only genuinely shared pieces go in `src/components/ui/`: small `cva` + `tailwind-merge` primitives (`Button`, `Card`, and later `Badge`, `Spinner`, `EmptyState`). One component per purpose, no versioned copies. |
| Backend | Lives inside the app. `src/lib/domain/` holds pure business rules, `src/lib/agent/` holds the LLM and its tools, and `src/lib/db/` holds Supabase access. |
| Types | One `src/types/` folder, `@/*` path alias, `strict` plus `noUncheckedIndexedAccess`. |
| Guards | `src/proxy.ts` is an optimistic cookie check on `/staff`; the real check is in the session data-access layer. |
| Errors / loading | `error.tsx` / `not-found.tsx`, skeleton or spinner loading states. Customers never see raw error messages, only a friendly message and an error reference. Server errors go to a small JSON logger. |
| Style | Tailwind 4. Prettier: no semicolons, single quotes, trailing commas, width 80. ESLint flat config with `eslint-config-next` and `no-explicit-any` as an error. |

### Deliberately not used

| Pattern | Why not for Tidewell |
| --- | --- |
| A client-side fetch layer or query cache (React Query, axios wrappers, endpoint maps) | There is one streaming endpoint (`/api/chat`, handled by the AI SDK's `useChat`). Staff pages are server components that read the database directly. |
| Global client state stores | There is no cross-page client state. Chat state lives in `useChat`; everything else lives on the server. |
| `NEXT_PUBLIC_*` variables | Every key stays server-side. Tidewell has no public env variables at all. |
| `any` in props or tool inputs | Tool inputs and order data must be typed and validated with zod. |
| Data fetching in the root layout's metadata | Static metadata is enough. |

## 2. Folder structure

```
tidewell-appliance-repair/
├─ README.md                 how to run app, tests, evals on a new machine
├─ DECISIONS.md              one page (deliverable)
├─ PLAN.md, ARCHITECTURE.md  working notes
├─ .env.example              names only, no values
├─ data/
│  ├─ source/                NOT COMMITTED: the client's original data pack, unzipped here locally, never edited
│  ├─ clean/                 NOT COMMITTED: generated cleaned orders, internal notes, cleaning report
│  └─ knowledge/knowledge.md committed: curated customer-safe knowledge, each section cites its source doc
├─ supabase/
│  ├─ migrations/0001_init.sql  `tidewell` schema: tables, enums, RLS, grants, functions
│  ├─ proposals/0002_…sql    PROPOSED, not applied: window-level capacity lock + fingerprint,
│  │                         'requested' booking status, server-side verification attempts
│  ├─ proposals/0002a_…sql   PROPOSED amendment: full-detail fingerprint, READ COMMITTED guard,
│  │                         guarded booking writes (custom-setting guard: SPOOFABLE, see 0003)
│  ├─ proposals/0003_…sql    PROPOSED: privilege boundary (no booking DML for service_role),
│  │                         SECURITY DEFINER create/confirm/cancel, setting-free trigger
│  ├─ proposals/0004_…sql    PROPOSED: staff sessions, credentials and all security counters
│  │                         behind the boundary; DB-side login, verification, cancellation
│  │                         limits; orders writable only by a separate sync role
│  └─ tests/                 SQL checks; run in PGlite or a disposable Postgres, never in Supabase
├─ scripts/
│  ├─ check-db.ts            read-only Supabase smoke test (`npm run db:check`)
│  ├─ test-migration.ts      migration checks in in-memory PGlite (`npm run test:migration`)
│  ├─ clean-orders.ts        source CSV → data/clean/* + PII-free report (`npm run data:clean`)
│  ├─ check-clean-data.ts    loads data/clean into PGlite with the real schema (`npm run data:check`)
│  ├─ lib/                   CSV reader, personal-data detector (used by reports and tests)
│  └─ seed-orders.ts         data/clean → Supabase (later milestone, needs approval)
├─ evals/
│  ├─ cases.ts               20+ conversations with expected behaviour
│  ├─ checks.ts              deterministic checks (tool called/not called, text must/must-not contain)
│  ├─ judge.ts               LLM-judge rubric for fuzzy expectations
│  └─ run.ts                 `npm run eval` → per-case result + pass rate
└─ src/
   ├─ proxy.ts               optimistic cookie check on /staff/* (Next 16 name for middleware)
   ├─ app/
   │  ├─ layout.tsx, globals.css, error.tsx, not-found.tsx
   │  ├─ page.tsx                        customer chat → views/chat
   │  ├─ staff/page.tsx                  dashboard → views/staff
   │  ├─ staff/conversations/[id]/page.tsx  transcript
   │  └─ api/
   │     ├─ chat/route.ts                POST: stream agent reply, persist messages
   │     └─ staff/handoffs/[id]/route.ts PATCH: mark handoff resolved
   ├─ views/
   │  ├─ chat/       ChatView.tsx, components/ (MessageList, MessageBubble, ChatInput, Suggestions)
   │  └─ staff/      StaffDashboard.tsx, components/ (ConversationTable, HandoffList, BookingList, Transcript)
   ├─ components/ui/ Button, Badge, Card, Spinner, EmptyState
   ├─ lib/
   │  ├─ env.ts              zod-validated server env (imports 'server-only')
   │  ├─ logger.ts           tiny structured logger
   │  ├─ clock.ts            business "now" from env (BUSINESS_TIMEZONE, TIDEWELL_TODAY)
   │  ├─ auth/               staff sessions, login throttling, trusted client IP
   │  ├─ domain/             PURE functions, no I/O, unit-tested (Milestone 3)
   │  │  ├─ clock.ts         pure date maths; business "now" passed in
   │  │  ├─ calendar.ts      visit windows, Sundays, Saturday evening, named closures, 10:00 same-day cut-off
   │  │  ├─ pricing.ts       March 2026 fees and typical ranges (test keeps knowledge.md in step)
   │  │  ├─ service-area.ts  neighbourhood → zone A/B + travel fee, or not served
   │  │  ├─ appliances.ts    serviced types; gas, commercial, countertop and Vellmar/Osterby refused; asks when unsure
   │  │  ├─ technicians.ts   roster: zones, appliances, working days (NO phone numbers)
   │  │  ├─ availability.ts  2 jobs per technician per window; unassigned jobs still use capacity
   │  │  ├─ booking.ts       validate a booking request → eligible booking | list of problems
   │  │  ├─ verification.ts  order ID + phone last 4 (email if no phone); uniform failure; attempt limit
   │  │  ├─ order-view.ts    whitelist of what a verified customer may see (awaiting parts → no date)
   │  │  ├─ warranty.ts      90-day labour / 12-month parts dates
   │  │  └─ orders-clean.ts  cleaning rules: parsing, duplicates, data issues (review/info)
   │  ├─ agent/
   │  │  ├─ system-prompt.ts rules + knowledge.md
   │  │  ├─ tools.ts         AI SDK tools with zod schemas; each calls domain + db
   │  │  └─ run-agent.ts     one function used by both /api/chat and the eval runner
   │  └─ db/
   │     ├─ supabase.ts      server-only client (service role key)
   │     ├─ repo.ts          interface: orders, conversations, messages, bookings, handoffs
   │     ├─ supabase-repo.ts real implementation
   │     └─ memory-repo.ts   in-memory implementation for evals/tests (no DB writes during evals)
   ├─ test/                  privacy test over all publishable files, test stubs
   └─ types/                 order.ts (Order, CleanOrder, InternalNote); later Booking, Handoff, …
```

Unit tests sit next to the code (`*.test.ts`).

**Source data stays out of the repository.** The client's original documents and `orders.csv` (customer names, phones, addresses, internal notes, technician phone numbers) live only in the git-ignored `data/source/`. The generated `data/clean/` is git-ignored as well. Only the curated `knowledge.md` and code are committed. The README explains where to unzip the data pack to run the pipeline.

## 3. Why it is shaped this way

- **The rules live in `lib/domain`, not in the prompt.** For example: Sundays, holidays, gas appliances, Vellmar/Osterby, Dunmore/Ashby, identity checks, the 2-jobs-per-window limit, and "awaiting parts means no date". The model can only act through tools, and every tool calls these functions. If the model tries to book on 25 December, the tool returns a refusal with reasons, and the prompt tells the model to relay it.
- **One `runAgent()`** used by the API route and the evals, so the evals test exactly what is deployed.
- **The repository interface** is the one extra abstraction. It lets evals run against an in-memory copy of the cleaned orders without filling Supabase with test bookings. It is about 5 functions, not a framework.
- **No vector database.** The curated knowledge is about 3–4k tokens, so it fits in the system prompt. Conflicts are settled by hand in `knowledge.md`, with sources, instead of by retrieval luck.
- **Privacy by construction.** Internal notes go to a separate file and table. The agent's code path never queries them. Technician phone numbers never leave `data/source`. `order-view.ts` is a whitelist, so new columns are hidden by default.
- **Identity is checked inside the tool on every call**, never trusted from conversation memory. A failed check returns the same message whether or not the order exists.
- **Every refund request becomes a handoff** (reason `refund_request`) until the evals pass. The refund rules are Milestone 8.

## 3b. Security and correctness details (Milestone 1)

- **Staff auth.** One shared staff password (`STAFF_PASSWORD`), checked in constant time.
  - A successful login creates a row in `staff_sessions`. Only the sha256 of the cookie token is stored.
  - The cookie is HttpOnly, `SameSite=Strict`, and has an 8-hour absolute expiry. In production it is also `Secure` with the `__Host-` prefix.
  - Every staff page, server action and route handler calls `requireStaff()` / `getStaffSession()` in `src/lib/auth/session.ts`, following the Next 16 data-access-layer pattern. `proxy.ts` is only a convenience redirect.
  - Logins are throttled: at most 5 failures per hashed IP and 50 overall in 15 minutes. The SQL function `begin_login_attempt` counts and records each attempt under one lock, so parallel requests cannot race past the limit.
  - IP headers are trusted only on Vercel, which overwrites them. Anywhere else, every request shares one bucket. If the database cannot be reached, login is refused.
  - Sessions are revoked by deleting the row. Logout deletes the row before clearing the cookie, and reports an error if the delete fails.
- **Booking concurrency.** The Postgres function `create_booking_atomic` takes an advisory lock per technician, date and window, then counts open orders and confirmed bookings and inserts the booking.
  - Partial unique indexes stop the same technician slot or the same customer window being booked twice, even if the code is bypassed.
  - Check constraints reject Sundays and Saturday evenings.
- **Timezone.** All date maths uses `'YYYY-MM-DD'` strings computed in UTC, so the server's zone never matters. "Now" is read in `BUSINESS_TIMEZONE`.
  - The documents do **not** name a timezone, so the variable is **required with no default**. `America/New_York` in `.env.example` is an unconfirmed placeholder and is listed as a client question.
  - "Today" is pinned to 2026-12-01 by `TIDEWELL_TODAY` and is applied regardless of the timezone.
- **Dedicated schema.** All tables, types and functions live in the `tidewell` schema, so nothing in the shared project's `public` schema changes. One dashboard step is needed: add `tidewell` to the Data API's exposed schemas. Migration tests for a disposable database are in `supabase/tests/`.
- **Next 16.** `proxy.ts`, async `cookies()`/`headers()`, `useActionState` server actions, ESLint flat config through the ESLint CLI (`next lint` was removed), Turbopack build.

## 3c. Database security status (proposals 0002 → 0002a → 0003 → 0004)

### Proposed controls
All of these are in `supabase/proposals/`, and none is applied.

- **Privilege boundary.** `service_role`, `PUBLIC`, `anon` and `authenticated` cannot write:
  - `bookings`
  - `staff_sessions` (or read it)
  - `staff_credentials` (or read it)
  - `staff_login_attempts`
  - `verification_attempts`
  - `cancellation_attempts` (or read it)
  - `orders`
  - `order_internal_notes`

  These change only inside SECURITY DEFINER functions owned by the schema owner, with `search_path = ''`, explicit EXECUTE grants and none for PUBLIC.
- **Functions callable by `service_role`:**

  | Area | Functions |
  | --- | --- |
  | Staff login | `staff_login` (bcrypt check, then the limits, then a new session), `staff_session_check`, `staff_logout` (revokes) |
  | Customers | `verify_order_access`, `cancel_booking_customer` |
  | Staff booking actions | `confirm_booking`, `cancel_booking_staff` |
  | Bookings and housekeeping | `create_booking_atomic`, `window_jobs_fingerprint`, `purge_security_logs` |

- **Only the owner** can call `set_staff_password_hash`, which also revokes every session. Only `tidewell_order_sync` can call `sync_orders`.
- **Limits live in the database:**
  - Staff login: 5 failures per client and 50 overall per 15 minutes.
  - Identity verification: 3 per conversation, 5 per order key per 24 hours, 10 per client per hour.
  - Customer cancellation: 3 per conversation, 5 per booking reference per 24 hours, 10 per client per hour.

  Attempts are recorded before evaluation, under advisory locks. These functions return a status instead of raising, so a failed attempt is never rolled back. Nothing callable can mark a failure as a success, delete it, or reset it: `purge_security_logs` only removes rows older than every window.
- **Booking rules (from 0002 and 0003):** capacity, window lock with fingerprint, "requested" status, the trigger rules, and READ COMMITTED isolation.
- **Orders:**

  | Writer | Access |
  | --- | --- |
  | Trusted sync | `sync_orders` through the `tidewell_order_sync` role, which locks every affected visit window |
  | Customer-facing app | read-only |
  | AI agent | none |

### Proven in PGlite
Run with `npm run test:migration`: one transaction at a time, with Supabase-like roles. 0003 passes 10/10 and 0004 passes 13/13, and negative controls show the key checks fail without each proposal. Specifically:

- **No route around the boundary:** no direct write for any API role, whether direct, inherited, per column, or through PUBLIC.
- **No minting or editing sessions:** a session can't be created, revoked, read or edited directly, and the setting spoof is gone.
- **Login:** only the right password creates a session. Fabricated, revoked and expired tokens, and old tokens after a password change, never authorise anything.
- **Limits hold:** the login, verification and cancellation limits can't be reset by new conversations, new clients or direct writes. Real and non-existent orders or references get identical answers.
- **Housekeeping:** purging keeps every row still inside a limit window.
- **Orders:** writes through `sync_orders` change the booking fingerprint, and the sync role itself cannot write orders directly.

### Tested on real PostgreSQL
Nothing yet. `supabase/tests/run-real-postgres.sh` covers the 0001→0004 sequence plus parallel tests: stale and fresh fingerprints, 30 verifications, 20 logins, 8 confirmations, 8 cancellations, and a revoked token. Only its refusal guards have run.

### Depends on application code
- The app must switch to the new functions before 0004 is applied. Today `src/lib/auth` writes `staff_sessions` and `staff_login_attempts` directly, and that will be refused.
- The client key must come only from `verificationClientKey(headers)`. Conversation IDs must be issued by the server.
- Order data shown to a customer must be read only after `verify_order_access` returns that order ID. `service_role` can still SELECT orders.
- The domain rules decide technician eligibility before calling `create_booking_atomic`.
- Conversations, messages and handoffs remain writable by `service_role`.

### Unverified on Supabase
- the role memberships, and ownership of the `tidewell` schema;
- pgcrypto in the `extensions` schema;
- whether CREATE ROLE `tidewell_order_sync` is allowed;
- SECURITY DEFINER behaviour, and Supabase's security linter;
- the Data API with `tidewell` exposed;
- whether the CLI accepts the filenames;
- the log settings (below).

### Residual risks
- **Raw staff tokens and the office password are function arguments** (`staff_login`, `staff_session_check`, `staff_logout`, `confirm_booking`, `cancel_booking_staff`).
  - The functions never put them in error messages, and the app logs only event names and error codes.
  - But Postgres can log statement parameters, for example under `log_statement = 'all'`, or for slow statements when `log_min_duration_statement` is set. PostgREST sends the RPC body as a parameter.
  - **Not verified on Supabase.** Before go-live, check `log_statement`, `log_min_duration_statement`, `log_parameter_max_length` and the API log retention. Keep the 8-hour expiry, logout revocation, and revocation when the password changes. Use bcrypt cost 12 in production.
- **Login lockout:** anyone can burn the 50-failures-per-15-minutes global login limit and lock Lena out for 15 minutes.
- **Order lockout:** sequential order IDs let an attacker lock self-service for an order for up to 24 hours. The customer can still reach the office.
- **A leaked service-role key** can still read orders and write conversations, messages and handoffs, and can call the allowed functions within their limits. It can no longer mint sessions, change bookings or reset counters.

## 3d. Application ↔ database mapping (proposal 0004 integration)

| Application function | Database function | Notes |
| --- | --- | --- |
| `attemptStaffLogin(password)` (`lib/auth/session.ts`) | `staff_login(p_password, p_client_key)` | Client key from `clientKeyFor('staff-login', headers)`. On `ok`, the raw token goes only into the cookie (HttpOnly, SameSite=Strict, Secure in production, `__Host-` prefix in production), which expires when the database says the session does. |
| `getStaffSession()` / `requireStaff()` | `staff_session_check(p_token)` | Any error → no session (fail closed). A malformed cookie never reaches the database. |
| `destroyStaffSession()` | `staff_logout(p_token)` | Revokes first; the cookie is cleared only if the revoke succeeds. |
| (after login, best effort) | `purge_security_logs()` | Removes only rows outside every limit window. |
| `verifyAndViewOrder(input, ctx)` (`lib/customer/access.ts`) | `verify_order_access(...)`, then SELECT on `orders` | Orders are read only for the order ID the database verified, and only the columns the customer view needs. |
| `cancelBookingAsCustomer(input, ctx)` (`lib/customer/cancellation.ts`) | `cancel_booking_customer(...)` | The database owns the limits. One message covers both an unknown reference and wrong digits. |
| `confirmBookingAsStaff` / `cancelBookingAsStaff` (`lib/staff/bookings.ts`) | `confirm_booking` / `cancel_booking_staff` | The app checks the staff session, then passes the cookie token; the database checks it again. |
| `startConversation` / `requireConversation` (`lib/customer/conversations.ts`) | `conversations` table | Conversation IDs are issued by the server and must exist before they are used. |

`STAFF_PASSWORD` is gone. The owner sets the office password once with `select tidewell.set_staff_password_hash('<bcrypt hash>')` in the SQL editor; the hash is computed offline, with cost 12 in production.

### Order synchronisation boundary
- **The only writer** is `tidewell.sync_orders(jsonb)`, executable only by the NOLOGIN role `tidewell_order_sync` (created by 0004). `service_role`, the Data API and the AI agent cannot write orders.
- **Setting up the import login.** The owner does this once in the SQL editor, choosing the password themself; it never goes in the repository:

  `create role tidewell_sync_import login inherit password '<chosen by the owner>' in role tidewell_order_sync;`
- **Connecting.** The import connects directly to Postgres as that role, through `TIDEWELL_SYNC_DATABASE_URL` (with `sslmode=require`). That variable is set only in the shell or CI job that runs the import, never in Vercel, never `NEXT_PUBLIC_`. Through Supabase's pooler, the user name is `tidewell_sync_import.<project-ref>` (not verified).
- **The import script** (`scripts/seed-orders.ts`, not written yet, which needs the `pg` package) will read `data/clean/`, map it to the `sync_orders` JSON, call `select tidewell.sync_orders($1::jsonb)`, and refuse to run with the service-role key or as `postgres`.
- **A guard test** fails if any code writes orders directly or calls `sync_orders` through the Supabase client.

## 4. Dependencies

Runtime: `next`, `react`, `react-dom`, `ai`, `@ai-sdk/openai`, `@ai-sdk/react`, `zod`, `@supabase/supabase-js`, `server-only`, `class-variance-authority`, `clsx`, `tailwind-merge`.
Dev: `typescript`, `tailwindcss` + `@tailwindcss/postcss`, `vitest`, `tsx` (scripts/evals), `@electric-sql/pglite` (migration tests), `csv-parse` (Milestone 2), `eslint`, `eslint-config-next`, `prettier`, `prettier-plugin-tailwindcss`.

Left out on purpose: client-side query caches, global state stores, HTTP client wrappers, an ORM, agent frameworks, a vector database, a UI kit.

Versions: `next` and `eslint-config-next` pinned to exactly 16.4.6; everything else locked in `package-lock.json`. Packages for later milestones (`ai`, `@ai-sdk/*`, `csv-parse`) are added when those milestones start.

Environment (server only, nothing `NEXT_PUBLIC_`): `OPENAI_API_KEY`, `OPENAI_MODEL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `STAFF_PASSWORD`, `BUSINESS_TIMEZONE`, `TIDEWELL_TODAY`. `SUPABASE_ANON_KEY` is optional and used only by `npm run db:check` to prove the anon role is blocked.

## 5. Database (Supabase Postgres, `tidewell` schema)

```
orders                 order_id PK, customer_name, phone, phone_last4, email, address,
                       neighbourhood, zone, appliance, issue, status (enum), technician,
                       scheduled_date (date, null), time_window, total_amount (numeric, null),
                       paid (bool, null), updated_at, raw jsonb (original row values),
                       data_issues text[]
order_internal_notes   order_id FK, note                -- never read by agent code
conversations          id uuid PK, created_at, updated_at, status (open|handed_off),
                       message_count
messages               id, conversation_id FK, role (user|assistant), content,
                       tool_calls jsonb (name, args, result for staff view), created_at
bookings               id, reference (BK-1001…), conversation_id FK, customer_name, phone,
                       email, address, neighbourhood, zone, appliance, brand, fault,
                       visit_date, time_window, technician, same_day, warranty, status, created_at
handoffs               id, conversation_id FK, order_id null, reason (enum: customer_request,
                       complaint, injury_or_damage, legal, refund_request, safety, not_in_docs,
                       unverified, upset, other), summary, status (open|resolved),
                       created_at, resolved_at
staff_sessions         id, token_hash (sha256), created_at, expires_at, last_seen_at
staff_login_attempts   id, ip_hash (sha256), succeeded, created_at
refunds                (Milestone 8 only, separate migration)
```

- Everything is in the `tidewell` schema. Only `service_role` is granted access; anon/authenticated have no schema usage. RLS is **enabled on every table with no policies** as a second layer.
- Only the server, using the service-role key in a `server-only` module, reads or writes.
- Raw source values are kept in `orders.raw`, and every fix is listed in `data_issues`, so nothing is silently guessed.

## 6. Cost control

- Small model set by env.
- At most 5 tool steps per turn, and output capped at about 400 tokens.
- History limited to the last 20 messages, and customer messages limited to 1,000 characters.
- A conversation stops at 40 messages and hands off.
- Evals use the same small model, and the judge is used only where string checks cannot decide.

Rough estimate: a 6-turn chat is about 30k input tokens (mostly the cached system prompt), well under $0.01 on a small model. A full eval run should cost cents.

## 7. Milestones

1. **Foundation:** Next app, folder layout, env validation, Supabase client, `0001_init.sql`, staff auth, error pages. *(done)*
2. **Data:** copy the source pack, cleaning script, cleaning report, vitest tests, seed into Supabase.
3. **Domain rules** with unit tests (calendar, area, appliances, availability, booking, verification, order view).
4. **Agent:** knowledge.md, system prompt, tools, runAgent, `/api/chat`.
5. **Customer chat UI** with persistence, loading/error/empty states.
6. **Handoff + staff dashboard** (`/staff`, transcripts, handoffs with reason and resolve, bookings).
7. **Eval suite** (20+ cases), run, fix, report the honest pass rate. **Checkpoint.**
8. **Refunds** (stretch), only if the core is solid.
9. **Final verification**, README, DECISIONS.md, deploy to Vercel.

## 8. Setup prerequisites

- Apply `supabase/migrations/0001_init.sql` in the Supabase SQL editor, then add `tidewell` to the Data API's exposed schemas.
- Create `.env.local` from `.env.example`. It is git-ignored; keys are never committed or shared.
- Seeding (Milestone 2) needs the Supabase variables. The agent (Milestone 4) needs `OPENAI_API_KEY` and `OPENAI_MODEL`.
