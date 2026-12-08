-- PROPOSED migration 0003. NOT applied. Applies after 0001, 0002, 0002a.
-- Tested only in local PGlite (`npm run test:migration`) until
-- supabase/tests/run-real-postgres.sh has been run on a real server.
--
-- Replaces the spoofable custom-setting guard of 0002a
-- (`tidewell.booking_write`, settable by any role) with a PostgreSQL
-- PRIVILEGE boundary:
--
--   * service_role (and PUBLIC, anon, authenticated) can no longer INSERT,
--     UPDATE, DELETE or TRUNCATE tidewell.bookings at all, so no column -
--     status, technician, date, window, slot, appliance, zone, ... - can be
--     changed directly, whatever settings a session sets.
--   * Bookings change only through three SECURITY DEFINER functions owned
--     by the schema owner (the role that runs migrations): create, confirm
--     and cancel. Each has a fixed empty search_path and schema-qualifies
--     every object. service_role may EXECUTE them; nobody else may.
--   * The trigger stays as defence in depth (it also binds the owner):
--     capacity fields are immutable, only requested -> confirmed and
--     requested/confirmed -> cancelled are allowed. It no longer reads any
--     custom setting, so nothing can be "switched on" by a caller.
--
-- Residual trust (documented in PLAN.md): the definer functions trust
-- their arguments for things the domain layer decides (technician
-- eligibility, address, fault). Capacity, fingerprint, status and staff
-- authorisation are enforced here.

begin;

-- ------------------------------------------------ cancellation details
alter table tidewell.bookings
  add column cancelled_at  timestamptz,
  add column cancelled_by  text check (cancelled_by in ('staff', 'customer')),
  add column cancel_reason text check (length(cancel_reason) <= 500),
  add constraint bookings_cancel_consistent check (
    (status = 'cancelled') = (cancelled_at is not null and cancelled_by is not null)
  );

-- -------------------------------------------------- privilege boundary
revoke insert, update, delete, truncate, references, trigger
  on tidewell.bookings from service_role, public, anon, authenticated;
revoke all on sequence tidewell.booking_ref_seq
  from service_role, public, anon, authenticated;
-- service_role keeps SELECT on bookings (staff view, fingerprint).

-- ------------------------------- trigger: no custom-setting dependency
create or replace function tidewell.bookings_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'requested' or new.cancelled_at is not null then
      raise exception 'booking_write_not_allowed' using errcode = 'P0001',
        detail = 'new bookings start as requested';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    raise exception 'booking_write_not_allowed' using errcode = 'P0001',
      detail = 'bookings are cancelled, never deleted';
  end if;

  -- UPDATE: capacity-relevant fields never change in place.
  -- (Milestone 6 reassignment must be a new controlled function AND a
  -- deliberate change to this rule.)
  if (new.technician, new.visit_date, new.time_window, new.slot,
      new.appliance, new.zone, new.neighbourhood, new.phone_digits,
      new.conversation_id, new.reference, new.created_at)
     is distinct from
     (old.technician, old.visit_date, old.time_window, old.slot,
      old.appliance, old.zone, old.neighbourhood, old.phone_digits,
      old.conversation_id, old.reference, old.created_at) then
    raise exception 'booking_write_not_allowed' using errcode = 'P0001',
      detail = 'capacity fields are immutable';
  end if;

  if new.status is distinct from old.status then
    if not (
      (old.status = 'requested' and new.status = 'confirmed') or
      (old.status in ('requested', 'confirmed') and new.status = 'cancelled')
    ) then
      raise exception 'booking_status_change_not_allowed' using errcode = 'P0001',
        detail = format('%s -> %s', old.status, new.status);
    end if;
  end if;
  return new;
end;
$$;

-- ------------------------------------------- create (SECURITY DEFINER)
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
security definer
set search_path = ''
as $$
declare
  v_taken       integer;
  v_slot        smallint;
  v_constraint  text;
  v_row         tidewell.bookings;
