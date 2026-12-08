-- Security regression tests for PROPOSED 0003 (on top of 0001, 0002,
-- 0002a), with the Supabase-like roles from setup-roles-supabase.sql.
-- Each "-- @check" section is independent; plain SQL, so it also runs
-- under psql on a real server (run-real-postgres.sh).

-- @check privileges: no write privilege on bookings for any API role, direct or inherited
do $$
declare
  r text;
  c text;
  p text;
  member_of text;
begin
  foreach r in array array['service_role','anon','authenticated','authenticator'] loop
    foreach p in array array['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
      -- has_table_privilege follows role membership/inheritance.
      assert not has_table_privilege(r, 'tidewell.bookings', p),
        format('%s has %s on bookings', r, p);
    end loop;
    for c in select attname from pg_attribute
              where attrelid = 'tidewell.bookings'::regclass and attnum > 0 and not attisdropped loop
      assert not has_column_privilege(r, 'tidewell.bookings', c, 'UPDATE'),
        format('%s can UPDATE column %s', r, c);
      assert not has_column_privilege(r, 'tidewell.bookings', c, 'INSERT'),
        format('%s can INSERT column %s', r, c);
    end loop;
    assert not has_sequence_privilege(r, 'tidewell.booking_ref_seq', 'USAGE,UPDATE'),
      format('%s can use booking_ref_seq', r);
  end loop;

  -- Every role service_role is a member of (directly or indirectly) is
  -- also checked, in case a privilege arrives through it.
  for member_of in
    select rolname from pg_roles
     where rolname <> 'service_role' and pg_has_role('service_role', oid, 'MEMBER')
  loop
    assert not has_table_privilege(member_of, 'tidewell.bookings', 'INSERT,UPDATE,DELETE,TRUNCATE'),
      format('service_role inherits writes through %s', member_of);
  end loop;

  -- PUBLIC holds nothing on bookings.
  assert not exists (
    select 1 from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
     where c.oid = 'tidewell.bookings'::regclass and a.grantee = 0),
    'PUBLIC has privileges on bookings';

  assert has_table_privilege('service_role', 'tidewell.bookings', 'SELECT'),
    'service_role lost SELECT (needed by the staff view)';
  assert not pg_has_role('service_role',
    (select relowner from pg_class where oid = 'tidewell.bookings'::regclass), 'MEMBER'),
    'service_role is a member of the table owner';
  assert not has_schema_privilege('service_role', 'tidewell', 'CREATE'),
    'service_role can CREATE in tidewell';
  assert not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'tidewell' and pg_get_userbyid(c.relowner) = 'service_role'),
    'service_role owns objects in tidewell';
  assert (select relrowsecurity from pg_class where oid = 'tidewell.bookings'::regclass),
    'RLS no longer enabled on bookings';
  assert not has_schema_privilege('anon', 'tidewell', 'USAGE'), 'anon has schema usage';
end $$;

-- @check functions: SECURITY DEFINER, fixed search_path, owner, EXECUTE, no custom setting
do $$
declare
  f record;
  owner oid := (select relowner from pg_class where oid = 'tidewell.bookings'::regclass);
  sig text;
  r text;
