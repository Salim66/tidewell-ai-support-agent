#!/usr/bin/env bash
# Real-PostgreSQL security and concurrency tests for the PROPOSED migration
# sequence 0001 -> 0002 -> 0002a -> 0003 -> 0004.
#
# SAFETY
# - Runs only against a server you explicitly mark as disposable:
#     TIDEWELL_PG_DISPOSABLE=yes
#   plus the usual libpq variables (PGHOST, PGPORT, PGUSER, PGPASSWORD).
# - Local servers only (socket, localhost, 127.0.0.1, ::1) unless
#   TIDEWELL_PG_ALLOW_REMOTE=yes. Any host containing "supabase" or
#   "pooler" is always refused. PGSERVICE / PGDATABASE are refused/ignored.
# - Creates a NEW database with a unique name and refuses if it exists.
#   It never connects to, changes or drops any other database (it only
#   reads the catalog of the "postgres" maintenance database).
# - Creates the Supabase-like roles (anon, authenticated, service_role,
#   authenticator; 0004 adds tidewell_order_sync) and refuses if any
#   already exists, because roles are
#   server-wide. Drops exactly the roles and database it created, on
#   success, failure or Ctrl-C.
# - Refuses if the server has other user databases, unless
#   TIDEWELL_PG_ALLOW_OTHER_DATABASES=yes (they are still never touched).
#
# Example (throwaway container):
#   docker run --rm -d --name tw-pg -e POSTGRES_PASSWORD=pg -p 54329:5432 postgres:17
#   PGHOST=localhost PGPORT=54329 PGUSER=postgres PGPASSWORD=pg \
#     TIDEWELL_PG_DISPOSABLE=yes bash supabase/tests/run-real-postgres.sh
#   docker stop tw-pg
set -euo pipefail
cd "$(dirname "$0")"

die() { echo "REFUSED: $*" >&2; exit 2; }

# ------------------------------------------------------------- guards
[[ "${TIDEWELL_PG_DISPOSABLE:-}" == "yes" ]] ||
  die "set TIDEWELL_PG_DISPOSABLE=yes to confirm the server is disposable"
[[ -z "${PGSERVICE:-}" && -z "${PGSERVICEFILE:-}" ]] ||
  die "PGSERVICE/PGSERVICEFILE are not allowed; use PGHOST/PGPORT/PGUSER"
unset PGDATABASE

host="${PGHOST:-}"
shopt -s nocasematch
if [[ "$host" == *supabase* || "$host" == *pooler* ]]; then
  die "host '$host' looks like Supabase"
