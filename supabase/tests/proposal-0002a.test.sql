-- Checks for PROPOSED 0002a, applied on top of 0001 + 0002 in PGlite.

-- @check A: an unassigned order's appliance or zone change invalidates the fingerprint
set role service_role;
insert into tidewell.orders (order_id, customer_name, phone, phone_last4, address,
  neighbourhood, zone, appliance, issue, status, technician, scheduled_date,
  time_window, updated_at, raw)
values ('TW-9400','S','(202) 555-0140','0140','x, Pinecrest','Pinecrest','B','refrigerator','x',
        'scheduled',null,'2026-12-05','morning','2026-11-30','{}');
do $$ declare f1 text; f2 text; f3 text; begin
  f1 := tidewell.window_jobs_fingerprint('2026-12-05', 'morning');
  update tidewell.orders set appliance = 'dishwasher' where order_id = 'TW-9400';
  f2 := tidewell.window_jobs_fingerprint('2026-12-05', 'morning');
  assert f2 <> f1, 'appliance change did not change the fingerprint';
  update tidewell.orders set zone = 'A' where order_id = 'TW-9400';
  f3 := tidewell.window_jobs_fingerprint('2026-12-05', 'morning');
  assert f3 <> f2, 'zone change did not change the fingerprint';
  assert tidewell.window_jobs_fingerprint('2026-12-05', 'morning') = f3, 'not stable';
  assert tidewell.window_jobs_fingerprint('2026-12-09', 'morning') = md5('[]'), 'empty window';
end $$;
reset role;

-- @check B: the functions refuse an isolation level other than READ COMMITTED (tested: REPEATABLE READ)
begin isolation level repeatable read;
set local role service_role;
do $$ begin
  perform tidewell.create_booking_atomic(null,'P','202-555-0150','2025550150',null,'1 A St',
    'Eastgate','A','dishwasher','Bosch','x','2026-12-02','morning','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2026-12-02','morning'));
  raise exception 'booking ran under repeatable read';
exception when raise_exception then
  assert sqlerrm = 'unsupported_isolation', 'expected unsupported_isolation, got ' || sqlerrm;
end $$;
do $$ begin
  perform tidewell.begin_verification_attempt(repeat('a',64), repeat('c',64), null, 86400, 3600);
  raise exception 'verification ran under repeatable read';
exception when raise_exception then
  assert sqlerrm = 'unsupported_isolation', 'expected unsupported_isolation, got ' || sqlerrm;
end $$;
rollback;

-- @check C: bookings cannot be inserted, confirmed, reassigned or deleted directly
set role service_role;
do $$ declare b tidewell.bookings; begin
  b := tidewell.create_booking_atomic(null,'P1','202-555-0151','2025550151',null,'1 A St',
    'Eastgate','A','dishwasher','Bosch','x','2026-12-02','afternoon','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2026-12-02','afternoon'));
  assert b.status = 'requested', 'created as ' || b.status;

  -- The create flag must not leak into the rest of the same transaction.
  begin
    update tidewell.bookings set technician = 'Sam Okafor' where id = b.id;
    raise exception 'reassignment allowed';
  exception when raise_exception then
    assert sqlerrm = 'booking_write_not_allowed', 'reassign: ' || sqlerrm;
  end;
  begin
    update tidewell.bookings set status = 'confirmed' where id = b.id;
    raise exception 'direct confirm allowed';
  exception when raise_exception then
    assert sqlerrm = 'booking_status_change_not_allowed', 'confirm: ' || sqlerrm;
  end;
  begin
    update tidewell.bookings set visit_date = '2026-12-03' where id = b.id;
    raise exception 'date change allowed';
  exception when raise_exception then
    assert sqlerrm = 'booking_write_not_allowed', 'date: ' || sqlerrm;
  end;
  begin
    delete from tidewell.bookings where id = b.id;
    raise exception 'delete allowed';
  exception when raise_exception then
    assert sqlerrm = 'booking_write_not_allowed', 'delete: ' || sqlerrm;
  end;
  begin
    insert into tidewell.bookings (customer_name, phone, phone_digits, address, neighbourhood,
      zone, appliance, brand, fault, visit_date, time_window, technician, slot)
    values ('X','202-555-0152','2025550152','2 A St','Eastgate','A','dishwasher','Bosch','x',
      '2026-12-02','evening','Tom Alvarez',1);
    raise exception 'direct insert allowed';
  exception when raise_exception then
    assert sqlerrm = 'booking_write_not_allowed', 'insert: ' || sqlerrm;
  end;
  begin
    perform set_config('tidewell.booking_write', 'create', true);
    insert into tidewell.bookings (customer_name, phone, phone_digits, address, neighbourhood,
      zone, appliance, brand, fault, visit_date, time_window, technician, slot, status)
    values ('X','202-555-0153','2025550153','3 A St','Eastgate','A','dishwasher','Bosch','x',
      '2026-12-02','evening','Tom Alvarez',1,'confirmed');
    raise exception 'insert as confirmed allowed';
  exception when raise_exception then
    assert sqlerrm = 'booking_write_not_allowed', 'insert confirmed: ' || sqlerrm;
  end;
  perform set_config('tidewell.booking_write', '', true);

  -- Cancelling is allowed; reactivating is not.
  update tidewell.bookings set status = 'cancelled' where id = b.id;
  begin
    update tidewell.bookings set status = 'requested' where id = b.id;
    raise exception 'reactivation allowed';
  exception when raise_exception then
    assert sqlerrm = 'booking_status_change_not_allowed', 'reactivate: ' || sqlerrm;
  end;