begin
  if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'unsupported_isolation' using errcode = 'P0001';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(
    'tidewell.window|' || p_visit_date::text || '|' || p_time_window::text));

  if tidewell.window_jobs_fingerprint(p_visit_date, p_time_window)
       is distinct from p_expected_fingerprint then
    raise exception 'capacity_changed' using errcode = 'P0001';
  end if;

  select
    (select pg_catalog.count(*) from tidewell.orders o
      where o.technician = p_technician and o.scheduled_date = p_visit_date
        and o.time_window = p_time_window
        and o.status in ('scheduled', 'in_progress'))
  + (select pg_catalog.count(*) from tidewell.bookings b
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

-- -------------------------------------------- confirm (SECURITY DEFINER)
-- p_staff_token is the raw staff session cookie. Same hash as the app
-- (sha256 of the UTF-8 text, hex). The session row is locked (FOR SHARE)
-- so a logout cannot slip in between the check and the update.
create or replace function tidewell.confirm_booking(
  p_booking_id  uuid,
  p_staff_token text
) returns tidewell.bookings
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row tidewell.bookings;
begin
  perform 1 from tidewell.staff_sessions s
   where s.token_hash = pg_catalog.encode(
           pg_catalog.sha256(pg_catalog.convert_to(p_staff_token, 'UTF8')), 'hex')
     and s.expires_at > pg_catalog.now()
   for share;
  if not found then
    raise exception 'staff_session_invalid' using errcode = 'P0001';
  end if;

  update tidewell.bookings set status = 'confirmed'
   where id = p_booking_id and status = 'requested'
  returning * into v_row;
  if v_row.id is null then
    raise exception 'booking_not_requested' using errcode = 'P0001';
  end if;
  return v_row;
end;
$$;

-- --------------------------------------------- cancel (SECURITY DEFINER)
-- Authorised by EITHER a live staff session token OR the last four digits
-- of the phone number on the booking (the customer, after the app has
-- verified them). The booking UUID is unguessable; the app never shows it
-- to anyone but the customer who made it and the office.
create function tidewell.cancel_booking(
  p_booking_id           uuid,
  p_reason               text,
  p_staff_token          text default null,
  p_customer_phone_last4 text default null
) returns tidewell.bookings
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row tidewell.bookings;
  v_by  text;
begin
  select * into v_row from tidewell.bookings b where b.id = p_booking_id for update;
  if v_row.id is null then
    raise exception 'cancel_not_authorized' using errcode = 'P0001';
  end if;

  if p_staff_token is not null then
    perform 1 from tidewell.staff_sessions s
     where s.token_hash = pg_catalog.encode(
             pg_catalog.sha256(pg_catalog.convert_to(p_staff_token, 'UTF8')), 'hex')
       and s.expires_at > pg_catalog.now()
     for share;
    if found then v_by := 'staff'; end if;
  end if;
  if v_by is null and p_customer_phone_last4 is not null
     and p_customer_phone_last4 ~ '^[0-9]{4}$'
     and pg_catalog.right(v_row.phone_digits, 4) = p_customer_phone_last4 then
    v_by := 'customer';
  end if;
  if v_by is null then
    raise exception 'cancel_not_authorized' using errcode = 'P0001';
  end if;

  if v_row.status not in ('requested', 'confirmed') then
    raise exception 'booking_not_active' using errcode = 'P0001';
  end if;

  update tidewell.bookings
     set status = 'cancelled',
         cancelled_at = pg_catalog.now(),
         cancelled_by = v_by,
         cancel_reason = pg_catalog.left(coalesce(p_reason, ''), 500)
   where id = p_booking_id
  returning * into v_row;
  return v_row;
end;
$$;

-- ------------------------------------------------------------ EXECUTE
revoke all on function tidewell.bookings_guard() from public, anon, authenticated, service_role;

revoke all on function tidewell.create_booking_atomic(
  uuid, text, text, text, text, text, text, text, text, text, text,
  date, tidewell.visit_window, text, boolean, boolean, text
) from public, anon, authenticated;
revoke all on function tidewell.confirm_booking(uuid, text)
  from public, anon, authenticated;
revoke all on function tidewell.cancel_booking(uuid, text, text, text)
  from public, anon, authenticated;

grant execute on function tidewell.create_booking_atomic(
  uuid, text, text, text, text, text, text, text, text, text, text,
  date, tidewell.visit_window, text, boolean, boolean, text
) to service_role;
grant execute on function tidewell.confirm_booking(uuid, text) to service_role;
grant execute on function tidewell.cancel_booking(uuid, text, text, text) to service_role;

commit;