begin
  for f in select p.oid, p.proname, p.prosecdef, p.proconfig, p.proowner, p.prosrc
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'tidewell' loop
    assert f.proconfig @> array['search_path=""'], format('%s: search_path not fixed', f.proname);
    -- No function may read or set the old guard setting.
    assert f.prosrc not like '%tidewell.booking_write%'
       and f.prosrc not like '%current_setting(''tidewell.%'
       and f.prosrc not like '%set_config(''tidewell.%',
      format('%s still uses the tidewell.booking_write setting', f.proname);
    if f.proname in ('create_booking_atomic', 'confirm_booking', 'cancel_booking') then
      assert f.prosecdef, format('%s is not SECURITY DEFINER', f.proname);
      assert f.proowner = owner, format('%s not owned by the schema owner', f.proname);
    else
      assert not f.prosecdef, format('%s should not be SECURITY DEFINER', f.proname);
    end if;
  end loop;

  foreach sig in array array[
    'tidewell.create_booking_atomic(uuid,text,text,text,text,text,text,text,text,text,text,date,tidewell.visit_window,text,boolean,boolean,text)',
    'tidewell.confirm_booking(uuid,text)',
    'tidewell.cancel_booking(uuid,text,text,text)'] loop
    assert has_function_privilege('service_role', sig, 'EXECUTE'), 'service_role cannot execute ' || sig;
    foreach r in array array['anon','authenticated'] loop
      assert not has_function_privilege(r, sig, 'EXECUTE'), format('%s can execute %s', r, sig);
    end loop;
    assert not exists (
      select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
       where p.oid = sig::regprocedure and a.grantee = 0),
      'PUBLIC can execute ' || sig;
  end loop;
  assert not has_function_privilege('service_role', 'tidewell.bookings_guard()', 'EXECUTE'),
    'service_role can execute the trigger function';
end $$;

-- @check direct INSERT, UPDATE (every capacity field and status), DELETE, TRUNCATE fail as service_role
set role service_role;
do $$
declare
  b tidewell.bookings;
  stmt text;
begin
  b := tidewell.create_booking_atomic(null,'D1','202-555-0161','2025550161',null,'1 A St',
    'Eastgate','A','dishwasher','Bosch','x','2026-12-14','morning','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2026-12-14','morning'));
  assert b.status = 'requested', 'created as ' || b.status;

  foreach stmt in array array[
    format($q$insert into tidewell.bookings (customer_name, phone, phone_digits, address, neighbourhood,
      zone, appliance, brand, fault, visit_date, time_window, technician, slot)
      values ('X','202-555-0162','2025550162','2 A St','Eastgate','A','dishwasher','Bosch','x',
      '2026-12-14','afternoon','Tom Alvarez',1)$q$),
    format('update tidewell.bookings set status = %L where id = %L', 'confirmed', b.id),
    format('update tidewell.bookings set status = %L where id = %L', 'cancelled', b.id),
    format('update tidewell.bookings set technician = %L where id = %L', 'Sam Okafor', b.id),
    format('update tidewell.bookings set visit_date = %L where id = %L', '2026-12-15', b.id),
    format('update tidewell.bookings set time_window = %L where id = %L', 'evening', b.id),
    format('update tidewell.bookings set slot = 2 where id = %L', b.id),
    format('update tidewell.bookings set appliance = %L where id = %L', 'refrigerator', b.id),
    format('update tidewell.bookings set zone = %L where id = %L', 'B', b.id),
    format('update tidewell.bookings set customer_name = %L where id = %L', 'Changed', b.id),
    format('delete from tidewell.bookings where id = %L', b.id),
    'truncate tidewell.bookings',
    $q$select nextval('tidewell.booking_ref_seq')$q$
  ] loop
    begin
      execute stmt;
      raise exception 'direct write succeeded: %', stmt;
    exception when insufficient_privilege then
      null;
    end;
  end loop;
  assert (select status from tidewell.bookings where id = b.id) = 'requested', 'booking changed';
end $$;
reset role;

-- @check no custom setting can bypass the privilege boundary
set role service_role;
do $$
declare
  b tidewell.bookings;
  mode text;
begin
  b := tidewell.create_booking_atomic(null,'D2','202-555-0163','2025550163',null,'3 A St',
    'Eastgate','A','dishwasher','Bosch','x','2026-12-14','afternoon','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2026-12-14','afternoon'));
  foreach mode in array array['create','staff_confirm','controlled','on','true'] loop
    perform set_config('tidewell.booking_write', mode, true);
    begin
      update tidewell.bookings set status = 'confirmed' where id = b.id;
      raise exception 'setting % allowed a direct confirm', mode;
    exception when insufficient_privilege then null; end;
    begin
      insert into tidewell.bookings (customer_name, phone, phone_digits, address, neighbourhood,
        zone, appliance, brand, fault, visit_date, time_window, technician, slot)
      values ('X','202-555-0164','2025550164','4 A St','Eastgate','A','dishwasher','Bosch','x',
        '2026-12-14','evening','Tom Alvarez',1);
      raise exception 'setting % allowed a direct insert', mode;
    exception when insufficient_privilege then null; end;
  end loop;
  perform set_config('tidewell.booking_write', '', true);
