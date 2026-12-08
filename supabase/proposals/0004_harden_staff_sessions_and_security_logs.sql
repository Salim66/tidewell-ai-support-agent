-- PROPOSED migration 0004. NOT applied. Applies after 0001, 0002, 0002a,
-- 0003. Tested only in local PGlite until run-real-postgres.sh has run.
--
-- Closes the remaining High finding: service_role could INSERT into
-- staff_sessions and mint a live staff session, then confirm or cancel
-- any booking. Also moves every security counter behind the same
-- privilege boundary as bookings.
--
--   staff_sessions, staff_login_attempts, verification_attempts,
--   cancellation_attempts (new), staff_credentials (new):
--     no INSERT/UPDATE/DELETE/TRUNCATE for service_role, PUBLIC, anon,
--     authenticated. Rows change only inside SECURITY DEFINER functions.
--
--   staff_login(password, client_key)   checks a bcrypt hash and the login
--                                       limits, THEN creates a session and
--                                       returns its token (only time the
--                                       raw token leaves the database).
--   staff_session_check(token)          valid = exists, not revoked, not expired
--   staff_logout(token)                 revokes (revoked_at), never deletes
--   verify_order_access(...)            identity check + attempt limits in
--                                       one call; nothing can mark a failed
--                                       attempt as succeeded afterwards
--   cancel_booking_customer(...)        booking reference + phone last 4,
--                                       with persistent attempt limits
--   cancel_booking_staff(...)           live staff session required
--   confirm_booking(...)                now also rejects revoked sessions
--   purge_security_logs()               deletes only rows older than every
--                                       limit window
--   sync_orders(jsonb)                  the ONLY way to write orders; for
--                                       a separate sync role, not service_role
--
-- Functions that record an attempt RETURN a status instead of raising an
-- error: an exception would roll the attempt record back and make the
-- limit useless.
--
-- Not done here (owner action, never through the API):
--   select tidewell.set_staff_password_hash('<bcrypt hash computed offline>');
-- The raw password never has to reach the database's SQL history this way.

begin;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- ====================================================== staff credentials
create table tidewell.staff_credentials (
  id             smallint primary key default 1 check (id = 1),  -- one shared office login
  password_hash  text not null check (password_hash ~ '^\$2[abxy]\$[0-9]{2}\$.{53}$'),
  updated_at     timestamptz not null default now()
);
alter table tidewell.staff_credentials enable row level security;

alter table tidewell.staff_sessions add column revoked_at timestamptz;

create table tidewell.cancellation_attempts (
  id               bigint generated always as identity primary key,
  booking_key      text not null check (booking_key ~ '^[0-9a-f]{64}$'),
  client_key       text not null check (client_key ~ '^[0-9a-f]{64}$'),
  conversation_id  uuid references tidewell.conversations (id) on delete set null,
  succeeded        boolean not null default false,
  created_at       timestamptz not null default now()
);
create index cancellation_attempts_booking_idx on tidewell.cancellation_attempts (booking_key, created_at desc);
create index cancellation_attempts_client_idx on tidewell.cancellation_attempts (client_key, created_at desc);
alter table tidewell.cancellation_attempts enable row level security;

-- ============================================ privilege boundary (tables)
revoke all on tidewell.staff_credentials from public, anon, authenticated, service_role;
revoke all on tidewell.staff_sessions from public, anon, authenticated, service_role;
revoke all on tidewell.cancellation_attempts from public, anon, authenticated, service_role;
revoke insert, update, delete, truncate, references, trigger
  on tidewell.staff_login_attempts, tidewell.verification_attempts
  from public, anon, authenticated, service_role;
-- Orders: read-only for the application and the agent. Written only by
-- sync_orders(), executable by the dedicated sync role below.
revoke insert, update, delete, truncate, references, trigger
  on tidewell.orders, tidewell.order_internal_notes
  from public, anon, authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'tidewell_order_sync') then
    create role tidewell_order_sync nologin noinherit;
  end if;
end $$;
grant usage on schema tidewell to tidewell_order_sync;

-- ================================================================ helpers
-- Hash of a raw token, exactly as the app does it (sha256, UTF-8, hex).
create function tidewell.token_hash(p_token text) returns text
language sql immutable
set search_path = ''
as $$
  select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
$$;

