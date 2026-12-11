\set ON_ERROR_STOP 1
-- ids
\set sam '''00000000-0000-0000-0000-0000000000c1'''
\set lee '''00000000-0000-0000-0000-0000000000c2'''
\set ana '''00000000-0000-0000-0000-00000000a0a1'''
\set ben '''00000000-0000-0000-0000-00000000b0b1'''
\set adm '''00000000-0000-0000-0000-0000000000ad'''

-- 1. the columns and checks
do $$ begin
  assert (select client_id from cleo_actions where id = '00000000-0000-0000-0000-0000000000e0') = '00000000-0000-0000-0000-0000000000c1', 'backfill: client from params';
  raise notice 'ok: an older card gets its client from its params';
end $$;
do $$ begin
  begin
    insert into cleo_actions (requested_by, kind, summary, permission, status) values ('00000000-0000-0000-0000-0000000000ad', 'create_task', 'x', 'tasks', 'bogus');
    raise exception 'ASSERT: a made-up status was accepted';
  exception when check_violation then null; end;
  begin
    insert into cleo_actions (requested_by, kind, summary, permission, risk) values ('00000000-0000-0000-0000-0000000000ad', 'create_task', 'x', 'tasks', 'risky');
    raise exception 'ASSERT: a made-up risk was accepted';
  exception when check_violation then null; end;
  insert into cleo_actions (requested_by, kind, summary, permission, status, risk, auto_run) values ('00000000-0000-0000-0000-0000000000ad', 'create_task', 'x', 'tasks', 'partial', 'routine', true);
  raise notice 'ok: partial and the three risks are the only new values';
end $$;
delete from cleo_actions where summary = 'x';

-- 2. a history across every source (Sam), and one event for Lee
insert into cleo_actions (id, requested_by, kind, params, summary, permission, status, done_at, client_id, verification, changes, undo)
values
  ('00000000-0000-0000-0000-0000000000e1', :adm, 'edit_program_day', '{"_link": {"href": "/admin/blocks/b1", "label": "Open"}}', 'Bench 4 x 6 on Monday', 'client', 'done', now() - interval '1 hour', :sam,
   '{"status": "verified", "checks": []}', '[{"label": "Bench Press", "before": "3 x 8", "after": "4 x 6"}]', null),
  ('00000000-0000-0000-0000-0000000000e2', :adm, 'add_client_note', '{}', 'Add a note: knee', 'client', 'done', now() - interval '2 hours', :sam,
   '{"status": "verified"}', null, '{"type": "archive_note", "id": "00000000-0000-0000-0000-00000000f001"}'),
  ('00000000-0000-0000-0000-0000000000e3', :adm, 'send_message', '{}', 'Message to Lee', 'client', 'done', now() - interval '30 minutes', :lee, null, null, null),
  ('00000000-0000-0000-0000-0000000000e4', :adm, 'set_nutrition_targets', '{}', 'Proposed only', 'client', 'proposed', null, :sam, null, null, null);
insert into client_file_notes (id, client_id, author_id, title, body, created_at) values
  ('00000000-0000-0000-0000-00000000f001', :sam, :adm, 'Knee', 'via cleo', now() - interval '2 hours'),
  ('00000000-0000-0000-0000-00000000f002', :sam, :ana, 'Travel next week', 'by hand', now() - interval '5 hours');
insert into pl_program_versions (client_id, block_id, kind, summary, source, created_by, created_at, restored_at, restored_by, restore_note) values
  (:sam, '00000000-0000-0000-0000-0000000000b9', 'ai_edit', 'Swap squats for pause squats', 'ai_editor', :ana, now() - interval '3 hours', now() - interval '150 minutes', :ana, 'Put back'),
  (:sam, null, 'edit_program_day', 'Cleo''s own (an action already)', 'cleo', :adm, now() - interval '1 hour', null, null, null),
  (:sam, null, 'ai_edit', 'Before undoing', 'restore', :ana, now() - interval '150 minutes', null, null, null);
insert into cardio_plan_versions (client_id, version_no, change_lines, source, published_by, published_at) values (:sam, 2, '{"Treadmill 20 → 25 min"}', 'coach', :ana, now() - interval '4 hours');
insert into nutrition_plan_revisions (client_id, plan_id, actor_id, source, captured_at) values
  (:sam, gen_random_uuid(), :ana, 'coach', now() - interval '6 hours'),
  (:sam, gen_random_uuid(), :ana, 'cleo', now() - interval '6 hours');
insert into nutrition_plan_edits (client_id, target_id, instructions, applied_at, applied_by) values (:sam, gen_random_uuid(), 'More carbs on training days', now() - interval '7 hours', :ana);
insert into client_context_history (client_id, field, old_value, new_value, source, changed_at) values (:sam, 'job_title', 'Nurse', 'Paramedic', 'client_reported', now() - interval '8 hours');
insert into client_goal_events (client_id, actor, actor_id, action, detail, at) values (:sam, 'coach', :ana, 'approved', '{"title": "Total 500 kg"}', now() - interval '9 hours');
insert into account_lifecycle_events (client_id, event, actor_user_id, actor_role, created_at) values (:sam, 'account_deactivated', :adm, 'admin', now() - interval '10 hours');
insert into pl_schedule_audit (batch_id, day_id, client_id, previous_date, new_date, scope, changed_by, changed_by_role, created_at) values
  ('00000000-0000-0000-0000-00000000aa01', gen_random_uuid(), :sam, '2026-12-01', '2026-12-02', 'week', :sam, 'client', now() - interval '11 hours'),
  ('00000000-0000-0000-0000-00000000aa01', gen_random_uuid(), :sam, '2026-12-03', '2026-12-04', 'week', :sam, 'client', now() - interval '11 hours');
