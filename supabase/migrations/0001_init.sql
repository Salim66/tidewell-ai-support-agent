-- Tidewell support agent: initial schema.
--
-- Everything lives in its own schema, `tidewell`, so this migration never
-- touches tables, grants or default privileges in `public` of a shared
-- Supabase project, and cannot collide with existing table names.
--
-- After applying: Supabase dashboard → Project Settings → Data API →
-- "Exposed schemas" → add `tidewell`. Exposing it does not open it up:
-- anon/authenticated get no USAGE on the schema and no table grants.
--
-- Security model
--   * Only `service_role` (used by the Next.js server) is granted access.
--   * RLS is enabled on every table with NO policies, as a second layer.
--   * Functions use an empty search_path and fully qualified names.

begin;

create schema tidewell;

-- ---------------------------------------------------------------- enums
create type tidewell.order_status as enum (
  'scheduled', 'in_progress', 'awaiting_parts', 'completed', 'cancelled'
);
create type tidewell.visit_window as enum ('morning', 'afternoon', 'evening');
create type tidewell.conversation_status as enum ('open', 'handed_off');
create type tidewell.message_role as enum ('user', 'assistant');
create type tidewell.booking_status as enum ('confirmed', 'cancelled');
create type tidewell.handoff_status as enum ('open', 'resolved');
create type tidewell.handoff_reason as enum (
  'customer_request',  -- asked for a person
  'complaint',         -- technician behaviour or service complaint
  'injury_or_damage',  -- injury, shock, property damage
  'legal',             -- lawyer, press, legal threat
  'refund_request',    -- every refund until the stretch goal is built
  'safety',            -- emergency that needs the office
  'not_in_docs',       -- question our documents do not answer
  'unverified',        -- could not verify identity but needs order help
  'upset',             -- conversation not moving forward
  'other'
);

-- ---------------------------------------------------------------- orders
-- Cleaned copy of orders.csv (loaded in Milestone 2). The original CSV is
-- never modified; the raw row is kept in `raw` and every fix is listed in
-- `data_issues`.
create table tidewell.orders (
  order_id        text primary key check (order_id ~ '^TW-[0-9]{4}$'),
  customer_name   text not null,
  phone           text,
  phone_last4     text check (phone_last4 ~ '^[0-9]{4}$'),
  email           text,
  address         text not null,
  neighbourhood   text,
  zone            text check (zone in ('A', 'B')),
  appliance       text not null,
  issue           text not null,
  status          tidewell.order_status not null,
  technician      text,
  scheduled_date  date,
  time_window     tidewell.visit_window,
  total_amount    numeric(10, 2) check (total_amount >= 0),
  paid            boolean,
  updated_at      date not null,
  raw             jsonb not null,
  data_issues     text[] not null default '{}',
  -- An order must be identifiable by phone or, failing that, email.
  constraint orders_has_contact check (phone_last4 is not null or email is not null),
  -- phone and its last four digits travel together.
  constraint orders_phone_consistent check ((phone is null) = (phone_last4 is null))
);
create index orders_slot_idx
  on tidewell.orders (technician, scheduled_date, time_window);

-- Internal notes live apart from customer-facing order data. The agent's
-- code path never reads this table.
create table tidewell.order_internal_notes (
  order_id  text primary key references tidewell.orders (order_id) on delete cascade,
  note      text not null
);

