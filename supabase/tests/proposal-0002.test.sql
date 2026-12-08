-- Checks for the PROPOSED migration 0002 (applied on top of 0001 in a
-- throwaway PGlite database). Each "-- @check" section is independent.

-- @check booking status: new bookings are requests, not confirmations
do $$ begin
  assert (select array_agg(e.enumlabel::text order by e.enumsortorder)
            from pg_enum e join pg_type t on t.oid = e.enumtypid
            join pg_namespace n on n.oid = t.typnamespace
           where n.nspname='tidewell' and t.typname='booking_status')
         = array['requested','confirmed','cancelled'], 'booking_status values wrong';
  assert (select column_default from information_schema.columns
           where table_schema='tidewell' and table_name='bookings' and column_name='status')
         like '''requested''%', 'default is not requested';
  assert (select indexdef from pg_indexes where indexname='bookings_technician_slot_uniq')
         like '%requested%confirmed%', 'slot index does not cover requested';
  assert (select indexdef from pg_indexes where indexname='bookings_customer_window_uniq')
         like '%requested%confirmed%', 'customer index does not cover requested';
  assert not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                      where n.nspname='tidewell' and p.proname='create_booking_atomic'
                        and p.pronargs = 16), 'old 16-argument function still exists';
end $$;

-- @check the stale-read overbooking from 0001 is refused
set role service_role;
insert into tidewell.orders (order_id, customer_name, phone, phone_last4, address,
  neighbourhood, zone, appliance, issue, status, technician, scheduled_date,
  time_window, updated_at, raw)
values ('TW-9100', 'Synthetic', '(202) 555-0100', '0100', '1 Test St, Pinecrest',
  'Pinecrest', 'B', 'refrigerator', 'x', 'scheduled', null, '2026-12-05',
  'morning', '2026-11-30', '{}');
do $$ declare f text; b tidewell.bookings; begin
  -- Both requests read the same fingerprint before either is stored.
  f := tidewell.window_jobs_fingerprint('2026-12-05', 'morning');
  b := tidewell.create_booking_atomic(null,'P1','202-555-0111','2025550111',null,
    '1 A St','Pinecrest','B','refrigerator','LG','x','2026-12-05','morning','Grace Lin',false,false,f);
  assert b.status = 'requested', 'booking stored as ' || b.status;
  begin
    perform tidewell.create_booking_atomic(null,'P2','202-555-0112','2025550112',null,
      '2 A St','Pinecrest','B','refrigerator','LG','x','2026-12-05','morning','Grace Lin',false,false,f);
    raise exception 'stale second request was accepted';
  exception when raise_exception then
    assert sqlerrm = 'capacity_changed', 'expected capacity_changed, got ' || sqlerrm;
  end;
  assert (select count(*) from tidewell.bookings) = 1, 'second booking stored';
end $$;
reset role;

-- @check the per-technician limit holds even with a fresh fingerprint
set role service_role;
do $$ declare f text; begin
  insert into tidewell.orders (order_id, customer_name, phone, phone_last4, address,
    neighbourhood, zone, appliance, issue, status, technician, scheduled_date,
    time_window, updated_at, raw)
  values ('TW-9200','S','(202) 555-0120','0120','x, Eastgate','Eastgate','A','dishwasher','x',
          'scheduled','Tom Alvarez','2026-12-02','afternoon','2026-11-30','{}'),
         ('TW-9201','S','(202) 555-0121','0121','x, Eastgate','Eastgate','A','dishwasher','x',
          'scheduled','Tom Alvarez','2026-12-02','afternoon','2026-11-30','{}');
  f := tidewell.window_jobs_fingerprint('2026-12-02', 'afternoon');
  perform tidewell.create_booking_atomic(null,'P3','202-555-0113','2025550113',null,
    '3 A St','Eastgate','A','dishwasher','Bosch','x','2026-12-02','afternoon','Tom Alvarez',false,false,f);
  raise exception 'third job for Tom was accepted';
exception when raise_exception then
  assert sqlerrm = 'slot_full', 'expected slot_full, got ' || sqlerrm;
end $$;
reset role;

-- @check the fingerprint changes on booking, cancellation, new order and reassignment
set role service_role;
do $$ declare f0 text; f1 text; f2 text; f3 text; f4 text; b tidewell.bookings; begin
  f0 := tidewell.window_jobs_fingerprint('2026-12-03', 'evening');
  b := tidewell.create_booking_atomic(null,'P4','202-555-0114','2025550114',null,
    '4 A St','Eastgate','A','dishwasher','Bosch','x','2026-12-03','evening','Tom Alvarez',false,false,f0);
  f1 := tidewell.window_jobs_fingerprint('2026-12-03', 'evening');
  assert f1 <> f0, 'booking did not change the fingerprint';
  update tidewell.bookings set status = 'cancelled' where id = b.id;
  f2 := tidewell.window_jobs_fingerprint('2026-12-03', 'evening');
  assert f2 = f0, 'cancelling should restore the original fingerprint';
  insert into tidewell.orders (order_id, customer_name, phone, phone_last4, address,
    neighbourhood, zone, appliance, issue, status, technician, scheduled_date,
    time_window, updated_at, raw)
  values ('TW-9300','S','(202) 555-0130','0130','x, Eastgate','Eastgate','A','dishwasher','x',
          'scheduled',null,'2026-12-03','evening','2026-11-30','{}');
  f3 := tidewell.window_jobs_fingerprint('2026-12-03', 'evening');
  assert f3 <> f2, 'new unassigned order did not change the fingerprint';
  update tidewell.orders set technician = 'Sam Okafor' where order_id = 'TW-9300';
  f4 := tidewell.window_jobs_fingerprint('2026-12-03', 'evening');
  assert f4 <> f3, 'reassignment did not change the fingerprint';
  assert tidewell.window_jobs_fingerprint('2026-12-03', 'evening') = f4, 'fingerprint not stable';
end $$;
reset role;

-- @check duplicate customer and Sunday rules still hold
set role service_role;
do $$ declare f text; begin
  f := tidewell.window_jobs_fingerprint('2026-12-02', 'morning');
  perform tidewell.create_booking_atomic(null,'P5','202-555-0115','2025550115',null,
    '5 A St','Eastgate','A','dishwasher','Bosch','x','2026-12-02','morning','Tom Alvarez',false,false,f);
  f := tidewell.window_jobs_fingerprint('2026-12-02', 'morning');
  perform tidewell.create_booking_atomic(null,'P5','202-555-0115','2025550115',null,
    '5 A St','Eastgate','A','dishwasher','Bosch','x','2026-12-02','morning','Sam Okafor',false,false,f);
  raise exception 'duplicate customer booking accepted';
exception when raise_exception then
  assert sqlerrm = 'duplicate_booking', 'expected duplicate_booking, got ' || sqlerrm;
end $$;
do $$ declare f text; begin
  f := tidewell.window_jobs_fingerprint('2026-12-06', 'morning');
  perform tidewell.create_booking_atomic(null,'P6','202-555-0116','2025550116',null,
    '6 A St','Eastgate','A','dishwasher','Bosch','x','2026-12-06','morning','Sam Okafor',false,false,f);
  raise exception 'Sunday booking accepted';
exception when check_violation then null; end $$;
reset role;

-- @check verification attempts: counted per order and per client, not per conversation
set role service_role;
insert into tidewell.conversations (id) values
  ('00000000-0000-0000-0000-000000000001'), ('00000000-0000-0000-0000-000000000002');
do $$ declare x record; o text := repeat('a',64); c text := repeat('c',64); begin
  select * into x from tidewell.begin_verification_attempt(o, c, '00000000-0000-0000-0000-000000000001', 86400, 3600);
  assert x.order_failures = 0 and x.client_failures = 0 and x.conversation_failures = 0, 'first attempt';
  select * into x from tidewell.begin_verification_attempt(o, c, '00000000-0000-0000-0000-000000000001', 86400, 3600);
  assert x.order_failures = 1 and x.conversation_failures = 1, 'second attempt';
  -- A new conversation does not reset the order or client counters.
  select * into x from tidewell.begin_verification_attempt(o, c, '00000000-0000-0000-0000-000000000002', 86400, 3600);
  assert x.order_failures = 2 and x.client_failures = 2 and x.conversation_failures = 0,
    format('new conversation reset counters: %s', x);
  -- No conversation at all does not help either.
  select * into x from tidewell.begin_verification_attempt(o, c, null, 86400, 3600);
  assert x.order_failures = 3, 'null conversation bypassed the order counter';
  -- Another order from the same client still counts against the client.
  select * into x from tidewell.begin_verification_attempt(repeat('b',64), c, null, 86400, 3600);
  assert x.order_failures = 0 and x.client_failures = 4, 'client counter not shared across orders';
  -- Another client attacking the same order still counts against the order.
  select * into x from tidewell.begin_verification_attempt(o, repeat('d',64), null, 86400, 3600);
  assert x.order_failures = 4 and x.client_failures = 0, 'order counter not shared across clients';
end $$;
reset role;

-- @check verification attempts: success is not a failure; old failures expire
set role service_role;
do $$ declare x record; o text := repeat('e',64); c text := repeat('f',64); begin
  select * into x from tidewell.begin_verification_attempt(o, c, null, 86400, 3600);
  update tidewell.verification_attempts set succeeded = true where id = x.attempt_id;
  select * into x from tidewell.begin_verification_attempt(o, c, null, 86400, 3600);
  assert x.order_failures = 0, 'a successful attempt was counted';
  update tidewell.verification_attempts set created_at = now() - interval '25 hours' where order_key = o;
  select * into x from tidewell.begin_verification_attempt(o, c, null, 86400, 3600);
  assert x.order_failures = 0 and x.client_failures = 0, 'expired failures still counted';
end $$;
do $$ begin
  insert into tidewell.verification_attempts (order_key, client_key) values ('TW-1024', repeat('a',64));
  raise exception 'raw order ID accepted as order_key';
exception when check_violation then null; end $$;
reset role;

-- @check new objects: RLS on, anon/authenticated refused, service_role allowed
do $$ declare r text; begin
  assert (select relrowsecurity from pg_class where oid='tidewell.verification_attempts'::regclass), 'RLS off';
  foreach r in array array['anon','authenticated'] loop
    assert not has_table_privilege(r, 'tidewell.verification_attempts', 'select,insert,update,delete'), r || ' has table access';
    assert not has_function_privilege(r, 'tidewell.begin_verification_attempt(text,text,uuid,integer,integer)', 'execute'), r || ' can verify';
    assert not has_function_privilege(r, 'tidewell.window_jobs_fingerprint(date,tidewell.visit_window)', 'execute'), r || ' can fingerprint';
    assert not has_function_privilege(r, 'tidewell.create_booking_atomic(uuid,text,text,text,text,text,text,text,text,text,text,date,tidewell.visit_window,text,boolean,boolean,text)', 'execute'), r || ' can book';
  end loop;
  assert not has_function_privilege('public', 'tidewell.begin_verification_attempt(text,text,uuid,integer,integer)', 'execute'), 'PUBLIC can verify';
  assert has_function_privilege('service_role', 'tidewell.create_booking_atomic(uuid,text,text,text,text,text,text,text,text,text,text,date,tidewell.visit_window,text,boolean,boolean,text)', 'execute'), 'service_role cannot book';
  assert has_table_privilege('service_role', 'tidewell.verification_attempts', 'select,insert,update'), 'service_role lacks table access';
end $$;
set role anon;
do $$ begin
  perform 1 from tidewell.verification_attempts;
  raise exception 'anon read verification_attempts';
exception when insufficient_privilege then null; end $$;
reset role;
