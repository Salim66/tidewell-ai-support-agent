-- Security regression tests for PROPOSED 0005 (on 0001, 0002, 0002a, 0003,
-- 0004) with the Supabase-like roles. Plain SQL: runs in PGlite (section by
-- section) and under psql (run-real-postgres.sh). Synthetic data only.
--
-- @check setup: the owner sets the office password (bcrypt cost 4 for speed)
select tidewell.set_staff_password_hash(
  extensions.crypt('correct horse battery staple', extensions.gen_salt('bf', 4)));
insert into tidewell.conversations (id) values
  ('00000000-0000-0000-0000-0000000000b1'),
  ('00000000-0000-0000-0000-0000000000b2');

-- @check message_role: 'staff' added, existing user/assistant rows preserved
do $$
begin
  assert (select enum_range(null::tidewell.message_role)::text) = '{user,assistant,staff}',
    'enum range: ' || (select enum_range(null::tidewell.message_role)::text);
end $$;
set role service_role;
insert into tidewell.messages (conversation_id, role, content) values
  ('00000000-0000-0000-0000-0000000000b1', 'user', 'existing user row'),
  ('00000000-0000-0000-0000-0000000000b1', 'assistant', 'existing assistant row');
do $$ begin
  assert (select count(*) from tidewell.messages
           where conversation_id = '00000000-0000-0000-0000-0000000000b1'
             and role in ('user', 'assistant')) = 2,
    'pre-existing roles did not survive the enum swap';
end $$;
reset role;

-- @check functions: definer, fixed search_path, no PUBLIC/anon/authenticated EXECUTE, service_role only
do $$
declare f record; n int := 0;
begin
  for f in select p.oid, p.proname, p.prosecdef, p.proconfig, p.proacl
             from pg_proc p where p.pronamespace = 'tidewell'::regnamespace
              and p.proname in ('send_staff_reply', 'resolve_handoff') loop
    n := n + 1;
    assert f.prosecdef, f.proname || ': not SECURITY DEFINER';
    assert f.proconfig @> array['search_path=""'], f.proname || ': search_path not fixed';
    assert not exists (select 1 from aclexplode(coalesce(f.proacl, acldefault('f', 0))) a
                        where a.grantee = 0), f.proname || ': PUBLIC can execute';
    assert has_function_privilege('service_role', f.oid, 'EXECUTE'), f.proname || ': service_role cannot execute';
    assert not has_function_privilege('anon', f.oid, 'EXECUTE'), f.proname || ': anon can execute';
    assert not has_function_privilege('authenticated', f.oid, 'EXECUTE'), f.proname || ': authenticated can execute';
  end loop;
  assert n = 2, format('expected 2 functions (send_staff_reply, resolve_handoff), found %s', n);
end $$;

-- @check send_staff_reply: rejects a missing, fabricated, revoked or expired session
set role service_role;
do $$
declare t text;
begin
  begin
    perform tidewell.send_staff_reply('00000000-0000-0000-0000-0000000000b1', 'hello', repeat('Z', 43));
    raise exception 'fabricated token accepted';
  exception when raise_exception then assert sqlerrm = 'staff_session_invalid', sqlerrm; end;

  t := (select token from tidewell.staff_login('correct horse battery staple', repeat('1',64)));
  assert t is not null, 'setup login failed unexpectedly';
  perform tidewell.staff_logout(t);
  begin
    perform tidewell.send_staff_reply('00000000-0000-0000-0000-0000000000b1', 'hello', t);
    raise exception 'revoked token accepted';
  exception when raise_exception then assert sqlerrm = 'staff_session_invalid', sqlerrm; end;
end $$;
reset role;
insert into tidewell.staff_sessions (token_hash, created_at, expires_at)
values (tidewell.token_hash(repeat('X', 43)), now() - interval '9 hours', now() - interval '1 hour');
set role service_role;
do $$ begin
  begin
    perform tidewell.send_staff_reply('00000000-0000-0000-0000-0000000000b1', 'hello', repeat('X', 43));
    raise exception 'expired token accepted';
  exception when raise_exception then assert sqlerrm = 'staff_session_invalid', sqlerrm; end;
end $$;
reset role;

-- @check send_staff_reply: validates content, inserts atomically, bumps conversation counters
set role service_role;
do $$
declare
  t text;
  m tidewell.messages;
  before_count int;
