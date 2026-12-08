-- Emulates the role layout of a hosted Supabase project closely enough to
-- test inherited privileges (used for proposal 0003). Run as a superuser
-- or the database owner, in a DISPOSABLE database only.
--
-- Supabase (documented layout):
--   anon, authenticated, service_role   NOLOGIN API roles; service_role
--                                       has BYPASSRLS
--   authenticator                       LOGIN, NOINHERIT; PostgREST logs in
--                                       as it and SET ROLEs to one of the
--                                       API roles per request
--   postgres                            owns the schema and runs migrations;
--                                       is granted the API roles
--   default privileges on `public` give the API roles access to new objects
--
-- This file does not decide anything about `tidewell`: that is what the
-- migrations must get right on their own.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then
    create role authenticator login noinherit;
  end if;
end $$;

grant anon, authenticated, service_role to authenticator;
grant anon, authenticated, service_role to current_user;

grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

-- A pre-existing table of "another app" in public.
create table if not exists public.other_app_table (id int);
grant select on public.other_app_table to anon;
