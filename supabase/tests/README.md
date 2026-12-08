# Migration tests (disposable database only)

**Never run these against the real Supabase project.** They create stub
roles and write test rows.

## Quick path: PGlite (no install, no Docker)

```bash
npm run test:migration
```

This applies the migration to an in-memory PGlite database (Postgres compiled to WebAssembly) and runs every `-- @check` section of `schema.test.sql`. It then runs a deliberately insecure and broken variant of the migration, which must fail, to prove the checks are not vacuous. It loads no env file and removes `SUPABASE_*` variables before it starts.

PGlite cannot test two things:

- **Real concurrency.** PGlite has a single connection, so the parallel booking and login tests below need a real server.
- **Supabase itself.** The roles and default grants are emulated by `setup-roles.sql`. The Data API (PostgREST) and the exposed-schema setting are not tested.

## Full path: real PostgreSQL (adds the concurrency tests)

This needs a throwaway PostgreSQL 15+ server and `psql`. See `run-real-postgres.sh` below.

## Proposed migrations (0002, 0002a, 0003, 0004)

- **PGlite (`npm run test:migration`).**
  - Applies the proposals on top of 0001 in memory.
  - 0003 and 0004 are tested with `setup-roles-supabase.sql` (`authenticator` → `service_role` memberships), using `proposal-0003.test.sql` and `proposal-0004.test.sql`. pgcrypto is loaded as in Supabase.
  - Negative controls prove the key checks fail without 0003 or without 0004.
  - Transactions run one after another, so PGlite proves the rules, the privileges and the error codes, **not** parallel safety.
- **Real PostgreSQL (`run-real-postgres.sh`).** It refuses to run unless `TIDEWELL_PG_DISPOSABLE=yes`, the host is local, and the server has no other databases and none of the Supabase role names already. It then:
  - creates its own database `tidewell_selftest_<time>_<pid>` and the Supabase-like roles;
  - applies 0001 → 0002 → 0002a → 0003 → 0004 (it needs the server's pgcrypto contrib, which the `postgres` Docker image includes);
  - runs the 0004 suite plus parallel tests: stale and fresh fingerprints, 30 wrong verifications (exactly 5 evaluated), 20 wrong logins (exactly 5 evaluated), direct-write refusals including session minting, 8 confirmations, 8 customer cancellations, and a revoked token;
  - drops exactly what it created, even on failure or Ctrl-C.

  **It has not been executed yet**: no PostgreSQL server is available here. Only its refusal guards were exercised, and none of those connected to anything.
- `run.sh` and `run-proposal.sh` are superseded stubs that exit with an error.

```bash
docker run --rm -d --name tw-pg -e POSTGRES_PASSWORD=pg -p 54329:5432 postgres:17
PGHOST=localhost PGPORT=54329 PGUSER=postgres PGPASSWORD=pg TIDEWELL_PG_DISPOSABLE=yes bash supabase/tests/run-real-postgres.sh
docker stop tw-pg
```