end $$;
reset role;

-- @check C: only a live staff session can confirm a requested booking
set role service_role;
insert into tidewell.staff_sessions (token_hash, expires_at)
values (encode(sha256(convert_to('live-staff-token', 'UTF8')), 'hex'), now() + interval '8 hours');
insert into tidewell.staff_sessions (token_hash, created_at, expires_at)
values (encode(sha256(convert_to('expired-staff-token', 'UTF8')), 'hex'),
        now() - interval '9 hours', now() - interval '1 hour');
do $$ declare b tidewell.bookings; c tidewell.bookings; begin
  b := tidewell.create_booking_atomic(null,'P2','202-555-0154','2025550154',null,'4 A St',
    'Eastgate','A','dishwasher','Bosch','x','2026-12-03','morning','Tom Alvarez',false,false,
    tidewell.window_jobs_fingerprint('2026-12-03','morning'));
  begin
    perform tidewell.confirm_booking(b.id, 'guessed-token');
    raise exception 'unknown token confirmed';
  exception when raise_exception then
    assert sqlerrm = 'staff_session_invalid', 'unknown: ' || sqlerrm;
  end;
  begin
    perform tidewell.confirm_booking(b.id, 'expired-staff-token');
    raise exception 'expired token confirmed';
  exception when raise_exception then
    assert sqlerrm = 'staff_session_invalid', 'expired: ' || sqlerrm;
  end;
  begin
    -- The stored hash itself is not a token.
    perform tidewell.confirm_booking(b.id, encode(sha256(convert_to('live-staff-token', 'UTF8')), 'hex'));
    raise exception 'hash accepted as token';
  exception when raise_exception then
    assert sqlerrm = 'staff_session_invalid', 'hash: ' || sqlerrm;
  end;
  c := tidewell.confirm_booking(b.id, 'live-staff-token');
  assert c.status = 'confirmed', 'not confirmed';
  begin
    perform tidewell.confirm_booking(b.id, 'live-staff-token');
    raise exception 'confirmed twice';
  exception when raise_exception then
    assert sqlerrm = 'booking_not_requested', 'twice: ' || sqlerrm;
  end;
  -- The staff flag does not leak after confirm_booking returns.
  begin
    update tidewell.bookings set technician = 'Sam Okafor' where id = b.id;
    raise exception 'reassignment after confirm allowed';
  exception when raise_exception then
    assert sqlerrm = 'booking_write_not_allowed', 'leak: ' || sqlerrm;
  end;
end $$;
reset role;

-- @check C: the guard and confirm_booking are not callable by anon/authenticated
do $$ declare r text; begin
  foreach r in array array['anon','authenticated'] loop
    assert not has_function_privilege(r, 'tidewell.confirm_booking(uuid,text)', 'execute'), r || ' can confirm';
  end loop;
  assert not has_function_privilege('public', 'tidewell.confirm_booking(uuid,text)', 'execute'), 'PUBLIC can confirm';
  assert has_function_privilege('service_role', 'tidewell.confirm_booking(uuid,text)', 'execute'), 'service_role cannot confirm';
  assert has_function_privilege('service_role', 'tidewell.create_booking_atomic(uuid,text,text,text,text,text,text,text,text,text,text,date,tidewell.visit_window,text,boolean,boolean,text)', 'execute'), 'service_role lost create grant';
  assert exists (select 1 from pg_trigger where tgname = 'bookings_guard' and not tgisinternal), 'guard trigger missing';
end $$;
