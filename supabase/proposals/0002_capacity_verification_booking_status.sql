-- PROPOSED migration 0002. NOT applied and NOT in supabase/migrations/.
-- Tested only in local PGlite (`npm run test:migration`). Move it to
-- supabase/migrations/ once approved.
--
-- Fixes three gaps found in the Milestone 3 audit:
--
-- 1. Capacity (HIGH). create_booking_atomic in 0001 counts only jobs
--    assigned to the chosen technician and locks per technician. Orders
--    with no technician yet are ignored, so two requests that read the
--    same state can both pass and overbook the only technicians able to do
--    the unassigned job. Fix: lock the whole date+window, and refuse the
--    insert if the window's jobs changed since the server computed
--    availability (fingerprint check). The per-technician limit of 2 stays
--    in SQL as the final hard limit.
--
-- 2. Confirmation authority (HIGH). Bookings default to 'confirmed', but
--    whether the assistant may confirm a booking is an open client
--    question. Fix: new status 'requested' (the default). Requested and
--    confirmed bookings both hold capacity; only a person, or a later
--    approved rule, sets 'confirmed'.
--
-- 3. Identity verification attempts (HIGH, design gap: no endpoint yet).
--    A per-conversation counter can be reset by starting a new
--    conversation. Fix: server-side attempt log keyed by the hashed order
--    key AND the hashed client key, counted and recorded atomically.

begin;

-- ------------------------------------------------- 2. booking status
drop index tidewell.bookings_technician_slot_uniq;
drop index tidewell.bookings_customer_window_uniq;

create type tidewell.booking_status_v2 as enum ('requested', 'confirmed', 'cancelled');
alter table tidewell.bookings alter column status drop default;
alter table tidewell.bookings
  alter column status type tidewell.booking_status_v2
  using status::text::tidewell.booking_status_v2;
drop type tidewell.booking_status;
alter type tidewell.booking_status_v2 rename to booking_status;
alter table tidewell.bookings alter column status set default 'requested';

-- Requested and confirmed bookings both hold the slot.
create unique index bookings_technician_slot_uniq
  on tidewell.bookings (technician, visit_date, time_window, slot)
  where status in ('requested', 'confirmed');
create unique index bookings_customer_window_uniq
  on tidewell.bookings (phone_digits, visit_date, time_window)
  where status in ('requested', 'confirmed');

-- ---------------------------------------------------- 1. capacity
-- Everything that occupies capacity in one date+window, including orders
-- with no technician. Any booking, cancellation, new order or reassignment
-- changes it.
create function tidewell.window_jobs_fingerprint(
  p_date   date,
  p_window tidewell.visit_window
) returns text
language sql
stable
set search_path = ''
as $$
  select md5(coalesce(string_agg(j, ',' order by j), ''))
  from (
    select 'o:' || o.order_id || ':' || coalesce(o.technician, '-') || ':' || o.status::text as j
      from tidewell.orders o
     where o.scheduled_date = p_date and o.time_window = p_window
       and o.status in ('scheduled', 'in_progress')
    union all
    select 'b:' || b.id::text || ':' || b.technician || ':' || b.status::text
      from tidewell.bookings b
     where b.visit_date = p_date and b.time_window = p_window
       and b.status in ('requested', 'confirmed')
  ) s;
$$;

drop function tidewell.create_booking_atomic(
  uuid, text, text, text, text, text, text, text, text, text, text,
  date, tidewell.visit_window, text, boolean, boolean
);