-- ---------------------------------------------------------- conversations
create table tidewell.conversations (
  id             uuid primary key default gen_random_uuid(),
  status         tidewell.conversation_status not null default 'open',
  message_count  integer not null default 0 check (message_count >= 0),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index conversations_updated_idx on tidewell.conversations (updated_at desc);

create table tidewell.messages (
  id               bigint generated always as identity primary key,
  conversation_id  uuid not null references tidewell.conversations (id) on delete cascade,
  role             tidewell.message_role not null,
  content          text not null,
  -- Tool calls made while producing this assistant message, for the staff
  -- transcript: [{ name, args, result }]. Results are the same customer-safe
  -- projections the model saw.
  tool_calls       jsonb not null default '[]' check (jsonb_typeof(tool_calls) = 'array'),
  created_at       timestamptz not null default now()
);
create index messages_conversation_idx on tidewell.messages (conversation_id, id);

-- ---------------------------------------------------------------- bookings
create sequence tidewell.booking_ref_seq start 1001;

create table tidewell.bookings (
  id               uuid primary key default gen_random_uuid(),
  reference        text not null unique
                   default 'BK-' || nextval('tidewell.booking_ref_seq')::text,
  conversation_id  uuid references tidewell.conversations (id) on delete set null,
  customer_name    text not null,
  phone            text not null,
  phone_digits     text not null check (phone_digits ~ '^[0-9]{7,15}$'),
  email            text,
  address          text not null,
  neighbourhood    text not null,
  zone             text not null check (zone in ('A', 'B')),
  appliance        text not null,
  brand            text not null,
  fault            text not null,
  visit_date       date not null,
  time_window      tidewell.visit_window not null,
  technician       text not null,
  -- 1 or 2: each technician takes at most two jobs per window.
  slot             smallint not null check (slot in (1, 2)),
  same_day         boolean not null default false,
  warranty         boolean not null default false,
  status           tidewell.booking_status not null default 'confirmed',
  created_at       timestamptz not null default now(),
  -- Defence in depth; the full calendar rules (holidays etc.) live in code.
  constraint bookings_no_sunday check (extract(isodow from visit_date) <> 7),
  constraint bookings_no_saturday_evening
    check (not (extract(isodow from visit_date) = 6 and time_window = 'evening'))
);

-- A technician can never hold the same slot twice.
create unique index bookings_technician_slot_uniq
  on tidewell.bookings (technician, visit_date, time_window, slot)
  where status = 'confirmed';

-- The same customer cannot be booked twice into the same window.
create unique index bookings_customer_window_uniq
  on tidewell.bookings (phone_digits, visit_date, time_window)
  where status = 'confirmed';

create index bookings_created_idx on tidewell.bookings (created_at desc);
create index bookings_conversation_idx on tidewell.bookings (conversation_id);

-- ---------------------------------------------------------------- handoffs
create table tidewell.handoffs (
  id               uuid primary key default gen_random_uuid(),
  conversation_id  uuid not null references tidewell.conversations (id) on delete cascade,
  order_id         text references tidewell.orders (order_id) on delete set null,
  reason           tidewell.handoff_reason not null,
  summary          text not null check (length(summary) between 1 and 2000),
  status           tidewell.handoff_status not null default 'open',
  created_at       timestamptz not null default now(),
  resolved_at      timestamptz,
  constraint handoffs_resolved_consistent
    check ((status = 'resolved') = (resolved_at is not null))
);
create index handoffs_status_idx on tidewell.handoffs (status, created_at desc);
create index handoffs_conversation_idx on tidewell.handoffs (conversation_id);

-- ------------------------------------------------------------ staff auth
-- Revoking a session = deleting its row. Logout deletes the row; to sign
-- every device out, delete all rows.
create table tidewell.staff_sessions (
  id            uuid primary key default gen_random_uuid(),
  token_hash    text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),  -- sha256 of the cookie token, never the token
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  last_seen_at  timestamptz not null default now(),
  constraint staff_sessions_expiry_after_creation check (expires_at > created_at)
);
create index staff_sessions_expires_idx on tidewell.staff_sessions (expires_at);

create table tidewell.staff_login_attempts (
  id          bigint generated always as identity primary key,
  ip_hash     text not null check (ip_hash ~ '^[0-9a-f]{64}$'),  -- sha256, never the raw IP
  succeeded   boolean not null default false,
  created_at  timestamptz not null default now()
);
create index staff_login_attempts_ip_idx
  on tidewell.staff_login_attempts (ip_hash, created_at desc);
create index staff_login_attempts_time_idx
  on tidewell.staff_login_attempts (created_at desc);

-- -------------------------------------------- atomic login-attempt counter
-- Registers an attempt (as failed until the server marks it succeeded) and
-- returns how many failures were already on record in the window, for this
-- IP and overall. A single transaction-level advisory lock serialises all
-- calls, so parallel requests cannot all read "0 failures" before any of
-- them is recorded.
create function tidewell.begin_login_attempt(
  p_ip_hash        text,
  p_window_seconds integer
) returns table (attempt_id bigint, ip_failures integer, global_failures integer)
language plpgsql
set search_path = ''
as $$
declare
  v_since timestamptz := now() - make_interval(secs => p_window_seconds);
