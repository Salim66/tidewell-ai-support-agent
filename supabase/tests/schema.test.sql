-- Assertions for 0001_init.sql.
--
-- Each "-- @check <name>" starts an independent section. The PGlite runner
-- (scripts/test-migration.ts) executes sections one by one and reports each
-- as pass/fail. psql (run.sh) executes the whole file and stops at the first
-- failure. Every section resets its role at the end.
\set ON_ERROR_STOP on

-- @check tables exist, RLS enabled, no policies, no extra tables
do $$
declare
  expected text[] := array['orders','order_internal_notes','conversations',
    'messages','bookings','handoffs','staff_sessions','staff_login_attempts'];
  t text;
begin
  foreach t in array expected loop
    assert exists (select 1 from pg_tables where schemaname='tidewell' and tablename=t),
      format('missing table %s', t);
    assert (select relrowsecurity from pg_class where oid = format('tidewell.%I', t)::regclass),
      format('RLS not enabled on %s', t);
    assert not exists (select 1 from pg_policies where schemaname='tidewell' and tablename=t),
      format('unexpected policy on %s', t);
  end loop;
  assert (select count(*) from pg_tables where schemaname='tidewell') = 8, 'unexpected extra tables';
end $$;

-- @check nothing created in public by the migration
do $$
begin
  assert not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname <> 'other_app_table'
      and c.relkind in ('r','S','v','i')
      and c.relname not like 'other_app_table%'),
    'migration created objects in public';
  assert not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'), 'migration created functions in public';
  assert not exists (
    select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typtype = 'e'), 'migration created enums in public';
end $$;

-- @check foreign keys and their delete rules
do $$
declare
  fk record;
  expected text[] := array[
    'order_internal_notes.order_id->orders:c',
    'messages.conversation_id->conversations:c',
    'bookings.conversation_id->conversations:n',
    'handoffs.conversation_id->conversations:c',
    'handoffs.order_id->orders:n'];
  found text[] := '{}';
begin
  for fk in
    select c.conrelid::regclass::text as src, a.attname, c.confrelid::regclass::text as dst, c.confdeltype
    from pg_constraint c
    join pg_namespace n on n.oid = c.connamespace
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where n.nspname = 'tidewell' and c.contype = 'f'
  loop
    found := found || format('%s.%s->%s:%s',
      replace(fk.src,'tidewell.',''), fk.attname, replace(fk.dst,'tidewell.',''), fk.confdeltype);
  end loop;
  assert (select array_agg(x order by x) from unnest(found) x)
       = (select array_agg(x order by x) from unnest(expected) x),
    format('foreign keys differ: %s', found);
end $$;

-- @check indexes (incl. partial unique indexes)
do $$
declare
  expected text[] := array[
    'orders_slot_idx','conversations_updated_idx','messages_conversation_idx',
    'bookings_technician_slot_uniq','bookings_customer_window_uniq',
    'bookings_created_idx','bookings_conversation_idx','handoffs_status_idx',
    'handoffs_conversation_idx','staff_sessions_expires_idx',
    'staff_login_attempts_ip_idx','staff_login_attempts_time_idx'];
  i text;
begin
  foreach i in array expected loop
    assert exists (select 1 from pg_indexes where schemaname='tidewell' and indexname=i),
      format('missing index %s', i);
  end loop;
  assert (select indexdef from pg_indexes where indexname='bookings_technician_slot_uniq')
         like '%UNIQUE%WHERE%confirmed%', 'technician slot index is not partial unique';
  assert (select indexdef from pg_indexes where indexname='bookings_customer_window_uniq')
         like '%UNIQUE%WHERE%confirmed%', 'customer window index is not partial unique';
end $$;

-- @check named check constraints exist
do $$
declare
  expected text[] := array['orders_has_contact','orders_phone_consistent',
    'bookings_no_sunday','bookings_no_saturday_evening',
    'handoffs_resolved_consistent','staff_sessions_expiry_after_creation'];
  c text;
begin
  foreach c in array expected loop
    assert exists (select 1 from pg_constraint k join pg_namespace n on n.oid=k.connamespace
                   where n.nspname='tidewell' and k.conname=c and k.contype='c'),
      format('missing check constraint %s', c);
  end loop;
end $$;

