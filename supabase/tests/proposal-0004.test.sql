-- Security regression tests for PROPOSED 0004 (on 0001, 0002, 0002a, 0003)
-- with the Supabase-like roles. Plain SQL: runs in PGlite (section by
-- section) and under psql (run-real-postgres.sh). Synthetic data only.
--
-- @check setup: the owner sets the office password (bcrypt cost 4 for speed)
select tidewell.set_staff_password_hash(
  extensions.crypt('correct horse battery staple', extensions.gen_salt('bf', 4)));

-- @check privileges: security tables cannot be written (or sessions read) by API roles, directly or inherited
do $$
declare
  r text;
  t text;
  member_of text;
begin
  foreach r in array array['service_role','anon','authenticated','authenticator'] loop
    foreach t in array array['tidewell.staff_sessions','tidewell.staff_credentials','tidewell.cancellation_attempts'] loop
      assert not has_table_privilege(r, t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'),
        format('%s has privileges on %s', r, t);
    end loop;
    foreach t in array array['tidewell.staff_login_attempts','tidewell.verification_attempts',
                             'tidewell.orders','tidewell.order_internal_notes','tidewell.bookings'] loop
      assert not has_table_privilege(r, t, 'INSERT,UPDATE,DELETE,TRUNCATE'),
        format('%s can write %s', r, t);
    end loop;
    assert not has_column_privilege(r, 'tidewell.staff_sessions', 'revoked_at', 'UPDATE'), r || ' can revoke directly';
    assert not has_column_privilege(r, 'tidewell.staff_sessions', 'token_hash', 'SELECT'), r || ' can read token hashes';
    assert not has_column_privilege(r, 'tidewell.orders', 'technician', 'UPDATE'), r || ' can reassign orders';
    assert not has_column_privilege(r, 'tidewell.verification_attempts', 'succeeded', 'UPDATE'), r || ' can mark attempts succeeded';
  end loop;
  for member_of in select rolname from pg_roles
                    where rolname <> 'service_role' and pg_has_role('service_role', oid, 'MEMBER') loop
    assert not has_table_privilege(member_of, 'tidewell.staff_sessions', 'INSERT,UPDATE,DELETE'),
      'service_role inherits session writes through ' || member_of;
  end loop;
  assert not exists (
    select 1 from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
     where c.relnamespace = 'tidewell'::regnamespace and c.relkind = 'r' and a.grantee = 0),
    'PUBLIC holds a privilege on a tidewell table';
  assert has_table_privilege('service_role', 'tidewell.orders', 'SELECT'), 'service_role cannot read orders';
  assert not pg_has_role('service_role', 'tidewell_order_sync', 'MEMBER'), 'service_role is in tidewell_order_sync';
  assert not has_table_privilege('tidewell_order_sync', 'tidewell.orders', 'INSERT,UPDATE,DELETE'),
    'sync role can write orders without the function';
  foreach t in array array['tidewell.staff_credentials','tidewell.cancellation_attempts','tidewell.staff_sessions'] loop
    assert (select relrowsecurity from pg_class where oid = t::regclass), 'RLS off on ' || t;
  end loop;
end $$;

-- @check functions: definer, fixed search_path, no PUBLIC EXECUTE, exact service_role surface
do $$
declare
  f record;
  allowed text[] := array['confirm_booking','cancel_booking_customer','cancel_booking_staff',
    'create_booking_atomic','purge_security_logs','staff_login','staff_logout',
    'staff_session_check','verify_order_access','window_jobs_fingerprint'];
  definer text[] := array['confirm_booking','cancel_booking_customer','cancel_booking_staff',
    'create_booking_atomic','purge_security_logs','staff_login','staff_logout',
    'staff_session_check','verify_order_access','live_staff_session',
    'set_staff_password_hash','sync_orders'];
  owner oid := (select relowner from pg_class where oid = 'tidewell.bookings'::regclass);
begin
  for f in select p.oid, p.proname, p.prosecdef, p.proconfig, p.proowner, p.proacl,
                  coalesce(p.proargnames, '{}') as argnames
             from pg_proc p where p.pronamespace = 'tidewell'::regnamespace loop
    assert f.proconfig @> array['search_path=""'], f.proname || ': search_path not fixed';
    assert f.proowner = owner, f.proname || ': unexpected owner';
    assert not exists (select 1 from aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a
                        where a.grantee = 0), f.proname || ': PUBLIC can execute';
    assert (f.proname = any(definer)) = f.prosecdef, f.proname || ': SECURITY DEFINER mismatch';
    assert has_function_privilege('service_role', f.oid, 'EXECUTE') = (f.proname = any(allowed)),
      f.proname || ': unexpected service_role EXECUTE';
    assert not has_function_privilege('anon', f.oid, 'EXECUTE'), f.proname || ': anon can execute';
    assert not has_function_privilege('authenticated', f.oid, 'EXECUTE'), f.proname || ': authenticated can execute';
    assert not ('password_hash' = any(f.argnames)), f.proname || ' exposes password_hash';
  end loop;
  assert has_function_privilege('tidewell_order_sync', 'tidewell.sync_orders(jsonb)', 'EXECUTE'), 'sync role cannot sync';
  assert not exists (select 1 from pg_proc where pronamespace = 'tidewell'::regnamespace and proname = 'cancel_booking'),
    'unlimited cancel_booking still exists';
end $$;

-- @check direct session minting, revocation, counter resets and order edits fail as service_role
set role service_role;
do $$
declare stmt text;
begin
  foreach stmt in array array[
    $q$insert into tidewell.staff_sessions (token_hash, expires_at) values (repeat('a',64), now() + interval '8 hours')$q$,
    $q$update tidewell.staff_sessions set revoked_at = null$q$,
    $q$update tidewell.staff_sessions set expires_at = now() + interval '1 year'$q$,
    $q$delete from tidewell.staff_sessions$q$,
    $q$select token_hash from tidewell.staff_sessions$q$,
    $q$select password_hash from tidewell.staff_credentials$q$,
    $q$update tidewell.staff_credentials set password_hash = 'x'$q$,
    $q$delete from tidewell.staff_login_attempts$q$,
    $q$update tidewell.staff_login_attempts set succeeded = true$q$,
    $q$insert into tidewell.staff_login_attempts (ip_hash, succeeded) values (repeat('b',64), true)$q$,
    $q$delete from tidewell.verification_attempts$q$,
    $q$update tidewell.verification_attempts set succeeded = true$q$,
    $q$truncate tidewell.verification_attempts$q$,
    $q$delete from tidewell.cancellation_attempts$q$,
    $q$insert into tidewell.orders (order_id, customer_name, phone, phone_last4, address, appliance, issue, status, updated_at, raw) values ('TW-9700','S','(202) 555-0100','0100','x','dishwasher','x','scheduled','2026-11-30','{}')$q$,
    $q$update tidewell.orders set technician = 'Sam Okafor'$q$,
    $q$delete from tidewell.order_internal_notes$q$,
    $q$select tidewell.set_staff_password_hash('$2a$04$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234')$q$,
    $q$select tidewell.sync_orders('[]'::jsonb)$q$,
    $q$select tidewell.begin_verification_attempt(repeat('a',64), repeat('c',64), null, 86400, 3600)$q$,
    $q$select tidewell.begin_login_attempt(repeat('a',64), 900)$q$
  ] loop
    begin
      execute stmt;
      raise exception 'not refused: %', stmt;
    exception when insufficient_privilege then null;
    end;
  end loop;
end $$;
reset role;

-- @check login: right password creates a session; wrong or missing never does
set role service_role;
do $$
declare
  r record;
  before_n int;
begin
  before_n := (select count(*) from tidewell.staff_login_attempts);
  select * into r from tidewell.staff_login('wrong password', repeat('1',64));
  assert r.status = 'invalid' and r.token is null, 'wrong password: ' || r.status;
  select * into r from tidewell.staff_login(null, repeat('1',64));
  assert r.status = 'invalid' and r.token is null, 'null password: ' || r.status;
  select * into r from tidewell.staff_login('correct horse battery staple', 'not-a-key');
  assert r.status = 'invalid_request' and r.token is null, 'bad client key: ' || r.status;
  -- Failed attempts were recorded even though nothing was raised.
  assert (select count(*) from tidewell.staff_login_attempts) = before_n + 2, 'failed attempts not persisted';

  select * into r from tidewell.staff_login('correct horse battery staple', repeat('1',64));
  assert r.status = 'ok', 'right password: ' || r.status;
  assert r.token ~ '^[A-Za-z0-9_-]{43}$', 'token shape: ' || coalesce(r.token, 'null');
  assert r.expires_at between now() + interval '7 hours 59 minutes' and now() + interval '8 hours 1 minute', 'expiry';
  assert (select valid from tidewell.staff_session_check(r.token)), 'new session not valid';
  -- A fabricated token of the right shape is not a session.
  assert not (select valid from tidewell.staff_session_check(repeat('A', 43))), 'fabricated token valid';
  assert not (select valid from tidewell.staff_session_check(null)), 'NULL token valid';
end $$;
reset role;

-- @check revoked and expired sessions never authorise confirmation or cancellation
set role service_role;
do $$
declare
  t text;
  b tidewell.bookings;
  stale text;
  ok boolean;
begin
  t := (select token from tidewell.staff_login('correct horse battery staple', repeat('2',64)));
  b := tidewell.create_booking_atomic(null,'R1','202-555-0151','2025550151',null,'1 R St',
    'Eastgate','A','dishwasher','Bosch','x','2027-01-04','morning','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2027-01-04','morning'));
  assert tidewell.staff_logout(t), 'logout did not revoke';
  assert not tidewell.staff_logout(t), 'second logout reported success';
  assert not (select valid from tidewell.staff_session_check(t)), 'revoked session still valid';
  begin
    perform tidewell.confirm_booking(b.id, t);
    raise exception 'revoked token confirmed';
  exception when raise_exception then assert sqlerrm = 'staff_session_invalid', sqlerrm; end;
  begin
    perform tidewell.cancel_booking_staff(b.id, t, 'x');
    raise exception 'revoked token cancelled';
  exception when raise_exception then assert sqlerrm = 'staff_session_invalid', sqlerrm; end;
  begin
    perform tidewell.confirm_booking(b.id, repeat('B', 43));
    raise exception 'fabricated token confirmed';
  exception when raise_exception then assert sqlerrm = 'staff_session_invalid', sqlerrm; end;