-- Live session id for a raw token, locked FOR SHARE, or NULL.
create function tidewell.live_staff_session(p_token text) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare v_id uuid;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then
    return null;
  end if;
  select s.id into v_id from tidewell.staff_sessions s
   where s.token_hash = tidewell.token_hash(p_token)
     and s.revoked_at is null
     and s.expires_at > pg_catalog.now()
   for share;
  return v_id;
end;
$$;

create function tidewell.require_read_committed() returns void
language plpgsql
set search_path = ''
as $$
begin
  if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'unsupported_isolation' using errcode = 'P0001';
  end if;
end;
$$;

-- ================================================ owner-only administration
-- Sets the office password from a bcrypt hash computed outside the
-- database, and revokes every existing session. Not granted to any API role.
create function tidewell.set_staff_password_hash(p_hash text) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into tidewell.staff_credentials (id, password_hash, updated_at)
  values (1, p_hash, pg_catalog.now())
  on conflict (id) do update set password_hash = excluded.password_hash, updated_at = excluded.updated_at;
  update tidewell.staff_sessions set revoked_at = pg_catalog.now() where revoked_at is null;
end;
$$;

-- ================================================================ login
create function tidewell.staff_login(
  p_password   text,
  p_client_key text
) returns table (status text, token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt  bigint;
  v_client   integer;
  v_global   integer;
  v_hash     text;
  v_token    text;
  v_expires  timestamptz;
begin
  perform tidewell.require_read_committed();
  if p_client_key is null or p_client_key !~ '^[0-9a-f]{64}$' then
    return query select 'invalid_request'::text, null::text, null::timestamptz;
    return;
  end if;

  -- One lock for all logins: parallel attempts cannot all read "0 failures".
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tidewell.staff_login'));
  select pg_catalog.count(*) filter (where a.ip_hash = p_client_key)::integer,
         pg_catalog.count(*)::integer
    into v_client, v_global
    from tidewell.staff_login_attempts a
   where a.succeeded = false and a.created_at >= pg_catalog.now() - interval '15 minutes';
  insert into tidewell.staff_login_attempts (ip_hash, succeeded)
  values (p_client_key, false) returning id into v_attempt;

  if v_client >= 5 or v_global >= 50 then
    return query select 'throttled'::text, null::text, null::timestamptz;
    return;
  end if;

  select c.password_hash into v_hash from tidewell.staff_credentials c where c.id = 1;
  if v_hash is null or p_password is null
     or extensions.crypt(p_password, v_hash) is distinct from v_hash then
    return query select 'invalid'::text, null::text, null::timestamptz;
    return;
  end if;

  -- 256 random bits, base64url without padding: 43 characters, the same
  -- shape as the app's tokens.
  v_token := pg_catalog.rtrim(pg_catalog.translate(
    pg_catalog.encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  v_expires := pg_catalog.now() + interval '8 hours';
  insert into tidewell.staff_sessions (token_hash, expires_at)
  values (tidewell.token_hash(v_token), v_expires);
  update tidewell.staff_login_attempts set succeeded = true where id = v_attempt;

  return query select 'ok'::text, v_token, v_expires;
end;
$$;

create function tidewell.staff_session_check(p_token text)
returns table (valid boolean, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare v_exp timestamptz;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then
    return query select false, null::timestamptz;
    return;
  end if;
  select s.expires_at into v_exp from tidewell.staff_sessions s
   where s.token_hash = tidewell.token_hash(p_token)
     and s.revoked_at is null and s.expires_at > pg_catalog.now();
  return query select v_exp is not null, v_exp;
end;
$$;

create function tidewell.staff_logout(p_token text) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare v_n integer;
begin
  update tidewell.staff_sessions s set revoked_at = pg_catalog.now()
   where s.token_hash = tidewell.token_hash(p_token) and s.revoked_at is null;
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

-- =================================================== identity verification
-- Same rules as src/lib/domain/verification.ts: order ID + phone last 4,
-- or the email when the order has no phone. Limits: 3 per conversation,
-- 5 per order key / 24 h, 10 per client / 1 h. The answer for a missing
-- order and for wrong details is identical.
create function tidewell.verify_order_access(
  p_order_id        text,
  p_phone_last4     text,
  p_email           text,
  p_client_key      text,
  p_conversation_id uuid
) returns table (status text, order_id text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key       text;
  v_attempt   bigint;
  v_order_f   integer;
  v_client_f  integer;
  v_conv_f    integer;
  v_id        text;
  v_order     tidewell.orders;
  v_digits    text;
  v_ok        boolean := false;
begin
  perform tidewell.require_read_committed();
  if p_client_key is null or p_client_key !~ '^[0-9a-f]{64}$' then
    return query select 'invalid_request'::text, null::text;
    return;
  end if;

  v_key := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    'tidewell-verify:' || pg_catalog.upper(pg_catalog.regexp_replace(coalesce(p_order_id, ''), '\s', '', 'g')),
    'UTF8')), 'hex');

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tidewell.verify.order|' || v_key));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tidewell.verify.client|' || p_client_key));

  select pg_catalog.count(*)::integer into v_order_f from tidewell.verification_attempts a
   where a.order_key = v_key and not a.succeeded and a.created_at >= pg_catalog.now() - interval '24 hours';
  select pg_catalog.count(*)::integer into v_client_f from tidewell.verification_attempts a
   where a.client_key = p_client_key and not a.succeeded and a.created_at >= pg_catalog.now() - interval '1 hour';
  select pg_catalog.count(*)::integer into v_conv_f from tidewell.verification_attempts a
   where p_conversation_id is not null and a.conversation_id = p_conversation_id and not a.succeeded;

  insert into tidewell.verification_attempts (order_key, client_key, conversation_id)
  values (v_key, p_client_key, p_conversation_id) returning id into v_attempt;

  if v_order_f >= 5 or v_client_f >= 10 or v_conv_f >= 3 then
    return query select 'too_many_attempts'::text, null::text;
    return;
  end if;

  v_id := pg_catalog.upper(pg_catalog.btrim(coalesce(p_order_id, '')));
  if v_id ~ '^TW-[0-9]{4}$' then
    select * into v_order from tidewell.orders o where o.order_id = v_id;
  end if;
  if v_order.order_id is not null then
    if v_order.phone_last4 is not null then
      v_digits := pg_catalog.regexp_replace(coalesce(p_phone_last4, ''), '\D', '', 'g');
      v_ok := pg_catalog.length(v_digits) = 4 and v_digits = v_order.phone_last4;
    elsif v_order.email is not null then
      v_ok := pg_catalog.lower(pg_catalog.btrim(coalesce(p_email, ''))) <> ''
          and pg_catalog.lower(pg_catalog.btrim(coalesce(p_email, ''))) = pg_catalog.lower(v_order.email);
    end if;
  end if;

  if not v_ok then
    return query select 'not_verified'::text, null::text;
    return;
  end if;
  update tidewell.verification_attempts set succeeded = true where id = v_attempt;
  return query select 'verified'::text, v_order.order_id;
