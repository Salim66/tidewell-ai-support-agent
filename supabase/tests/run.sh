#!/usr/bin/env bash
# Runs the migration tests against a DISPOSABLE database (see README.md).
set -euo pipefail
cd "$(dirname "$0")"

if [[ "${PGHOST:-}" == *supabase* ]]; then
  echo "Refusing to run against a Supabase host." >&2
  exit 1
fi

psql -v ON_ERROR_STOP=1 -q -f setup-roles.sql
psql -v ON_ERROR_STOP=1 -q -f ../migrations/0001_init.sql
psql -v ON_ERROR_STOP=1 -q -f schema.test.sql

echo "--- concurrency: 10 parallel bookings into one empty slot (capacity 2)"
psql -q -c "truncate tidewell.bookings"
for i in $(seq 0 9); do
  psql -q -t -c "set role service_role; select (tidewell.create_booking_atomic(null,'P$i','555-010-90$i$i','55501090$i$i',null,'$i P St','Eastgate','A','dryer','Bosch','x','2026-12-03','afternoon','Grace Lin',false,false)).reference" >/dev/null 2>&1 &
done
wait
n=$(psql -t -A -c "select count(*) from tidewell.bookings where technician='Grace Lin' and visit_date='2026-12-03' and time_window='afternoon' and status='confirmed'")
echo "confirmed bookings: $n (expected 2)"
[[ "$n" == "2" ]]

echo "--- concurrency: 30 parallel login attempts from one IP"
psql -q -c "truncate tidewell.staff_login_attempts"
for i in $(seq 1 30); do
  psql -q -t -A -c "set role service_role; select ip_failures from tidewell.begin_login_attempt('$(printf 'd%.0s' {1..64})', 900)" &
done > /tmp/tw-attempts.txt
wait
# Each call must see a distinct prior-failure count 0..29: no two parallel
# calls read the same count, so throttling cannot be raced past.
distinct=$(sort -n /tmp/tw-attempts.txt | uniq | wc -l | tr -d ' ')
echo "distinct counts seen: $distinct (expected 30)"
[[ "$distinct" == "30" ]]

echo "All migration tests passed."