begin
  t := (select token from tidewell.staff_login('correct horse battery staple', repeat('2',64)));
  assert t is not null, 'setup login failed unexpectedly';
  begin
    perform tidewell.send_staff_reply('00000000-0000-0000-0000-0000000000b1', '   ', t);
    raise exception 'empty content accepted';
  exception when raise_exception then assert sqlerrm = 'empty_content', sqlerrm; end;
  begin
    perform tidewell.send_staff_reply('00000000-0000-0000-0000-0000000000b1', repeat('x', 4001), t);
    raise exception 'oversized content accepted';
  exception when raise_exception then assert sqlerrm = 'content_too_long', sqlerrm; end;
  begin
    perform tidewell.send_staff_reply('00000000-0000-0000-0000-00000000dead', 'hello', t);
    raise exception 'unknown conversation accepted';
  exception when raise_exception then assert sqlerrm = 'conversation_not_found', sqlerrm; end;

  before_count := (select message_count from tidewell.conversations where id = '00000000-0000-0000-0000-0000000000b1');
  m := tidewell.send_staff_reply('00000000-0000-0000-0000-0000000000b1', 'We will call you back shortly.', t);
  assert m.role = 'staff', 'role: ' || m.role;
  assert m.content = 'We will call you back shortly.', 'content mismatch';
  assert (select message_count from tidewell.conversations where id = '00000000-0000-0000-0000-0000000000b1') = before_count + 1,
    'message_count not bumped';
  -- NOT a security boundary this migration adds: service_role keeps the
  -- same direct write access to messages/conversations that 0001 already
  -- granted (used by the customer chat route for user/assistant turns).
  -- The new boundary is narrower: only send_staff_reply can produce a
  -- role='staff' row under a live session; see 0005's header comment.
end $$;
reset role;

-- @check resolve_handoff: requires a live session, only resolves an open handoff, keeps statuses consistent
set role service_role;
do $$
declare
  t text;
  h1 uuid;
  h2 uuid;
  r tidewell.handoffs;
begin
  t := (select token from tidewell.staff_login('correct horse battery staple', repeat('3',64)));
  assert t is not null, 'setup login failed unexpectedly';

  update tidewell.conversations set status = 'handed_off' where id = '00000000-0000-0000-0000-0000000000b2';
  insert into tidewell.handoffs (conversation_id, reason, summary)
  values ('00000000-0000-0000-0000-0000000000b2', 'other', 'first handoff')
  returning id into h1;
  insert into tidewell.handoffs (conversation_id, reason, summary)
  values ('00000000-0000-0000-0000-0000000000b2', 'other', 'second handoff')
  returning id into h2;

  begin
    perform tidewell.resolve_handoff(h1, repeat('Z', 43));
    raise exception 'fabricated token resolved a handoff';
  exception when raise_exception then assert sqlerrm = 'staff_session_invalid', sqlerrm; end;

  r := tidewell.resolve_handoff(h1, t);
  assert r.status = 'resolved' and r.resolved_at is not null, 'first resolve: ' || r.status;
  assert (select status from tidewell.conversations where id = '00000000-0000-0000-0000-0000000000b2') = 'handed_off',
    'conversation reopened while another handoff is still open';

  begin
    perform tidewell.resolve_handoff(h1, t);
    raise exception 'duplicate resolution succeeded';
  exception when raise_exception then assert sqlerrm = 'handoff_not_open', sqlerrm; end;

  r := tidewell.resolve_handoff(h2, t);
  assert r.status = 'resolved', 'second resolve: ' || r.status;
  assert (select status from tidewell.conversations where id = '00000000-0000-0000-0000-0000000000b2') = 'open',
    'conversation not reopened after the last open handoff was resolved';
  -- NOT a security boundary this migration adds: service_role keeps its
  -- existing 0001 write access to handoffs. resolve_handoff's own boundary
  -- is requiring a live staff session, checked above.
end $$;
reset role;

-- @check anon and authenticated cannot call either new function
set role anon;
do $$ begin
  perform tidewell.send_staff_reply('00000000-0000-0000-0000-0000000000b1', 'x', 'y');
  raise exception 'anon reached send_staff_reply';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform tidewell.resolve_handoff('00000000-0000-0000-0000-0000000000b1', 'y');
  raise exception 'anon reached resolve_handoff';
exception when insufficient_privilege then null; end $$;
reset role;