end $$;
reset role;
-- An expired session (created by the owner with a known token) is refused too.
insert into tidewell.staff_sessions (token_hash, created_at, expires_at)
values (tidewell.token_hash(repeat('E', 43)), now() - interval '9 hours', now() - interval '1 hour');
set role service_role;
do $$
declare b tidewell.bookings;
begin
  b := tidewell.create_booking_atomic(null,'R2','202-555-0152','2025550152',null,'2 R St',
    'Eastgate','A','dishwasher','Bosch','x','2027-01-04','afternoon','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2027-01-04','afternoon'));
  assert not (select valid from tidewell.staff_session_check(repeat('E', 43))), 'expired session valid';
  begin
    perform tidewell.confirm_booking(b.id, repeat('E', 43));
    raise exception 'expired token confirmed';
  exception when raise_exception then assert sqlerrm = 'staff_session_invalid', sqlerrm; end;
  begin
    perform tidewell.cancel_booking_staff(b.id, repeat('E', 43), 'x');
    raise exception 'expired token cancelled';
  exception when raise_exception then assert sqlerrm = 'staff_session_invalid', sqlerrm; end;
end $$;
reset role;

-- @check a live login session confirms and cancels; booking protections still hold
set role service_role;
do $$
declare
  t text;
  b tidewell.bookings;
  f text;