end $$;
reset role;

-- @check the PostgREST path (authenticator -> service_role) gets the same limits
set role authenticator;
set role service_role;
do $$
declare b tidewell.bookings;
begin
  b := tidewell.create_booking_atomic(null,'D3','202-555-0165','2025550165',null,'5 A St',
    'Eastgate','A','dishwasher','Bosch','x','2026-12-15','morning','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2026-12-15','morning'));
  assert b.status = 'requested', 'RPC path broken';
  begin
    update tidewell.bookings set status = 'confirmed' where id = b.id;
    raise exception 'direct confirm via authenticator succeeded';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
set role authenticator;
do $$ begin
  -- authenticator itself (NOINHERIT) has no rights in tidewell at all.
  perform 1 from tidewell.bookings;
  raise exception 'authenticator read bookings without SET ROLE';
exception when insufficient_privilege then null; end $$;
reset role;

-- @check capacity, unassigned jobs, stale fingerprint and duplicates still enforced
set role service_role;
insert into tidewell.orders (order_id, customer_name, phone, phone_last4, address,
  neighbourhood, zone, appliance, issue, status, technician, scheduled_date,
  time_window, updated_at, raw)
values ('TW-9500','S','(202) 555-0170','0170','x, Pinecrest','Pinecrest','B','refrigerator','x',
        'scheduled',null,'2026-12-19','morning','2026-11-30','{}'),
       ('TW-9501','S','(202) 555-0171','0171','x, Eastgate','Eastgate','A','dishwasher','x',
        'scheduled','Sam Okafor','2026-12-16','evening','2026-11-30','{}'),
       ('TW-9502','S','(202) 555-0172','0172','x, Eastgate','Eastgate','A','dishwasher','x',
        'scheduled','Sam Okafor','2026-12-16','evening','2026-11-30','{}');
do $$
declare f text;
begin
  -- Saturday, zone B fridge: only Grace; one unassigned order needs her.
  f := tidewell.window_jobs_fingerprint('2026-12-19', 'morning');
  perform tidewell.create_booking_atomic(null,'C1','202-555-0173','2025550173',null,'1 B St',
    'Pinecrest','B','refrigerator','LG','x','2026-12-19','morning','Grace Lin',false,false,f);
  begin
    perform tidewell.create_booking_atomic(null,'C2','202-555-0174','2025550174',null,'2 B St',
      'Pinecrest','B','refrigerator','LG','x','2026-12-19','morning','Grace Lin',false,false,f);
    raise exception 'stale fingerprint accepted';
  exception when raise_exception then
    assert sqlerrm = 'capacity_changed', 'stale: ' || sqlerrm;
  end;

  begin
    perform tidewell.create_booking_atomic(null,'C3','202-555-0175','2025550175',null,'3 B St',
      'Eastgate','A','dishwasher','Bosch','x','2026-12-16','evening','Sam Okafor',false,false,
      tidewell.window_jobs_fingerprint('2026-12-16','evening'));
    raise exception 'third job for Sam accepted';
  exception when raise_exception then
    assert sqlerrm = 'slot_full', 'cap: ' || sqlerrm;
  end;

  perform tidewell.create_booking_atomic(null,'C4','202-555-0176','2025550176',null,'4 B St',
    'Eastgate','A','dishwasher','Bosch','x','2026-12-16','morning','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2026-12-16','morning'));
  begin
    perform tidewell.create_booking_atomic(null,'C4','202-555-0176','2025550176',null,'4 B St',
      'Eastgate','A','dishwasher','Bosch','x','2026-12-16','morning','Sam Okafor',false,false,
      tidewell.window_jobs_fingerprint('2026-12-16','morning'));
    raise exception 'duplicate customer accepted';
  exception when raise_exception then
    assert sqlerrm = 'duplicate_booking', 'dup: ' || sqlerrm;
  end;