-- Flow: the server reads window_jobs_fingerprint(), reads the window's
-- jobs, runs the domain rules (eligibility, unassigned jobs, technician
-- choice), then calls this with the fingerprint it started from. Under a
-- lock on the whole window, a changed fingerprint raises 'capacity_changed'
-- and the server recomputes. Returns the booking with status 'requested'.
create function tidewell.create_booking_atomic(
  p_conversation_id      uuid,
  p_customer_name        text,
  p_phone                text,
  p_phone_digits         text,
  p_email                text,
  p_address              text,
  p_neighbourhood        text,
  p_zone                 text,
  p_appliance            text,
  p_brand                text,
  p_fault                text,
  p_visit_date           date,
  p_time_window          tidewell.visit_window,
  p_technician           text,
  p_same_day             boolean,
  p_warranty             boolean,
  p_expected_fingerprint text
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
  -- One lock per date+window (not per technician): unassigned jobs can be
  -- done by several technicians, so their capacity is shared.
  perform pg_advisory_xact_lock(
    hashtext('tidewell.window|' || p_visit_date::text || '|' || p_time_window::text)
  );

  if tidewell.window_jobs_fingerprint(p_visit_date, p_time_window)
       is distinct from p_expected_fingerprint then
    raise exception 'capacity_changed' using errcode = 'P0001';
  end if;

  -- Hard limit, independent of the server: 2 jobs per technician.
  select
    (select count(*) from tidewell.orders o
      where o.technician = p_technician and o.scheduled_date = p_visit_date
        and o.time_window = p_time_window
        and o.status in ('scheduled', 'in_progress'))
  + (select count(*) from tidewell.bookings b
      where b.technician = p_technician and b.visit_date = p_visit_date
        and b.time_window = p_time_window
        and b.status in ('requested', 'confirmed'))
  into v_taken;

  if v_taken >= 2 then
    raise exception 'slot_full' using errcode = 'P0001';
  end if;

  v_slot := case
    when not exists (
      select 1 from tidewell.bookings b
       where b.technician = p_technician and b.visit_date = p_visit_date
         and b.time_window = p_time_window
         and b.status in ('requested', 'confirmed') and b.slot = 1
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

-- ------------------------------------------- 3. verification attempts
-- order_key:  sha256 of the normalised order ID the customer typed, whether
--             or not such an order exists (no existence oracle).
-- client_key: sha256 of the client IP (trusted only on Vercel, otherwise a
--             shared bucket, as for staff login).
create table tidewell.verification_attempts (
  id               bigint generated always as identity primary key,
  order_key        text not null check (order_key ~ '^[0-9a-f]{64}$'),
  client_key       text not null check (client_key ~ '^[0-9a-f]{64}$'),
  conversation_id  uuid references tidewell.conversations (id) on delete set null,
  succeeded        boolean not null default false,
  created_at       timestamptz not null default now()
);
create index verification_attempts_order_idx
  on tidewell.verification_attempts (order_key, created_at desc);
create index verification_attempts_client_idx
  on tidewell.verification_attempts (client_key, created_at desc);
create index verification_attempts_conversation_idx
  on tidewell.verification_attempts (conversation_id, created_at desc);

-- Records the attempt as failed BEFORE the server compares anything, and
-- returns the failures already on record. Locks per order key, then per
-- client key (always in that order, so no deadlock), so parallel attempts
-- cannot all read "0 failures". The server marks the row succeeded only
-- after a correct answer.
create function tidewell.begin_verification_attempt(
  p_order_key              text,
  p_client_key             text,
  p_conversation_id        uuid,
  p_order_window_seconds   integer,
  p_client_window_seconds  integer
) returns table (
  attempt_id             bigint,
  order_failures         integer,
  client_failures        integer,
  conversation_failures  integer
)
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext('tidewell.verify.order|' || p_order_key));
  perform pg_advisory_xact_lock(hashtext('tidewell.verify.client|' || p_client_key));

  select count(*)::integer into order_failures
    from tidewell.verification_attempts a
   where a.order_key = p_order_key and a.succeeded = false
     and a.created_at >= now() - make_interval(secs => p_order_window_seconds);

  select count(*)::integer into client_failures
    from tidewell.verification_attempts a
   where a.client_key = p_client_key and a.succeeded = false
     and a.created_at >= now() - make_interval(secs => p_client_window_seconds);

  select count(*)::integer into conversation_failures
    from tidewell.verification_attempts a
   where p_conversation_id is not null
     and a.conversation_id = p_conversation_id and a.succeeded = false;

  insert into tidewell.verification_attempts (order_key, client_key, conversation_id)
  values (p_order_key, p_client_key, p_conversation_id)
  returning id into attempt_id;

  return next;
end;
$$;

-- --------------------------------------------------------- lockdown
alter table tidewell.verification_attempts enable row level security;

revoke all on tidewell.verification_attempts from public, anon, authenticated;
revoke all on function tidewell.window_jobs_fingerprint(date, tidewell.visit_window) from public, anon, authenticated;
revoke all on function tidewell.create_booking_atomic(
  uuid, text, text, text, text, text, text, text, text, text, text,
  date, tidewell.visit_window, text, boolean, boolean, text
) from public, anon, authenticated;
revoke all on function tidewell.begin_verification_attempt(text, text, uuid, integer, integer)
  from public, anon, authenticated;

grant select, insert, update, delete on tidewell.verification_attempts to service_role;
grant execute on function tidewell.window_jobs_fingerprint(date, tidewell.visit_window) to service_role;
grant execute on function tidewell.create_booking_atomic(
  uuid, text, text, text, text, text, text, text, text, text, text,
  date, tidewell.visit_window, text, boolean, boolean, text
) to service_role;
grant execute on function tidewell.begin_verification_attempt(text, text, uuid, integer, integer)
  to service_role;

commit;