begin
  t := (select token from tidewell.staff_login('correct horse battery staple', repeat('3',64)));
  b := tidewell.create_booking_atomic(null,'S1','202-555-0153','2025550153',null,'3 S St',
    'Eastgate','A','dishwasher','Bosch','x','2027-01-05','morning','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2027-01-05','morning'));
  assert (tidewell.confirm_booking(b.id, t)).status = 'confirmed', 'confirm failed';
  assert (tidewell.cancel_booking_staff(b.id, t, 'office')).cancelled_by = 'staff', 'staff cancel failed';
  begin
    perform tidewell.cancel_booking_staff(b.id, t, 'again');
    raise exception 'cancelled twice';
  exception when raise_exception then assert sqlerrm = 'booking_not_active', sqlerrm; end;

  f := tidewell.window_jobs_fingerprint('2027-01-05', 'afternoon');
  perform tidewell.create_booking_atomic(null,'S2','202-555-0154','2025550154',null,'4 S St',
    'Eastgate','A','dishwasher','Bosch','x','2027-01-05','afternoon','Tom Alvarez',false,false,f);
  begin
    perform tidewell.create_booking_atomic(null,'S3','202-555-0155','2025550155',null,'5 S St',
      'Eastgate','A','dishwasher','Bosch','x','2027-01-05','afternoon','Tom Alvarez',false,false,f);
    raise exception 'stale fingerprint accepted';
  exception when raise_exception then assert sqlerrm = 'capacity_changed', sqlerrm; end;
  begin
    update tidewell.bookings set status = 'confirmed' where id = b.id;
    raise exception 'direct booking write succeeded';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- @check login limits: 5 failures per client, 50 overall, cannot be reset