fi
shopt -u nocasematch
case "$host" in
  "" | localhost | 127.0.0.1 | ::1 | /*) ;;
  *) [[ "${TIDEWELL_PG_ALLOW_REMOTE:-}" == "yes" ]] ||
       die "remote host '$host'; set TIDEWELL_PG_ALLOW_REMOTE=yes if it is disposable" ;;
esac

ADMIN=(psql -X -q -t -A -v ON_ERROR_STOP=1 -d postgres)
admin() { "${ADMIN[@]}" -c "$1"; }

version=$(admin "select current_setting('server_version_num')::int")
(( version >= 150000 )) || die "PostgreSQL 15+ required, server is $version"

can=$(admin "select rolsuper or (rolcreatedb and rolcreaterole) from pg_roles where rolname = current_user")
[[ "$can" == "t" ]] || die "current user needs SUPERUSER or CREATEDB+CREATEROLE"

others=$(admin "select string_agg(datname, ',') from pg_database where not datistemplate and datname <> 'postgres'")
if [[ -n "$others" && "${TIDEWELL_PG_ALLOW_OTHER_DATABASES:-}" != "yes" ]]; then
  die "server has other databases ($others); use a fresh server or set TIDEWELL_PG_ALLOW_OTHER_DATABASES=yes"
fi

existing=$(admin "select string_agg(rolname, ',') from pg_roles where rolname in ('anon','authenticated','service_role','authenticator','tidewell_order_sync')")
[[ -z "$existing" ]] || die "roles already exist on this server ($existing); use a fresh server"

DB="tidewell_selftest_$(date +%s)_$$"
[[ "$DB" =~ ^tidewell_selftest_[0-9]+_[0-9]+$ ]] || die "unexpected database name"
[[ -z $(admin "select 1 from pg_database where datname = '$DB'") ]] || die "database $DB exists"

# ------------------------------------------------------------ cleanup
TMP=$(mktemp -d)
CREATED_DB=0
cleanup() {
  set +e
  wait 2>/dev/null
  if (( CREATED_DB )); then
    admin "select pg_terminate_backend(pid) from pg_stat_activity where datname = '$DB' and pid <> pg_backend_pid()" >/dev/null
    admin "drop database if exists \"$DB\"" && echo "cleanup: dropped database $DB"
  fi
  for r in tidewell_order_sync authenticator service_role authenticated anon; do
    # Only roles this run created (the guard above refused pre-existing ones).
    if [[ $(admin "select 1 from pg_roles where rolname = '$r'") == 1 ]]; then
      admin "drop role \"$r\"" && echo "cleanup: dropped role $r"
    fi
  done
  rm -rf "$TMP"
}
trap cleanup EXIT INT TERM

admin "create database \"$DB\"" && CREATED_DB=1
echo "Using disposable database $DB on PostgreSQL $version"

T=(psql -X -q -t -A -v ON_ERROR_STOP=1 -d "$DB")
q() { "${T[@]}" -c "$1"; }
svc() { "${T[@]}" -c "set role service_role; $1" 2>&1; }

for f in setup-roles-supabase.sql ../migrations/0001_init.sql \
         ../proposals/0002_capacity_verification_booking_status.sql \
         ../proposals/0002a_harden_booking_writes.sql \
         ../proposals/0003_privilege_based_booking_security.sql \
         ../proposals/0004_harden_staff_sessions_and_security_logs.sql; do
  "${T[@]}" -f "$f" >/dev/null
  echo "applied $f"
done

FAILURES=0
check() { # name, condition-result ("ok" or message)
  if [[ "$2" == ok ]]; then echo "PASS  $1"; else echo "FAIL  $1: $2"; FAILURES=$((FAILURES + 1)); fi
}

# ------------------------------------- sequential SQL regression suite
# proposal-0004.test.sql is written for the full sequence (0003's own suite
# inserts staff sessions directly, which 0004 forbids by design).
if "${T[@]}" -f proposal-0004.test.sql >"$TMP/suite.log" 2>&1; then
  check "proposal-0004.test.sql (all sections, sequential)" ok
else
  check "proposal-0004.test.sql (all sections, sequential)" "$(tail -3 "$TMP/suite.log")"
fi
# The suite exhausts the login limits on purpose; the owner clears them
# so the concurrency tests below start from zero (test-only).
q "delete from tidewell.staff_login_attempts; delete from tidewell.verification_attempts; delete from tidewell.cancellation_attempts"
q "select tidewell.set_staff_password_hash(extensions.crypt('real-pg office password', extensions.gen_salt('bf', 4)))"

# ------------------------------ direct writes as service_role (one conn)
for stmt in \
  "insert into tidewell.bookings (customer_name, phone, phone_digits, address, neighbourhood, zone, appliance, brand, fault, visit_date, time_window, technician, slot) values ('X','202-555-0190','2025550190','1 X St','Eastgate','A','dishwasher','Bosch','x','2027-01-12','morning','Tom Alvarez',1)" \
  "update tidewell.bookings set status = 'confirmed'" \
  "delete from tidewell.bookings" \
  "select set_config('tidewell.booking_write','staff_confirm',true); update tidewell.bookings set status = 'confirmed'" \
  "insert into tidewell.staff_sessions (token_hash, expires_at) values (repeat('a',64), now() + interval '8 hours')" \
  "update tidewell.staff_sessions set revoked_at = null" \
  "delete from tidewell.verification_attempts" \
  "update tidewell.orders set technician = 'Sam Okafor'"; do
  out=$(svc "$stmt" || true)
  if [[ "$out" == *"permission denied"* ]]; then r=ok; else r="not refused: $out"; fi
  check "direct write refused: ${stmt:0:50}…" "$r"
done

# ------------------------------------------------ concurrent: stale fingerprint
# Saturday 9 Jan 2027, zone B fridge: only Grace; an unassigned order needs her.
q "select tidewell.sync_orders('[{\"order_id\":\"TW-9600\",\"customer_name\":\"S\",\"phone\":\"(202) 555-0100\",\"phone_last4\":\"0100\",\"address\":\"1 T St, Pinecrest\",\"neighbourhood\":\"Pinecrest\",\"zone\":\"B\",\"appliance\":\"refrigerator\",\"issue\":\"x\",\"status\":\"scheduled\",\"technician\":null,\"scheduled_date\":\"2027-01-09\",\"time_window\":\"morning\",\"updated_at\":\"2026-12-01\"}]'::jsonb)"
F=$(q "select tidewell.window_jobs_fingerprint('2027-01-09','morning')")
for i in $(seq 0 9); do
  svc "select (tidewell.create_booking_atomic(null,'S$i','202-555-01$i$i','20255501$i$i',null,'$i S St','Pinecrest','B','refrigerator','LG','x','2027-01-09','morning','Grace Lin',false,false,'$F')).reference" >"$TMP/stale.$i" &
done
wait
stored=$(q "select count(*) from tidewell.bookings where visit_date='2027-01-09' and status in ('requested','confirmed')")
stale=$(cat "$TMP"/stale.* | grep -c capacity_changed || true)
[[ "$stored" == 1 && "$stale" == 9 ]] && r=ok || r="stored=$stored capacity_changed=$stale"
check "10 parallel stale requests: 1 stored, 9 capacity_changed" "$r"

# ------------------------------------------ concurrent: fresh fingerprints
# Monday 11 Jan 2027: each connection reads its own fingerprint, then books
# Tom Alvarez. Never more than 2 may be stored.
for i in $(seq 0 9); do
  svc "select (tidewell.create_booking_atomic(null,'R$i','202-555-02$i$i','20255502$i$i',null,'$i R St','Eastgate','A','dishwasher','Bosch','x','2027-01-11','morning','Tom Alvarez',false,false, tidewell.window_jobs_fingerprint('2027-01-11','morning'))).reference" >"$TMP/fresh.$i" &
done
wait
stored=$(q "select count(*) from tidewell.bookings where visit_date='2027-01-11' and technician='Tom Alvarez' and status in ('requested','confirmed')")
unexpected=$(cat "$TMP"/fresh.* | grep -i error | grep -v -e capacity_changed -e slot_full | head -1 || true)
(( stored >= 1 && stored <= 2 )) && [[ -z "$unexpected" ]] && r=ok || r="stored=$stored unexpected='$unexpected'"
check "10 parallel fresh requests for one technician: 1-2 stored, rest refused" "$r"

# ------------------------------------------- concurrent: verification limits
# 30 simultaneous wrong guesses on one order from 30 different clients:
# exactly 5 may be evaluated ("not_verified"), the rest are refused.
q "select tidewell.sync_orders('[{\"order_id\":\"TW-9601\",\"customer_name\":\"S\",\"phone\":\"(202) 555-0101\",\"phone_last4\":\"0101\",\"address\":\"1 V St, Eastgate\",\"neighbourhood\":\"Eastgate\",\"zone\":\"A\",\"appliance\":\"dishwasher\",\"issue\":\"x\",\"status\":\"completed\",\"technician\":\"Tom Alvarez\",\"scheduled_date\":\"2026-11-18\",\"time_window\":\"morning\",\"updated_at\":\"2026-11-18\"}]'::jsonb)" >/dev/null
for i in $(seq 1 30); do
  CKEY=$(printf '%064x' "$i")
  svc "select status from tidewell.verify_order_access('TW-9601','9999',null,'$CKEY',null)" >"$TMP/ver.$i" &
done
wait
nv=$(cat "$TMP"/ver.* | grep -c '^not_verified$' || true)
tm=$(cat "$TMP"/ver.* | grep -c '^too_many_attempts$' || true)
[[ "$nv" == 5 && "$tm" == 25 ]] && r=ok || r="not_verified=$nv too_many=$tm"
check "30 parallel wrong verifications: exactly 5 evaluated, 25 refused" "$r"

# ---------------------------------------------- concurrent: staff logins
# 20 simultaneous wrong passwords from one client: at most 5 evaluated.
for i in $(seq 1 20); do
  svc "select status from tidewell.staff_login('wrong','$(printf 'c%.0s' {1..64})')" >"$TMP/login.$i" &
done
wait
inv=$(cat "$TMP"/login.* | grep -c '^invalid$' || true)
thr=$(cat "$TMP"/login.* | grep -c '^throttled$' || true)
[[ "$inv" == 5 && "$thr" == 15 ]] && r=ok || r="invalid=$inv throttled=$thr"
check "20 parallel wrong logins from one client: exactly 5 evaluated" "$r"

# ------------------------------------ confirmation and cancellation races
TOKEN=$(svc "select token from tidewell.staff_login('real-pg office password','$(printf 'd%.0s' {1..64})')" | tail -1)
[[ "$TOKEN" =~ ^[A-Za-z0-9_-]{43}$ ]] && r=ok || r="no token from staff_login"
check "staff_login with the right password returns a session token" "$r"

BREF=$(svc "select (tidewell.create_booking_atomic(null,'K1','202-555-0301','2025550301',null,'1 K St','Eastgate','A','dishwasher','Bosch','x','2027-01-12','afternoon','Tom Alvarez',false,false, tidewell.window_jobs_fingerprint('2027-01-12','afternoon'))).id" | tail -1)

out=$(svc "select tidewell.confirm_booking('$BREF','$(printf 'Z%.0s' {1..43})')" || true)
[[ "$out" == *staff_session_invalid* ]] && r=ok || r="$out"
check "confirmation with a fabricated token refused" "$r"

for i in $(seq 1 8); do svc "select (tidewell.confirm_booking('$BREF','$TOKEN')).status" >"$TMP/conf.$i" & done
wait
ok_n=$(cat "$TMP"/conf.* | grep -c '^confirmed$' || true)
dup_n=$(cat "$TMP"/conf.* | grep -c booking_not_requested || true)
[[ "$ok_n" == 1 && "$dup_n" == 7 ]] && r=ok || r="confirmed=$ok_n not_requested=$dup_n"
check "8 parallel confirmations: exactly 1 succeeds" "$r"

REF=$(q "select reference from tidewell.bookings where id = '$BREF'")
for i in $(seq 1 8); do
  svc "select status from tidewell.cancel_booking_customer('$REF','0301','$(printf '%064x' $((100 + i)))',null,'race')" >"$TMP/canc.$i" &
done
wait
ok_n=$(cat "$TMP"/canc.* | grep -c '^cancelled$' || true)
dup_n=$(cat "$TMP"/canc.* | grep -c '^not_active$' || true)
[[ "$ok_n" == 1 && "$dup_n" == 7 ]] && r=ok || r="cancelled=$ok_n not_active=$dup_n"
check "8 parallel customer cancellations: exactly 1 succeeds" "$r"

# Revoked token: logout, then try to confirm another booking.
B2=$(svc "select (tidewell.create_booking_atomic(null,'K2','202-555-0302','2025550302',null,'2 K St','Eastgate','A','dishwasher','Bosch','x','2027-01-12','evening','Tom Alvarez',false,false, tidewell.window_jobs_fingerprint('2027-01-12','evening'))).id" | tail -1)
svc "select tidewell.staff_logout('$TOKEN')" >/dev/null
out=$(svc "select tidewell.confirm_booking('$B2','$TOKEN')" || true)
[[ "$out" == *staff_session_invalid* ]] && r=ok || r="$out"
check "a revoked session cannot confirm" "$r"

echo
if (( FAILURES )); then
  echo "$FAILURES check(s) FAILED"
  exit 1
fi
echo "All real-PostgreSQL checks passed."
