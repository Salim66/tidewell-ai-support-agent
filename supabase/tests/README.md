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

This needs a throwaway PostgreSQL 15+ with `psql`, for example:

```bash
docker run --rm -d --name tw-pg -e POSTGRES_PASSWORD=pg -p 54329:5432 postgres:17
export PGHOST=localhost PGPORT=54329 PGUSER=postgres PGPASSWORD=pg PGDATABASE=postgres
bash supabase/tests/run.sh
docker stop tw-pg
```

`run.sh` does the following:

1. Creates the Supabase roles (`anon`, `authenticated`, `service_role` with BYPASSRLS) and gives `public` the same default grants Supabase does.
2. Applies `../migrations/0001_init.sql`.
3. Runs `schema.test.sql`, which checks tables, foreign keys, constraints, indexes, RLS, grants and function behaviour.
4. Fires 10 parallel bookings at one slot and 30 parallel login attempts. It checks that only 2 bookings succeed and that the failure counter never under-counts.