set role service_role;
do $$
declare r record; i int;
begin
  for i in 1..5 loop
    perform tidewell.staff_login('nope', repeat('4',64));
  end loop;
  select * into r from tidewell.staff_login('correct horse battery staple', repeat('4',64));
  assert r.status = 'throttled' and r.token is null, 'client limit: ' || r.status;
  -- A different client is still fine (global count is below 50).
  select * into r from tidewell.staff_login('correct horse battery staple', repeat('5',64));
  assert r.status = 'ok', 'other client: ' || r.status;
  -- Spraying from many clients hits the global cap.
  for i in 1..60 loop
    perform tidewell.staff_login('nope', lpad(to_hex(1000 + i), 64, '0'));
  end loop;
  select * into r from tidewell.staff_login('correct horse battery staple', repeat('6',64));
  assert r.status = 'throttled', 'global limit: ' || r.status;
end $$;
reset role;
-- TEST-ONLY cleanup by the table owner (service_role cannot do this), so
-- later sections can log in again.
delete from tidewell.staff_login_attempts;

-- @check identity verification: limits per order, client and conversation; no existence oracle
set role service_role;
insert into tidewell.conversations (id) values
  ('00000000-0000-0000-0000-0000000000a1'), ('00000000-0000-0000-0000-0000000000a2');
reset role;
select tidewell.sync_orders(jsonb_build_array(
  jsonb_build_object('order_id','TW-9801','customer_name','S','phone','(202) 555-0161','phone_last4','0161',
    'email',null,'address','1 V St, Eastgate','neighbourhood','Eastgate','zone','A','appliance','dishwasher',
    'issue','x','status','completed','technician','Tom Alvarez','scheduled_date','2026-11-18',
    'time_window','morning','total_amount',214,'paid',true,'updated_at','2026-11-18'),
  jsonb_build_object('order_id','TW-9802','customer_name','S','phone',null,'phone_last4',null,
    'email','email.only@example.test','address','2 V St, Eastgate','neighbourhood','Eastgate','zone','A',
    'appliance','dishwasher','issue','x','status','scheduled','technician','Tom Alvarez',
    'scheduled_date','2027-01-06','time_window','morning','updated_at','2026-11-30'),
  jsonb_build_object('order_id','TW-9803','customer_name','S','phone','(202) 555-0163','phone_last4','0163',
    'address','3 V St, Eastgate','neighbourhood','Eastgate','zone','A','appliance','dishwasher',
    'issue','x','status','completed','technician','Tom Alvarez','scheduled_date','2026-11-20',
    'time_window','morning','total_amount',100,'paid',true,'updated_at','2026-11-20')));
set role service_role;
do $$
declare
  s text;
  real_seq text[] := '{}';
  fake_seq text[] := '{}';
  i int;
