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
   │  ├─ domain/             PURE functions, no I/O, unit-tested
   │  │  ├─ clock.ts         pure date maths; "today" fixed to 2026-12-01 via env
   │  │  ├─ calendar.ts      visit windows, Sundays, Saturday evening, holidays, same-day cutoff
   │  │  ├─ service-area.ts  neighbourhood → zone A/B / not served
   │  │  ├─ appliances.ts    allowed appliances, gas and brand exclusions
   │  │  ├─ technicians.ts   roster: zones, appliances, working days (NO phone numbers)
   │  │  ├─ availability.ts  free windows from roster × existing jobs × 2-per-window cap
   │  │  ├─ booking.ts       validate a booking request → ok | list of reasons
   │  │  ├─ verification.ts  order id + phone last 4 (or email if no phone)
   │  │  ├─ order-view.ts    customer-safe projection of an order (awaiting parts → no date)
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