-- @check functions: invoker rights, empty search_path
do $$
declare f record;
begin
  for f in select p.proname, p.prosecdef, p.proconfig from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'tidewell'
  loop
    assert not f.prosecdef, format('%s is SECURITY DEFINER', f.proname);
    assert f.proconfig @> array['search_path=""'], format('%s search_path not empty: %s', f.proname, f.proconfig);
  end loop;
  assert (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
          where n.nspname='tidewell') = 2, 'expected exactly 2 functions';
end $$;

-- @check grants: anon/authenticated have nothing, service_role has CRUD
do $$
declare t text; r text;
begin
  foreach r in array array['anon','authenticated'] loop
    assert not has_schema_privilege(r, 'tidewell', 'usage'), format('%s has schema usage', r);
    for t in select tablename from pg_tables where schemaname='tidewell' loop
      assert not has_table_privilege(r, format('tidewell.%I', t), 'select,insert,update,delete,truncate,references,trigger'),
        format('%s has privileges on %s', r, t);
    end loop;
    assert not has_sequence_privilege(r, 'tidewell.booking_ref_seq', 'usage,select,update'),
      format('%s has sequence privileges', r);
    assert not has_function_privilege(r, 'tidewell.create_booking_atomic(uuid,text,text,text,text,text,text,text,text,text,text,date,tidewell.visit_window,text,boolean,boolean)', 'execute'),
      format('%s can execute create_booking_atomic', r);
    assert not has_function_privilege(r, 'tidewell.begin_login_attempt(text,integer)', 'execute'),
      format('%s can execute begin_login_attempt', r);
  end loop;
  assert not has_function_privilege('public', 'tidewell.begin_login_attempt(text,integer)', 'execute'),
    'PUBLIC can execute begin_login_attempt';
  assert has_schema_privilege('service_role', 'tidewell', 'usage'), 'service_role lacks schema usage';
  for t in select tablename from pg_tables where schemaname='tidewell' loop
    assert has_table_privilege('service_role', format('tidewell.%I', t), 'select,insert,update,delete'),
      format('service_role lacks privileges on %s', t);
  end loop;
  assert has_function_privilege('service_role', 'tidewell.begin_login_attempt(text,integer)', 'execute'),
    'service_role cannot execute begin_login_attempt';
end $$;

-- @check public schema grants of the shared project untouched
do $$
begin
  assert has_table_privilege('anon', 'public.other_app_table', 'select'),
    'migration changed grants in public';
end $$;

-- @check anon is refused at runtime (schema, table, function)
set role anon;
do $$ begin
  perform 1 from tidewell.orders;
  raise exception 'anon could read tidewell.orders';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform tidewell.begin_login_attempt(repeat('a',64), 900);
  raise exception 'anon could call begin_login_attempt';
exception when insufficient_privilege then null; end $$;
reset role;

-- @check authenticated is refused at runtime
set role authenticated;
do $$ begin
  perform 1 from tidewell.staff_sessions;
  raise exception 'authenticated could read staff_sessions';
exception when insufficient_privilege then null; end $$;
reset role;

-- @check orders: valid row accepted, bad rows rejected (as service_role)
set role service_role;
insert into tidewell.orders (order_id, customer_name, phone, phone_last4, address,
  appliance, issue, status, technician, scheduled_date, time_window, updated_at, raw)
values ('TW-9001','Test One','555-010-0001','0001','1 Test St','dishwasher','x',
  'scheduled','Tom Alvarez','2026-12-02','morning','2026-11-30','{}');
do $$ begin
  insert into tidewell.orders (order_id, customer_name, address, appliance, issue, status, updated_at, raw)
  values ('TW-9002','No Contact','x','oven','x','completed','2026-11-30','{}');
  raise exception 'orders_has_contact did not fire';
exception when check_violation then null; end $$;
do $$ begin
  insert into tidewell.orders (order_id, customer_name, phone, phone_last4, address, appliance, issue, status, updated_at, raw)
  values ('tw-1017','x','202-555-0100','0100','x','x','x','completed','2026-11-30','{}');
  raise exception 'order_id format check did not fire';
exception when check_violation then null; end $$;
do $$ begin
  insert into tidewell.orders (order_id, customer_name, phone, address, appliance, issue, status, updated_at, raw)
  values ('TW-9003','x','202-555-0100','x','x','x','completed','2026-11-30','{}');
  raise exception 'orders_phone_consistent did not fire';
exception when check_violation then null; end $$;
-- internal note cascades with its order
insert into tidewell.order_internal_notes values ('TW-9001', 'internal');
reset role;