begin
  assert (select status from tidewell.verify_order_access(' tw-9801 ', '0161', null, repeat('7',64), null)) = 'verified', 'last4';
  assert (select order_id from tidewell.verify_order_access('TW-9801', '01 61', null, repeat('7',64), null)) = 'TW-9801', 'digits only';
  assert (select status from tidewell.verify_order_access('TW-9802', null, ' Email.Only@EXAMPLE.test ', repeat('7',64), null)) = 'verified', 'email';
  assert (select status from tidewell.verify_order_access('TW-9801', null, 'x@example.test', repeat('7',64), null)) = 'not_verified', 'email for phone order';

  -- Same sequence of answers for a real and a non-existent order.
  for i in 1..6 loop
    real_seq := real_seq || (select status from tidewell.verify_order_access('TW-9803','9999',null, lpad(to_hex(2000+i),64,'0'), null));
    fake_seq := fake_seq || (select status from tidewell.verify_order_access('TW-7777','9999',null, lpad(to_hex(3000+i),64,'0'), null));
  end loop;
  assert real_seq = fake_seq, format('oracle: %s vs %s', real_seq, fake_seq);
  assert real_seq[6] = 'too_many_attempts', 'order limit not reached: ' || real_seq[6];
  -- Locked for every client and conversation, even with the right digits.
  assert (select status from tidewell.verify_order_access('TW-9803','0163',null, repeat('8',64),
          '00000000-0000-0000-0000-0000000000a1')) = 'too_many_attempts', 'lock bypassed';

  -- Conversation limit (3) on a different order.
  for i in 1..3 loop
    perform tidewell.verify_order_access('TW-9802', null, 'no@example.test', lpad(to_hex(4000+i),64,'0'),
      '00000000-0000-0000-0000-0000000000a2');
  end loop;
  assert (select status from tidewell.verify_order_access('TW-9802', null, 'email.only@example.test',
          repeat('9',64), '00000000-0000-0000-0000-0000000000a2')) = 'too_many_attempts', 'conversation limit';
  assert (select status from tidewell.verify_order_access('TW-9802', null, 'email.only@example.test',
          repeat('9',64), null)) = 'verified', 'a new conversation still works within the order limit';

  -- Client limit (10) across many orders.
  for i in 1..10 loop
    perform tidewell.verify_order_access(format('TW-%s', 5000+i), '0000', null, repeat('d',64), null);
  end loop;
  assert (select status from tidewell.verify_order_access('TW-9802', null, 'email.only@example.test',
          repeat('d',64), null)) = 'too_many_attempts', 'client limit';
end $$;
reset role;

-- @check customer cancellation: reference + last 4, persistent limits, no existence oracle
set role service_role;
do $$
declare
  b tidewell.bookings;
  r record;
  real_seq text[] := '{}';
  fake_seq text[] := '{}';
  i int;
begin
  b := tidewell.create_booking_atomic(null,'C1','202-555-0171','2025550171',null,'1 C St',
    'Eastgate','A','dishwasher','Bosch','x','2027-01-07','morning','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2027-01-07','morning'));
  select * into r from tidewell.cancel_booking_customer(b.reference, '9999', repeat('e',64), null, 'x');
  assert r.status = 'not_authorized', 'wrong digits: ' || r.status;
  select * into r from tidewell.cancel_booking_customer('BK-999999', '0171', repeat('e',64), null, 'x');
  assert r.status = 'not_authorized', 'unknown reference: ' || r.status;
  select * into r from tidewell.cancel_booking_customer(lower(' ' || b.reference), '0171', repeat('e',64), null, 'moving');
  assert r.status = 'cancelled' and r.reference = b.reference, 'customer cancel: ' || r.status;
  assert (select cancelled_by from tidewell.bookings where id = b.id) = 'customer', 'cancelled_by';
  select * into r from tidewell.cancel_booking_customer(b.reference, '0171', repeat('e',64), null, 'x');
  assert r.status = 'not_active', 'second cancel: ' || r.status;

  b := tidewell.create_booking_atomic(null,'C2','202-555-0172','2025550172',null,'2 C St',
    'Eastgate','A','dishwasher','Bosch','x','2027-01-07','afternoon','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2027-01-07','afternoon'));
  for i in 1..6 loop
    real_seq := real_seq || (select status from tidewell.cancel_booking_customer(b.reference, '9999',
                  lpad(to_hex(6000+i),64,'0'), null, 'x'));
    fake_seq := fake_seq || (select status from tidewell.cancel_booking_customer('BK-888888', '9999',
                  lpad(to_hex(7000+i),64,'0'), null, 'x'));
  end loop;
  assert real_seq = fake_seq, format('oracle: %s vs %s', real_seq, fake_seq);
  assert real_seq[6] = 'too_many_attempts', 'reference limit: ' || real_seq[6];
  select * into r from tidewell.cancel_booking_customer(b.reference, '0172', repeat('f',64), null, 'x');
  assert r.status = 'too_many_attempts', 'locked reference cancelled with right digits';
  assert (select status from tidewell.bookings where id = b.id) = 'requested', 'booking changed while locked';