insert into autopilot_decisions (client_id, headline, published_at) values (:sam, 'Calories up 100 on training days', now() - interval '12 hours');

-- 3. who reads what
select t_as(:adm);
do $$
declare n int; kinds text[]; first_id text;
begin
  select count(*), array_agg(kind order by at desc), (array_agg(id order by at desc))[1]
    into n, kinds, first_id
    from activity_feed('00000000-0000-0000-0000-0000000000c1');
  -- 3 cleo (incl. the older note) + adjust program + its undo + cardio + 1 nutrition revision + adjust plan + context + goal + lifecycle + schedule (one line) + 1 hand note + autopilot
  assert n = 14, format('the admin sees Sam''s 14 events, got %s: %s', n, kinds);
  assert first_id = 'cleo:00000000-0000-0000-0000-0000000000e1', 'newest first';
  assert not ('cleo:send_message' = any(kinds)), 'nothing of Lee''s';
  assert not ('cleo:set_nutrition_targets' = any(kinds)), 'a card that never ran is not history';
  assert (select count(*) from activity_feed('00000000-0000-0000-0000-0000000000c1') where source = 'client_file_notes') = 1, 'a note Cleo added is said once (as its action)';
  assert (select count(*) from activity_feed('00000000-0000-0000-0000-0000000000c1') where source = 'nutrition_plan_revisions') = 1, 'an Adjust plan revision is said once (as its edit)';
  assert (select count(*) from activity_feed('00000000-0000-0000-0000-0000000000c1') where source = 'pl_program_versions') = 2, 'Cleo''s own versions and restore points are not repeated';
  assert (select count(*) from activity_feed('00000000-0000-0000-0000-0000000000c1') where source = 'pl_schedule_audit') = 1, 'one schedule move is one line';
  assert (select jsonb_array_length(changes) from activity_feed('00000000-0000-0000-0000-0000000000c1') where source = 'pl_schedule_audit') = 2, 'with each workout it moved';
  assert (select via from activity_feed('00000000-0000-0000-0000-0000000000c1') where source = 'pl_schedule_audit') = 'client', 'the client moved them';
  assert (select via from activity_feed('00000000-0000-0000-0000-0000000000c1') where kind = 'program_version:ai_edit') = 'cleo', 'Adjust program reads as Cleo';
  assert (select actor_name from activity_feed('00000000-0000-0000-0000-0000000000c1') where kind = 'program_version:ai_edit') = 'Ana Coach', 'with who applied it';
  assert (select link from activity_feed('00000000-0000-0000-0000-0000000000c1') where id = 'cleo:00000000-0000-0000-0000-0000000000e1') = '/admin/blocks/b1', 'a card keeps its link';
  assert (select verification from activity_feed('00000000-0000-0000-0000-0000000000c1') where id = 'cleo:00000000-0000-0000-0000-0000000000e1') = 'verified', 'and its verification';
  assert (select client_name from activity_feed('00000000-0000-0000-0000-0000000000c1') limit 1) = 'Sam Lifter', 'the client by name';
  raise notice 'ok: one account''s history from every source, each said once';
end $$;

do $$ begin
  assert (select count(*) from activity_feed(null)) = 15, 'the admin sees every account';
  assert (select count(*) from activity_feed(null, 'bench')) = 1, 'search finds the bench change';
  assert (select count(*) from activity_feed(null, 'PARAMEDIC')) = 1, 'search reads the changes too, any case';
  assert (select count(*) from activity_feed(null, '%')) = 0, 'a wildcard is just a character';
  assert (select count(*) from activity_feed('00000000-0000-0000-0000-0000000000c1', null, array['nutrition'])) = 2, 'an area';
  assert (select count(*) from activity_feed('00000000-0000-0000-0000-0000000000c1', null, null, 'cleo')) = 5, 'Cleo: its 3 actions, Adjust program and Adjust plan';
  assert (select count(*) from activity_feed('00000000-0000-0000-0000-0000000000c1', null, null, null, null, 3)) = 3, 'a page';
  assert (select count(*) from activity_feed('00000000-0000-0000-0000-0000000000c1', null, null, null, now() - interval '6 hours')) = 8, 'the page before a moment';
  raise notice 'ok: search, filters and paging';
end $$;

select t_as(:ana);
do $$ begin
  assert (select count(*) from activity_feed('00000000-0000-0000-0000-0000000000c1')) = 14, 'Sam''s coach reads Sam''s';
  begin
    perform * from activity_feed('00000000-0000-0000-0000-0000000000c2');
    raise exception 'ASSERT: a coach read another coach''s client';
  exception when insufficient_privilege then null; end;
  begin
    perform * from activity_feed(null);
    raise exception 'ASSERT: a coach read every account';
  exception when insufficient_privilege then null; end;
  raise notice 'ok: a coach reads only their own clients';
end $$;

select t_as(:ben);
do $$ begin
  begin
    perform * from activity_feed('00000000-0000-0000-0000-0000000000c1');
    raise exception 'ASSERT: another coach read Sam''s';
  exception when insufficient_privilege then null; end;
  raise notice 'ok: another coach reads nothing of Sam''s';
end $$;

select t_as(null);
do $$ begin
  begin
    perform * from activity_feed('00000000-0000-0000-0000-0000000000c1');
    raise exception 'ASSERT: nobody signed in read something';
  exception when insufficient_privilege then null; end;
  assert not has_function_privilege('anon', 'public.activity_feed(uuid, text, text[], text, timestamptz, integer)', 'execute'), 'anon can''t call it';
  assert has_function_privilege('authenticated', 'public.activity_feed(uuid, text, text[], text, timestamptz, integer)', 'execute'), 'signed-in can call it';
  raise notice 'ok: signed out reads nothing';
end $$;