-- @check booking: fits remaining capacity, then slot_full
set role service_role;
do $$ declare b tidewell.bookings; begin
  -- Tom already has TW-9001 in the 2 Dec morning window: one slot left.
  b := tidewell.create_booking_atomic(null,'A','555-010-1111','5550101111',null,
    '1 A St','Eastgate','A','dishwasher','Bosch','x','2026-12-02','morning','Tom Alvarez',false,false);
  assert b.slot = 1 and b.reference like 'BK-1%' and b.status = 'confirmed', 'first booking wrong';
  begin
    perform tidewell.create_booking_atomic(null,'B','555-010-2222','5550102222',null,
      '2 B St','Eastgate','A','dishwasher','Bosch','x','2026-12-02','morning','Tom Alvarez',false,false);
    raise exception 'third job in window was accepted';
  exception when raise_exception then
    assert sqlerrm = 'slot_full', 'expected slot_full, got ' || sqlerrm;
  end;
end $$;
reset role;

-- @check booking: same customer twice in one window is duplicate_booking
set role service_role;
do $$ begin
  perform tidewell.create_booking_atomic(null,'A','555-010-1111','5550101111',null,
    '1 A St','Eastgate','A','dishwasher','Bosch','x','2026-12-02','morning','Sam Okafor',false,false);
  raise exception 'duplicate customer booking was accepted';
exception when raise_exception then
  assert sqlerrm = 'duplicate_booking', 'expected duplicate_booking, got ' || sqlerrm;
end $$;
reset role;

-- @check booking: Sunday and Saturday evening rejected by constraints
set role service_role;
do $$ begin
  perform tidewell.create_booking_atomic(null,'C','555-010-3333','5550103333',null,
    '3 C St','Eastgate','A','dishwasher','Bosch','x','2026-12-06','morning','Sam Okafor',false,false);
  raise exception 'Sunday booking accepted';
exception when check_violation then null; end $$;
do $$ begin
  perform tidewell.create_booking_atomic(null,'C','555-010-3333','5550103333',null,
    '3 C St','Eastgate','A','dishwasher','Bosch','x','2026-12-05','evening','Grace Lin',false,false);
  raise exception 'Saturday evening booking accepted';
exception when check_violation then null; end $$;
do $$ declare b tidewell.bookings; begin
  b := tidewell.create_booking_atomic(null,'C','555-010-3333','5550103333',null,
    '3 C St','Eastgate','A','dishwasher','Bosch','x','2026-12-05','afternoon','Grace Lin',false,false);
  assert b.slot = 1, 'Saturday afternoon should be allowed';
end $$;
reset role;

-- @check booking: cancelled booking frees its slot and slot 1 is reused
set role service_role;
update tidewell.bookings set status = 'cancelled'
 where technician = 'Tom Alvarez' and visit_date = '2026-12-02' and time_window = 'morning';
do $$ declare b tidewell.bookings; begin
  b := tidewell.create_booking_atomic(null,'D','555-010-4444','5550104444',null,
    '4 D St','Eastgate','A','dishwasher','Bosch','x','2026-12-02','morning','Tom Alvarez',false,false);
  assert b.slot = 1, 'expected slot 1 to be reused, got ' || b.slot;
end $$;
reset role;

-- @check booking: two bookings on an empty slot get slots 1 and 2, third refused
set role service_role;
do $$ declare b1 tidewell.bookings; b2 tidewell.bookings; begin
  b1 := tidewell.create_booking_atomic(null,'E','555-010-5555','5550105555',null,
    '5 E St','Pinecrest','B','fridge','LG','x','2026-12-03','afternoon','Grace Lin',false,false);
  b2 := tidewell.create_booking_atomic(null,'F','555-010-6666','5550106666',null,
    '6 F St','Pinecrest','B','fridge','LG','x','2026-12-03','afternoon','Grace Lin',false,true);
  assert b1.slot = 1 and b2.slot = 2, 'slots not 1 and 2';
  assert b2.warranty, 'warranty flag lost';
  assert b1.reference <> b2.reference, 'references not unique';
  begin
    perform tidewell.create_booking_atomic(null,'G','555-010-7777','5550107777',null,
      '7 G St','Pinecrest','B','fridge','LG','x','2026-12-03','afternoon','Grace Lin',false,false);
    raise exception 'third booking accepted';
  exception when raise_exception then
    assert sqlerrm = 'slot_full', 'expected slot_full, got ' || sqlerrm;
  end;
end $$;
reset role;