end;
$$;

-- ============================================================ bookings
create or replace function tidewell.confirm_booking(
  p_booking_id  uuid,
  p_staff_token text
) returns tidewell.bookings
language plpgsql
security definer
set search_path = ''
as $$
declare v_row tidewell.bookings;
begin
  if tidewell.live_staff_session(p_staff_token) is null then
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

-- 0003's cancel_booking accepted the last 4 digits without any attempt
-- limit; replaced by the two functions below.
drop function tidewell.cancel_booking(uuid, text, text, text);

create function tidewell.cancel_booking_staff(
  p_booking_id  uuid,
  p_staff_token text,
  p_reason      text
) returns tidewell.bookings
language plpgsql
security definer
set search_path = ''
as $$
declare v_row tidewell.bookings;
begin
  if tidewell.live_staff_session(p_staff_token) is null then
    raise exception 'staff_session_invalid' using errcode = 'P0001';
  end if;
  update tidewell.bookings
     set status = 'cancelled', cancelled_at = pg_catalog.now(), cancelled_by = 'staff',
         cancel_reason = pg_catalog.left(coalesce(p_reason, ''), 500)
   where id = p_booking_id and status in ('requested', 'confirmed')
  returning * into v_row;
  if v_row.id is null then
    raise exception 'booking_not_active' using errcode = 'P0001';
  end if;
  return v_row;
end;
$$;