end $$;
reset role;

-- @check purge removes only rows older than every limit window
insert into tidewell.verification_attempts (order_key, client_key, succeeded, created_at)
values (repeat('a',64), repeat('a',64), false, now() - interval '3 days'),
       (repeat('a',64), repeat('a',64), false, now() - interval '1 hour');
insert into tidewell.cancellation_attempts (booking_key, client_key, succeeded, created_at)
values (repeat('a',64), repeat('a',64), false, now() - interval '3 days');
set role service_role;
do $$
declare recent int;
begin
  recent := (select count(*) from tidewell.verification_attempts where created_at > now() - interval '48 hours');
  perform tidewell.purge_security_logs();
  assert (select count(*) from tidewell.verification_attempts where created_at < now() - interval '48 hours') = 0, 'old rows kept';
  assert (select count(*) from tidewell.verification_attempts where created_at > now() - interval '48 hours') = recent,
    'purge removed rows inside a limit window';
end $$;
reset role;
do $$ begin
  -- Checked as the owner: service_role cannot read cancellation_attempts.
  assert (select count(*) from tidewell.cancellation_attempts where created_at < now() - interval '48 hours') = 0,
    'old cancellation rows kept';
end $$;

-- @check orders change only through sync_orders, which also invalidates booking fingerprints
do $$
declare f1 text; f2 text; n int;
begin
  f1 := tidewell.window_jobs_fingerprint('2027-01-08', 'morning');
  set local role tidewell_order_sync;
  n := tidewell.sync_orders(jsonb_build_array(jsonb_build_object(
    'order_id','TW-9901','customer_name','S','phone','(202) 555-0181','phone_last4','0181',
    'address','1 O St, Pinecrest','neighbourhood','Pinecrest','zone','B','appliance','refrigerator',
    'issue','x','status','scheduled','technician',null,'scheduled_date','2027-01-08',
    'time_window','morning','updated_at','2026-11-30','note','synthetic internal note',
    'data_issues', jsonb_build_array('technician_unassigned'))));
  assert n = 1, 'sync count';
  begin
    insert into tidewell.orders (order_id, customer_name, phone, phone_last4, address, appliance, issue, status, updated_at, raw)
    values ('TW-9902','S','(202) 555-0182','0182','x','dishwasher','x','scheduled','2026-11-30','{}');
    raise exception 'sync role wrote orders directly';
  exception when insufficient_privilege then null; end;
  reset role;
  f2 := tidewell.window_jobs_fingerprint('2027-01-08', 'morning');
  assert f1 <> f2, 'synced order did not change the fingerprint';
  assert (select data_issues from tidewell.orders where order_id = 'TW-9901') = array['technician_unassigned'], 'issues';
  assert (select note from tidewell.order_internal_notes where order_id = 'TW-9901') = 'synthetic internal note', 'note';
end $$;

-- @check changing the password revokes every session; anon is refused at runtime
set role service_role;
create temp table t4_tok as select token from tidewell.staff_login('correct horse battery staple', repeat('0',64));
reset role;
select tidewell.set_staff_password_hash(extensions.crypt('a new office password', extensions.gen_salt('bf', 4)));
set role service_role;
do $$ begin
  assert not (select valid from tidewell.staff_session_check((select token from t4_tok))), 'session survived password change';
  assert (select status from tidewell.staff_login('correct horse battery staple', repeat('0',64))) = 'invalid', 'old password works';
end $$;
reset role;
set role anon;
do $$ begin
  perform tidewell.staff_login('x', repeat('0',64));
  raise exception 'anon reached staff_login';
exception when insufficient_privilege then null; end $$;
reset role;