-- @check booking: unique index blocks a direct duplicate slot insert
set role service_role;
do $$ begin
  insert into tidewell.bookings (customer_name, phone, phone_digits, address, neighbourhood,
    zone, appliance, brand, fault, visit_date, time_window, technician, slot)
  values ('H','555-010-8888','5550108888','8 H St','Pinecrest','B','fridge','LG','x',
    '2026-12-03','afternoon','Grace Lin',1);
  raise exception 'direct insert into a taken slot accepted';
exception when unique_violation then null; end $$;
do $$ begin
  insert into tidewell.bookings (customer_name, phone, phone_digits, address, neighbourhood,
    zone, appliance, brand, fault, visit_date, time_window, technician, slot)
  values ('H','555-010-8888','5550108888','8 H St','Pinecrest','B','fridge','LG','x',
    '2026-12-03','morning','Grace Lin',3);
  raise exception 'slot 3 accepted';
exception when check_violation then null; end $$;
reset role;

-- @check login attempts: counts prior failures, success not counted, window respected
set role service_role;
do $$ declare x record; h text := repeat('a',64); begin
  select * into x from tidewell.begin_login_attempt(h, 900);
  assert x.ip_failures = 0 and x.global_failures = 0, 'expected zero failures first';
  select * into x from tidewell.begin_login_attempt(h, 900);
  assert x.ip_failures = 1 and x.global_failures = 1, 'expected one failure recorded';
  update tidewell.staff_login_attempts set succeeded = true where id = x.attempt_id;
  select * into x from tidewell.begin_login_attempt(repeat('b',64), 900);
  assert x.ip_failures = 0 and x.global_failures = 1, 'succeeded attempt must not count';
  -- age every attempt past the window: none should count any more
  update tidewell.staff_login_attempts set created_at = now() - interval '16 minutes';
  select * into x from tidewell.begin_login_attempt(h, 900);
  assert x.ip_failures = 0 and x.global_failures = 0, 'old failures still counted';
end $$;
do $$ begin
  insert into tidewell.staff_login_attempts (ip_hash) values ('10.0.0.1');
  raise exception 'raw IP accepted as ip_hash';
exception when check_violation then null; end $$;
reset role;

-- @check staff sessions: hash format, expiry after creation, unique token
set role service_role;
do $$ begin
  insert into tidewell.staff_sessions (token_hash, expires_at) values ('not-a-hash', now() + interval '1 hour');
  raise exception 'non-hash token accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into tidewell.staff_sessions (token_hash, expires_at) values (repeat('c',64), now() - interval '1 hour');
  raise exception 'already-expired session accepted';
exception when check_violation then null; end $$;
insert into tidewell.staff_sessions (token_hash, expires_at) values (repeat('d',64), now() + interval '8 hours');
do $$ begin
  insert into tidewell.staff_sessions (token_hash, expires_at) values (repeat('d',64), now() + interval '8 hours');
  raise exception 'duplicate token hash accepted';
exception when unique_violation then null; end $$;
reset role;

-- @check handoffs and messages constraints, cascades
set role service_role;
insert into tidewell.conversations default values;
do $$ begin
  insert into tidewell.handoffs (conversation_id, reason, summary, status)
  select id, 'other', 's', 'resolved' from tidewell.conversations limit 1;
  raise exception 'resolved handoff without resolved_at accepted';
exception when check_violation then null; end $$;
do $$ begin
  insert into tidewell.messages (conversation_id, role, content, tool_calls)
  select id, 'user', 'hi', '{"a":1}' from tidewell.conversations limit 1;
  raise exception 'non-array tool_calls accepted';
exception when check_violation then null; end $$;
insert into tidewell.handoffs (conversation_id, order_id, reason, summary)
  select id, 'TW-9001', 'refund_request', 'wants refund' from tidewell.conversations limit 1;
insert into tidewell.messages (conversation_id, role, content)
  select id, 'user', 'hi' from tidewell.conversations limit 1;
delete from tidewell.conversations;
do $$ begin
  assert (select count(*) from tidewell.handoffs) = 0, 'handoffs not cascaded';
  assert (select count(*) from tidewell.messages) = 0, 'messages not cascaded';
end $$;
delete from tidewell.orders where order_id = 'TW-9001';
do $$ begin
  assert (select count(*) from tidewell.order_internal_notes) = 0, 'notes not cascaded';
end $$;
reset role;

\echo 'schema.test.sql: all assertions passed'
