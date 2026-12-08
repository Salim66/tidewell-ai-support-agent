-- PROPOSED migration 0005. NOT applied. Applies after 0001, 0002, 0002a,
-- 0003, 0004. Tested only in local PGlite (`npm run test:migration`) until
-- supabase/tests/run-real-postgres.sh has been run on a real server.
--
-- Adds the two missing Milestone 6 staff capabilities: replying to a
-- customer, and resolving a handoff. Review notes (per the pre-migration
-- checklist requested before writing this file):
--
--   * message_role is referenced in exactly one place in the whole schema:
--     the messages.role column (grep-verified against all 5 prior SQL
--     files — no function, view or index names the type itself). role has
--     no default and is `not null`, so every existing row already has an
--     explicit 'user' or 'assistant' value; the enum-swap below (the same
--     technique 0002 already used for booking_status) changes the type
--     without touching any row's data.
--   * Nothing here revokes or grants anything on `messages` or
--     `conversations` beyond what 0001 already set. service_role keeps the
--     same direct INSERT/UPDATE it has always had on those two tables (used
--     by the customer chat route for user/assistant turns) — unchanged.
--     The new security boundary is narrower and additive: a *staff-role*
--     message can only be produced by send_staff_reply(), which demands a
--     live staff session token itself (independent of the app layer), the
--     same pattern confirm_booking/cancel_booking_staff already use. A
--     holder of the service-role key with a raw connection could still
--     insert a role='staff' row directly — exactly the same residual trust
--     boundary 0001 already documents for user/assistant rows (service_role
--     is the trusted application backend, not the untrusted customer or
--     the AI agent; neither of those ever holds a staff token).
--   * RLS: no new tables, so nothing to enable here. messages, conversations
--     and handoffs already have RLS on (from 0001) with no policies, as
--     before.
--   * Rollback: this is forward-only, like any additive enum value. The
--     enum-swap can only be reversed cleanly if no row has role='staff' yet
--     (reversing it after a staff reply exists requires first deciding what
--     to do with those rows — delete them, or re-cast them to another
--     value — since a cast back to a 2-value enum would fail on 'staff').
--     To roll back before any staff reply has ever been sent:
--       create type tidewell.message_role_v1 as enum ('user', 'assistant');
--       alter table tidewell.messages alter column role type tidewell.message_role_v1
--         using role::text::tidewell.message_role_v1;
--       drop type tidewell.message_role;
--       alter type tidewell.message_role_v1 rename to message_role;
--       drop function tidewell.send_staff_reply(uuid, text, text);
--       drop function tidewell.resolve_handoff(uuid, text);

begin;

-- ------------------------------------------------------- message_role
create type tidewell.message_role_v2 as enum ('user', 'assistant', 'staff');
alter table tidewell.messages
  alter column role type tidewell.message_role_v2
  using role::text::tidewell.message_role_v2;
drop type tidewell.message_role;
alter type tidewell.message_role_v2 rename to message_role;

-- ------------------------------------------------------- staff reply
-- Re-checks the staff session itself (live_staff_session, from 0004:
-- exists, not revoked, not expired) rather than trusting the caller, the
-- same defence-in-depth pattern confirm_booking/cancel_booking_staff use.
-- Validates and inserts the reply, then bumps the conversation's counters,
-- all inside this one function call (atomic: a PL/pgSQL function body is
-- one statement as far as the caller's transaction is concerned).
create function tidewell.send_staff_reply(
  p_conversation_id uuid,
  p_content         text,
  p_staff_token     text
) returns tidewell.messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row tidewell.messages;
begin
  if tidewell.live_staff_session(p_staff_token) is null then
    raise exception 'staff_session_invalid' using errcode = 'P0001';
  end if;

  if p_content is null or pg_catalog.length(pg_catalog.btrim(p_content)) = 0 then
    raise exception 'empty_content' using errcode = 'P0001';
  end if;
  if pg_catalog.length(p_content) > 4000 then
    raise exception 'content_too_long' using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from tidewell.conversations c where c.id = p_conversation_id
  ) then
    raise exception 'conversation_not_found' using errcode = 'P0001';
  end if;

  insert into tidewell.messages (conversation_id, role, content)
  values (p_conversation_id, 'staff', p_content)
  returning * into v_row;

  update tidewell.conversations
     set message_count = message_count + 1,
         updated_at = pg_catalog.now()
   where id = p_conversation_id;

  return v_row;
end;
$$;

-- ------------------------------------------------------- handoff resolution
-- Only a live staff session may resolve a handoff, and only a currently
-- 'open' one (the where-clause on the update makes a duplicate or
-- already-resolved call a no-op that raises, rather than silently
-- succeeding twice or resetting resolved_at). If this was the last open
-- handoff for the conversation, the conversation goes back to 'open' so
-- the assistant resumes; otherwise it stays handed_off.
create function tidewell.resolve_handoff(
  p_handoff_id  uuid,
  p_staff_token text
) returns tidewell.handoffs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row tidewell.handoffs;
begin
  if tidewell.live_staff_session(p_staff_token) is null then
    raise exception 'staff_session_invalid' using errcode = 'P0001';
  end if;

  update tidewell.handoffs
     set status = 'resolved', resolved_at = pg_catalog.now()
   where id = p_handoff_id and status = 'open'
  returning * into v_row;

  if v_row.id is null then
    raise exception 'handoff_not_open' using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from tidewell.handoffs h
     where h.conversation_id = v_row.conversation_id and h.status = 'open'
  ) then
    update tidewell.conversations
       set status = 'open', updated_at = pg_catalog.now()
     where id = v_row.conversation_id and status = 'handed_off';
  end if;

  return v_row;
end;
$$;

-- ------------------------------------------------------------ EXECUTE
revoke all on function tidewell.send_staff_reply(uuid, text, text)
  from public, anon, authenticated;
revoke all on function tidewell.resolve_handoff(uuid, text)
  from public, anon, authenticated;
grant execute on function tidewell.send_staff_reply(uuid, text, text) to service_role;
grant execute on function tidewell.resolve_handoff(uuid, text) to service_role;

commit;