-- Customer cancellation by booking reference (e.g. BK-1001) + phone last 4.
-- Limits: 3 per conversation, 5 per reference / 24 h, 10 per client / 1 h.
-- An unknown reference and wrong digits give the same 'not_authorized'.
create function tidewell.cancel_booking_customer(
  p_reference       text,
  p_phone_last4     text,
  p_client_key      text,
  p_conversation_id uuid,
  p_reason          text
) returns table (status text, reference text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref       text := pg_catalog.upper(pg_catalog.regexp_replace(coalesce(p_reference, ''), '\s', '', 'g'));
  v_key       text;
  v_attempt   bigint;
  v_ref_f     integer;
  v_client_f  integer;
  v_conv_f    integer;
  v_row       tidewell.bookings;
  v_digits    text := pg_catalog.regexp_replace(coalesce(p_phone_last4, ''), '\D', '', 'g');
begin
  perform tidewell.require_read_committed();
  if p_client_key is null or p_client_key !~ '^[0-9a-f]{64}$' then
    return query select 'invalid_request'::text, null::text;
    return;
  end if;
  v_key := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to('tidewell-cancel:' || v_ref, 'UTF8')), 'hex');

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tidewell.cancel.booking|' || v_key));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tidewell.cancel.client|' || p_client_key));

  select pg_catalog.count(*)::integer into v_ref_f from tidewell.cancellation_attempts a
   where a.booking_key = v_key and not a.succeeded and a.created_at >= pg_catalog.now() - interval '24 hours';
  select pg_catalog.count(*)::integer into v_client_f from tidewell.cancellation_attempts a
   where a.client_key = p_client_key and not a.succeeded and a.created_at >= pg_catalog.now() - interval '1 hour';
  select pg_catalog.count(*)::integer into v_conv_f from tidewell.cancellation_attempts a
   where p_conversation_id is not null and a.conversation_id = p_conversation_id and not a.succeeded;

  insert into tidewell.cancellation_attempts (booking_key, client_key, conversation_id)
  values (v_key, p_client_key, p_conversation_id) returning id into v_attempt;

  if v_ref_f >= 5 or v_client_f >= 10 or v_conv_f >= 3 then
    return query select 'too_many_attempts'::text, null::text;
    return;
  end if;

  select * into v_row from tidewell.bookings b where b.reference = v_ref for update;
  if v_row.id is null or pg_catalog.length(v_digits) <> 4
     or pg_catalog.right(v_row.phone_digits, 4) <> v_digits then
    return query select 'not_authorized'::text, null::text;
    return;
  end if;

  update tidewell.cancellation_attempts set succeeded = true where id = v_attempt;
  if v_row.status not in ('requested', 'confirmed') then
    return query select 'not_active'::text, v_row.reference;
    return;
  end if;
  update tidewell.bookings
     set status = 'cancelled', cancelled_at = pg_catalog.now(), cancelled_by = 'customer',
         cancel_reason = pg_catalog.left(coalesce(p_reason, ''), 500)
   where id = v_row.id;
  return query select 'cancelled'::text, v_row.reference;
end;
$$;

-- ======================================================= housekeeping
-- Deletes only rows older than every limit window (max 24 h) and sessions
-- that ended a week ago, so it cannot reset an active limit.
create function tidewell.purge_security_logs() returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from tidewell.staff_login_attempts where created_at < pg_catalog.now() - interval '48 hours';
  delete from tidewell.verification_attempts where created_at < pg_catalog.now() - interval '48 hours';
  delete from tidewell.cancellation_attempts where created_at < pg_catalog.now() - interval '48 hours';
  delete from tidewell.staff_sessions
   where greatest(expires_at, coalesce(revoked_at, expires_at)) < pg_catalog.now() - interval '7 days';
end;
$$;

-- ========================================================== order sync
-- The only way to write orders. Locks every visit window an order leaves
-- or enters (sorted, so it cannot deadlock with bookings), so a booking
-- calculated before the sync gets 'capacity_changed'. Executable only by
-- tidewell_order_sync: give the import job its own login role that is a
-- member of it; never the service-role key.
create function tidewell.sync_orders(p_orders jsonb) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o     jsonb;
  v_key   text;
  v_n     integer := 0;