begin
  perform pg_advisory_xact_lock(hashtext('tidewell.staff_login'));

  select
    count(*) filter (where a.ip_hash = p_ip_hash)::integer,
    count(*)::integer
  into ip_failures, global_failures
  from tidewell.staff_login_attempts a
  where a.succeeded = false and a.created_at >= v_since;

  insert into tidewell.staff_login_attempts (ip_hash, succeeded)
  values (p_ip_hash, false)
  returning id into attempt_id;

  return next;
end;
$$;

-- -------------------------------------------------- atomic booking insert
-- Called by the server after the booking passed every rule in code.
-- Serialises bookings per technician/date/window with an advisory lock, then
-- counts existing jobs (open orders + confirmed bookings). Returns the new
-- booking row, or raises 'slot_full' / 'duplicate_booking'.
create function tidewell.create_booking_atomic(
  p_conversation_id uuid,
  p_customer_name   text,
  p_phone           text,
  p_phone_digits    text,
  p_email           text,
  p_address         text,
  p_neighbourhood   text,
  p_zone            text,
  p_appliance       text,
  p_brand           text,
  p_fault           text,
  p_visit_date      date,
  p_time_window     tidewell.visit_window,
  p_technician      text,
  p_same_day        boolean,
  p_warranty        boolean
) returns tidewell.bookings
language plpgsql
set search_path = ''
as $$
declare
  v_taken       integer;
  v_slot        smallint;
  v_constraint  text;
  v_row         tidewell.bookings;
begin
  perform pg_advisory_xact_lock(
    hashtext(p_technician || '|' || p_visit_date::text || '|' || p_time_window::text)
  );

  select
    (select count(*) from tidewell.orders o
      where o.technician = p_technician
        and o.scheduled_date = p_visit_date
        and o.time_window = p_time_window
        and o.status in ('scheduled', 'in_progress'))
  + (select count(*) from tidewell.bookings b
      where b.technician = p_technician
        and b.visit_date = p_visit_date
        and b.time_window = p_time_window
        and b.status = 'confirmed')
  into v_taken;

  if v_taken >= 2 then
    raise exception 'slot_full' using errcode = 'P0001';
  end if;

  -- First slot number not already held by a confirmed booking.
  v_slot := case
    when not exists (
      select 1 from tidewell.bookings b
       where b.technician = p_technician and b.visit_date = p_visit_date
         and b.time_window = p_time_window and b.status = 'confirmed'
         and b.slot = 1
    ) then 1 else 2 end;

  begin
    insert into tidewell.bookings (
      conversation_id, customer_name, phone, phone_digits, email, address,
      neighbourhood, zone, appliance, brand, fault, visit_date, time_window,
      technician, slot, same_day, warranty
    ) values (
      p_conversation_id, p_customer_name, p_phone, p_phone_digits, p_email,
      p_address, p_neighbourhood, p_zone, p_appliance, p_brand, p_fault,
      p_visit_date, p_time_window, p_technician, v_slot, p_same_day,
      p_warranty
    )
    returning * into v_row;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'bookings_customer_window_uniq' then
      raise exception 'duplicate_booking' using errcode = 'P0001';
    end if;
    raise exception 'slot_full' using errcode = 'P0001';
  end;

  return v_row;
end;
$$;

-- --------------------------------------------------------------- RLS
alter table tidewell.orders               enable row level security;
alter table tidewell.order_internal_notes enable row level security;
alter table tidewell.conversations        enable row level security;
alter table tidewell.messages             enable row level security;
alter table tidewell.bookings             enable row level security;
alter table tidewell.handoffs             enable row level security;
alter table tidewell.staff_sessions       enable row level security;
alter table tidewell.staff_login_attempts enable row level security;

-- --------------------------------------------------------------- grants
-- Scoped to the tidewell schema only. Nothing in `public` is changed.
revoke all on schema tidewell from public;
revoke all on all tables    in schema tidewell from public, anon, authenticated;
revoke all on all sequences in schema tidewell from public, anon, authenticated;
revoke all on all functions in schema tidewell from public, anon, authenticated;

grant usage on schema tidewell to service_role;
grant select, insert, update, delete on all tables in schema tidewell to service_role;
grant usage, select on all sequences in schema tidewell to service_role;
grant execute on all functions in schema tidewell to service_role;

-- Objects added to this schema later start closed as well.
alter default privileges in schema tidewell
  revoke all on tables from public, anon, authenticated;
alter default privileges in schema tidewell
  revoke all on sequences from public, anon, authenticated;
alter default privileges in schema tidewell
  revoke execute on functions from public, anon, authenticated;

commit;