end $$;
reset role;

-- @check confirmation: only a live, non-revoked staff session
set role service_role;
insert into tidewell.staff_sessions (token_hash, expires_at)
values (encode(sha256(convert_to('t3-live-token', 'UTF8')), 'hex'), now() + interval '8 hours'),
       (encode(sha256(convert_to('t3-revoked-token', 'UTF8')), 'hex'), now() + interval '8 hours');
insert into tidewell.staff_sessions (token_hash, created_at, expires_at)
values (encode(sha256(convert_to('t3-expired-token', 'UTF8')), 'hex'),
        now() - interval '9 hours', now() - interval '1 hour');
delete from tidewell.staff_sessions
 where token_hash = encode(sha256(convert_to('t3-revoked-token', 'UTF8')), 'hex');
do $$
declare
  b tidewell.bookings;
  bad text;
begin
  b := tidewell.create_booking_atomic(null,'F1','202-555-0187','2025550187',null,'7 A St',
    'Eastgate','A','dishwasher','Bosch','x','2026-12-17','morning','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2026-12-17','morning'));
  foreach bad in array array['', 'guess', 't3-expired-token', 't3-revoked-token',
                             encode(sha256(convert_to('t3-live-token', 'UTF8')), 'hex')] loop
    begin
      perform tidewell.confirm_booking(b.id, bad);
      raise exception 'confirmed with token %', bad;
    exception when raise_exception then
      assert sqlerrm = 'staff_session_invalid', format('%s: %s', bad, sqlerrm);
    end;
  end loop;
  begin
    perform tidewell.confirm_booking(b.id, null);
    raise exception 'confirmed with NULL token';
  exception when raise_exception then
    assert sqlerrm = 'staff_session_invalid', 'null: ' || sqlerrm;
  end;
  perform set_config('tidewell.booking_write', 'staff_confirm', true);
  begin
    perform tidewell.confirm_booking(b.id, 'guess');
    raise exception 'setting helped confirm';
  exception when raise_exception then
    assert sqlerrm = 'staff_session_invalid', 'setting: ' || sqlerrm;
  end;
  perform set_config('tidewell.booking_write', '', true);

  assert (tidewell.confirm_booking(b.id, 't3-live-token')).status = 'confirmed', 'live token failed';
  begin
    perform tidewell.confirm_booking(b.id, 't3-live-token');
    raise exception 'confirmed twice';
  exception when raise_exception then
    assert sqlerrm = 'booking_not_requested', 'twice: ' || sqlerrm;
  end;
end $$;
reset role;

-- @check cancellation only through cancel_booking, by staff or the customer
set role service_role;
insert into tidewell.staff_sessions (token_hash, expires_at)
values (encode(sha256(convert_to('t3-cancel-token', 'UTF8')), 'hex'), now() + interval '8 hours');
do $$
declare
  b1 tidewell.bookings;
  b2 tidewell.bookings;
  bad text;
  r tidewell.bookings;