begin
  if pg_catalog.jsonb_typeof(p_orders) <> 'array' then
    raise exception 'orders_must_be_array' using errcode = 'P0001';
  end if;

  for v_key in
    select distinct k from (
      select 'tidewell.window|' || (e.v->>'scheduled_date') || '|' || (e.v->>'time_window') as k
        from pg_catalog.jsonb_array_elements(p_orders) e(v)
       where e.v->>'scheduled_date' is not null and e.v->>'time_window' is not null
      union
      select 'tidewell.window|' || o.scheduled_date::text || '|' || o.time_window::text
        from tidewell.orders o
       where o.order_id in (select e.v->>'order_id' from pg_catalog.jsonb_array_elements(p_orders) e(v))
         and o.scheduled_date is not null and o.time_window is not null
    ) s order by k
  loop
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_key));
  end loop;

  for v_o in select * from pg_catalog.jsonb_array_elements(p_orders) loop
    insert into tidewell.orders (order_id, customer_name, phone, phone_last4, email,
      address, neighbourhood, zone, appliance, issue, status, technician,
      scheduled_date, time_window, total_amount, paid, updated_at, raw, data_issues)
    values (
      v_o->>'order_id', v_o->>'customer_name', v_o->>'phone', v_o->>'phone_last4', v_o->>'email',
      v_o->>'address', v_o->>'neighbourhood', v_o->>'zone', v_o->>'appliance', v_o->>'issue',
      (v_o->>'status')::tidewell.order_status, v_o->>'technician',
      (v_o->>'scheduled_date')::date, (v_o->>'time_window')::tidewell.visit_window,
      (v_o->>'total_amount')::numeric, (v_o->>'paid')::boolean, (v_o->>'updated_at')::date,
      coalesce(v_o->'raw', '{}'::jsonb),
      coalesce((select pg_catalog.array_agg(x.t) from pg_catalog.jsonb_array_elements_text(v_o->'data_issues') x(t)), '{}'))
    on conflict (order_id) do update set
      customer_name = excluded.customer_name, phone = excluded.phone,
      phone_last4 = excluded.phone_last4, email = excluded.email,
      address = excluded.address, neighbourhood = excluded.neighbourhood,
      zone = excluded.zone, appliance = excluded.appliance, issue = excluded.issue,
      status = excluded.status, technician = excluded.technician,
      scheduled_date = excluded.scheduled_date, time_window = excluded.time_window,
      total_amount = excluded.total_amount, paid = excluded.paid,
      updated_at = excluded.updated_at, raw = excluded.raw, data_issues = excluded.data_issues;

    if v_o ? 'note' then
      if v_o->>'note' is null or v_o->>'note' = '' then
        delete from tidewell.order_internal_notes where order_id = v_o->>'order_id';
      else
        insert into tidewell.order_internal_notes (order_id, note)
        values (v_o->>'order_id', v_o->>'note')
        on conflict (order_id) do update set note = excluded.note;
      end if;
    end if;
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

-- ============================================================ EXECUTE
-- Per-schema default privileges cannot remove PUBLIC's EXECUTE, so every
-- function is closed explicitly, then opened only where needed.
revoke all on function tidewell.token_hash(text) from public, anon, authenticated, service_role;
revoke all on function tidewell.live_staff_session(text) from public, anon, authenticated, service_role;
revoke all on function tidewell.require_read_committed() from public, anon, authenticated, service_role;
revoke all on function tidewell.set_staff_password_hash(text) from public, anon, authenticated, service_role;
revoke all on function tidewell.staff_login(text, text) from public, anon, authenticated;
revoke all on function tidewell.staff_session_check(text) from public, anon, authenticated;
revoke all on function tidewell.staff_logout(text) from public, anon, authenticated;
revoke all on function tidewell.verify_order_access(text, text, text, text, uuid) from public, anon, authenticated;
revoke all on function tidewell.confirm_booking(uuid, text) from public, anon, authenticated;
revoke all on function tidewell.cancel_booking_staff(uuid, text, text) from public, anon, authenticated;
revoke all on function tidewell.cancel_booking_customer(text, text, text, uuid, text) from public, anon, authenticated;
revoke all on function tidewell.purge_security_logs() from public, anon, authenticated;
revoke all on function tidewell.sync_orders(jsonb) from public, anon, authenticated, service_role;
-- Superseded counters: their callers could reset limits.
revoke all on function tidewell.begin_login_attempt(text, integer) from public, anon, authenticated, service_role;
revoke all on function tidewell.begin_verification_attempt(text, text, uuid, integer, integer)
  from public, anon, authenticated, service_role;

grant execute on function tidewell.staff_login(text, text) to service_role;
grant execute on function tidewell.staff_session_check(text) to service_role;
grant execute on function tidewell.staff_logout(text) to service_role;
grant execute on function tidewell.verify_order_access(text, text, text, text, uuid) to service_role;
grant execute on function tidewell.confirm_booking(uuid, text) to service_role;
grant execute on function tidewell.cancel_booking_staff(uuid, text, text) to service_role;
grant execute on function tidewell.cancel_booking_customer(text, text, text, uuid, text) to service_role;
grant execute on function tidewell.purge_security_logs() to service_role;
grant execute on function tidewell.sync_orders(jsonb) to tidewell_order_sync;

commit;
