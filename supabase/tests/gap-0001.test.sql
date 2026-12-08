-- Demonstrates the capacity gap in 0001 (deterministic, single connection).
-- Two booking requests both computed availability BEFORE either was
-- stored ("stale read", what two simultaneous requests see). Saturday,
-- zone B, refrigerator: only Grace Lin can do it (Sam works Mon to Thu).
-- One unassigned order already needs Grace in that window, so the domain
-- layer sees exactly 1 free slot. Under 0001 both inserts succeed.

-- @check 0001 accepts both stale requests (GAP: 3 jobs for a capacity of 2)
set role service_role;
insert into tidewell.orders (order_id, customer_name, phone, phone_last4, address,
  neighbourhood, zone, appliance, issue, status, technician, scheduled_date,
  time_window, updated_at, raw)
values ('TW-9100', 'Synthetic', '(202) 555-0100', '0100', '1 Test St, Pinecrest',
  'Pinecrest', 'B', 'refrigerator', 'x', 'scheduled', null, '2026-12-05',
  'morning', '2026-11-30', '{}');
do $$ declare n int; begin
  perform tidewell.create_booking_atomic(null,'P1','202-555-0111','2025550111',null,
    '1 A St','Pinecrest','B','refrigerator','LG','x','2026-12-05','morning','Grace Lin',false,false);
  perform tidewell.create_booking_atomic(null,'P2','202-555-0112','2025550112',null,
    '2 A St','Pinecrest','B','refrigerator','LG','x','2026-12-05','morning','Grace Lin',false,false);
  select count(*) into n from tidewell.bookings where technician='Grace Lin'
    and visit_date='2026-12-05' and time_window='morning';
  assert n = 2, 'expected both stale requests to be accepted under 0001';
end $$;
reset role;