begin
  b1 := tidewell.create_booking_atomic(null,'G1','202-555-0181','2025550181',null,'1 G St',
    'Eastgate','A','dishwasher','Bosch','x','2026-12-18','morning','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2026-12-18','morning'));
  b2 := tidewell.create_booking_atomic(null,'G2','202-555-0182','2025550182',null,'2 G St',
    'Eastgate','A','dishwasher','Bosch','x','2026-12-18','morning','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2026-12-18','morning'));

  begin
    update tidewell.bookings set status = 'cancelled' where id = b1.id;
    raise exception 'direct cancel succeeded';
  exception when insufficient_privilege then null; end;

  foreach bad in array array['0182', '9999', '181', 'abcd'] loop
    begin
      perform tidewell.cancel_booking(b1.id, 'test', null, bad);
      raise exception 'cancelled with last4 %', bad;
    exception when raise_exception then
      assert sqlerrm = 'cancel_not_authorized', format('%s: %s', bad, sqlerrm);
    end;
  end loop;
  begin
    perform tidewell.cancel_booking(b1.id, 'test', 'not-a-session', null);
    raise exception 'cancelled with a fake staff token';
  exception when raise_exception then
    assert sqlerrm = 'cancel_not_authorized', 'fake token: ' || sqlerrm;
  end;
  begin
    perform tidewell.cancel_booking(b1.id, 'test');
    raise exception 'cancelled without any authorisation';
  exception when raise_exception then
    assert sqlerrm = 'cancel_not_authorized', 'none: ' || sqlerrm;
  end;
  begin
    perform tidewell.cancel_booking('00000000-0000-0000-0000-00000000dead', 'x', null, '0181');
    raise exception 'unknown booking cancelled';
  exception when raise_exception then
    assert sqlerrm = 'cancel_not_authorized', 'unknown: ' || sqlerrm;
  end;

  r := tidewell.cancel_booking(b1.id, 'customer asked', null, '0181');
  assert r.status = 'cancelled' and r.cancelled_by = 'customer' and r.cancelled_at is not null, 'customer cancel';
  begin
    perform tidewell.cancel_booking(b1.id, 'again', null, '0181');
    raise exception 'cancelled twice';
  exception when raise_exception then
    assert sqlerrm = 'booking_not_active', 'twice: ' || sqlerrm;
  end;

  r := tidewell.confirm_booking(b2.id, 't3-cancel-token');
  r := tidewell.cancel_booking(b2.id, 'office', 't3-cancel-token', null);
  assert r.status = 'cancelled' and r.cancelled_by = 'staff', 'staff cancel of a confirmed booking';

  -- Cancelling freed both slots.
  r := tidewell.create_booking_atomic(null,'G3','202-555-0183','2025550183',null,'3 G St',
    'Eastgate','A','dishwasher','Bosch','x','2026-12-18','morning','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2026-12-18','morning'));
  assert r.slot = 1, 'freed slot not reused';
end $$;
reset role;

-- @check the trigger also binds the owner and SECURITY DEFINER code (defence in depth)
do $$
declare b tidewell.bookings;
begin
  set local role service_role;
  b := tidewell.create_booking_atomic(null,'H1','202-555-0184','2025550184',null,'1 H St',
    'Eastgate','A','dishwasher','Bosch','x','2026-12-21','morning','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2026-12-21','morning'));
  reset role;
  -- Now running as the owner, which has full table privileges.
  begin
    update tidewell.bookings set technician = 'Sam Okafor' where id = b.id;
    raise exception 'owner reassigned in place';
  exception when raise_exception then
    assert sqlerrm = 'booking_write_not_allowed', 'owner reassign: ' || sqlerrm;
  end;
  begin
    update tidewell.bookings set status = 'cancelled' where id = b.id;
    raise exception 'owner cancelled without cancel details';
  exception when check_violation then null; end;
  begin
    delete from tidewell.bookings where id = b.id;
    raise exception 'owner deleted a booking';
  exception when raise_exception then
    assert sqlerrm = 'booking_write_not_allowed', 'owner delete: ' || sqlerrm;
  end;
end $$;

-- @check anon and authenticated are refused at runtime
set role anon;
do $$ begin
  perform tidewell.cancel_booking('00000000-0000-0000-0000-00000000dead', 'x', null, '0000');
  raise exception 'anon reached cancel_booking';
exception when insufficient_privilege then null; end $$;
reset role;
set role authenticated;
do $$ begin
  perform tidewell.confirm_booking('00000000-0000-0000-0000-00000000dead', 'x');
  raise exception 'authenticated reached confirm_booking';
exception when insufficient_privilege then null; end $$;
reset role;
