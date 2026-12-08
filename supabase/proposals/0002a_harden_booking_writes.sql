-- PROPOSED amendment to proposal 0002. NOT applied. Apply right after
-- 0002 (both stay in supabase/proposals/ until approved). Tested only in
-- local PGlite (`npm run test:migration`).
--
-- Defects found in the final Milestone 3 review of 0002:
--
-- A. (Medium) The window fingerprint lists each open order's id,
--    technician and status, but not its zone or appliance. Those decide
--    which technicians an UNASSIGNED order can take capacity from, so the
--    office changing them would not invalidate a stale calculation.
--    Fix: fingerprint every job field that affects capacity, encoded as
--    JSON so no field value can blur into another.
--
-- B. (Medium) The lock-then-check pattern is only correct under READ
--    COMMITTED, where each statement after the lock sees fresh commits.
--    Under REPEATABLE READ / SERIALIZABLE the snapshot can predate the
--    lock and two stale requests could both pass. Supabase/PostgREST use
--    READ COMMITTED by default; the functions now refuse anything else.
--
-- C. (High) Nothing in the database stopped code running as
--    service_role from inserting bookings directly (skipping capacity),
--    setting status 'confirmed', reactivating a cancelled booking, or
--    reassigning technician/date/window/slot. Fix: a trigger that allows
--    these only inside controlled functions, and confirm_booking(), which
--    requires a live staff session token (the raw cookie value; the
--    database only stores its hash, so other code cannot invent one).
--    Cancelling stays open (it only frees capacity). Reassignment has no
--    function yet: Milestone 6 must add one with the same window lock and
--    fingerprint check; until then it is blocked.
--
-- Known limit: a holder of the service-role key with a raw SQL connection
-- can set the guard variable itself. This protects against application
-- bugs and agent mistakes, not against a leaked service-role key.

begin;

-- --------------------------------------------------- A. fingerprint
create or replace function tidewell.window_jobs_fingerprint(
  p_date   date,
  p_window tidewell.visit_window
) returns text
language sql
stable
set search_path = ''
as $$
  select md5(coalesce(jsonb_agg(j order by j::text)::text, '[]'))
  from (
    select jsonb_build_array('order', o.order_id, o.technician, o.status,
                             o.zone, o.appliance) as j
      from tidewell.orders o
     where o.scheduled_date = p_date and o.time_window = p_window
       and o.status in ('scheduled', 'in_progress')
    union all
    select jsonb_build_array('booking', b.id, b.technician, b.status,
                             b.zone, b.appliance)
      from tidewell.bookings b
     where b.visit_date = p_date and b.time_window = p_window
       and b.status in ('requested', 'confirmed')
  ) s;
$$;

-- ------------------------------------------ C. guarded booking writes
create function tidewell.bookings_guard() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_mode text := coalesce(current_setting('tidewell.booking_write', true), '');
begin
  if tg_op = 'INSERT' then
    if v_mode <> 'create' or new.status <> 'requested' then
      raise exception 'booking_write_not_allowed' using errcode = 'P0001',
        detail = 'bookings are created only by create_booking_atomic, as requested';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    raise exception 'booking_write_not_allowed' using errcode = 'P0001',
      detail = 'bookings are cancelled, never deleted';
  end if;

  -- UPDATE
  if (new.technician, new.visit_date, new.time_window, new.slot)
       is distinct from (old.technician, old.visit_date, old.time_window, old.slot) then
    raise exception 'booking_write_not_allowed' using errcode = 'P0001',
      detail = 'reassignment needs a controlled function (Milestone 6)';
  end if;

  if new.status is distinct from old.status then
    if new.status = 'cancelled' then
      null;  -- requested/confirmed -> cancelled: frees capacity, allowed
    elsif old.status = 'requested' and new.status = 'confirmed'
          and v_mode = 'staff_confirm' then
      null;  -- only via confirm_booking()
    else
      raise exception 'booking_status_change_not_allowed' using errcode = 'P0001',
        detail = format('%s -> %s', old.status, new.status);
    end if;
  end if;
  return new;
end;
$$;

create trigger bookings_guard
  before insert or update or delete on tidewell.bookings
  for each row execute function tidewell.bookings_guard();

-- Confirms a requested booking. p_staff_token is the raw staff session
-- cookie; it must match a live row in staff_sessions (sha256, like the app).
create function tidewell.confirm_booking(
  p_booking_id  uuid,
  p_staff_token text
) returns tidewell.bookings
language plpgsql
set search_path = ''
as $$
declare
  v_row tidewell.bookings;
begin
  if not exists (
    select 1 from tidewell.staff_sessions s
     where s.token_hash = encode(sha256(convert_to(p_staff_token, 'UTF8')), 'hex')
       and s.expires_at > now()
  ) then
    raise exception 'staff_session_invalid' using errcode = 'P0001';
  end if;

  perform set_config('tidewell.booking_write', 'staff_confirm', true);
  update tidewell.bookings set status = 'confirmed'
   where id = p_booking_id and status = 'requested'
  returning * into v_row;
  perform set_config('tidewell.booking_write', '', true);

  if v_row.id is null then
    raise exception 'booking_not_requested' using errcode = 'P0001';
  end if;
  return v_row;
end;
$$;

-- ------------------------- B + C. create_booking_atomic, hardened
create or replace function tidewell.create_booking_atomic(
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
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'unsupported_isolation' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('tidewell.window|' || p_visit_date::text || '|' || p_time_window::text)
  );

  if tidewell.window_jobs_fingerprint(p_visit_date, p_time_window)
       is distinct from p_expected_fingerprint then
    raise exception 'capacity_changed' using errcode = 'P0001';
  end if;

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

  perform set_config('tidewell.booking_write', 'create', true);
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
    perform set_config('tidewell.booking_write', '', true);
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'bookings_customer_window_uniq' then
      raise exception 'duplicate_booking' using errcode = 'P0001';
    end if;
    raise exception 'slot_full' using errcode = 'P0001';
  end;
  perform set_config('tidewell.booking_write', '', true);

  return v_row;
end;
$$;

-- --------------------------- B. begin_verification_attempt, hardened
create or replace function tidewell.begin_verification_attempt(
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
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'unsupported_isolation' using errcode = 'P0001';
  end if;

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
revoke all on function tidewell.bookings_guard() from public, anon, authenticated;
revoke all on function tidewell.confirm_booking(uuid, text) from public, anon, authenticated;
grant execute on function tidewell.confirm_booking(uuid, text) to service_role;

commit;
