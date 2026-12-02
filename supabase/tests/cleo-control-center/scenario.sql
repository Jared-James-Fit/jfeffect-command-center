\set ON_ERROR_STOP 1
-- Saves bump the version together; a stale save is refused; versions are kept.
set role service_role;
select cleo_config_save('{"style":{"length":"brief"}}', array['first'], 'hello', 'admin', '00000000-0000-0000-0000-0000000000ad', null, null, 0) = 1 as v1 \gset
do $$ begin assert (select version from cleo_config) = 1; end $$;
select cleo_config_save('{"style":{"length":"detailed"}}', array['Answer length: Brief → Detailed'], null, 'admin', '00000000-0000-0000-0000-0000000000ad', null, null, 1) as v2 \gset
do $$ begin
  assert (select version from cleo_config) = 2;
  assert (select config->'style'->>'length' from cleo_config) = 'detailed';
  assert (select count(*) from cleo_config_versions) = 2;
end $$;
do $$ begin
  perform cleo_config_save('{}', '{}', null, 'admin', '00000000-0000-0000-0000-0000000000ad', null, null, 1);
  raise exception 'stale save went through';
exception when serialization_failure then null;
end $$;
select 'ok: stale save refused' as ok;
-- a version can't be rewritten or deleted
do $$ begin
  update cleo_config_versions set note = 'changed' where version = 1;
  raise exception 'version rewritten';
exception when check_violation then null;
end $$;
do $$ begin
  delete from cleo_config_versions where version = 1;
  raise exception 'version deleted';
exception when check_violation then null;
end $$;
select 'ok: versions are kept' as ok;
-- Cleo's own card: restored_from and a card link
insert into cleo_actions (id, requested_by, kind, summary, permission) values ('00000000-0000-0000-0000-00000000a001', '00000000-0000-0000-0000-0000000000ad', 'update_cleo_settings', 's', 'owner');
select cleo_config_save('{"style":{"length":"brief"}}', array['x'], null, 'restore', '00000000-0000-0000-0000-0000000000ad', '00000000-0000-0000-0000-00000000a001', 1, null) as v3 \gset
-- the card going clears the link, the record stays
delete from cleo_actions where id = '00000000-0000-0000-0000-00000000a001';
do $$ begin assert (select cleo_action_id from cleo_config_versions where version = 3) is null; assert (select restored_from from cleo_config_versions where version = 3) = 1; end $$;
select 'ok: links clear, records stay' as ok;
-- memories: archived needs a time
insert into cleo_memories (body, kind, created_by) values ('Deloads every 4th week for intermediates.', 'rule', '00000000-0000-0000-0000-0000000000ad');
do $$ begin
  update cleo_memories set status = 'archived';
  raise exception 'archived without a time';
exception when check_violation then null;
end $$;
update cleo_memories set status = 'archived', archived_at = now();
select 'ok: memories' as ok;
-- new action columns exist with defaults
do $$ begin assert (select count(*) from information_schema.columns where table_name = 'cleo_actions' and column_name in ('started_at','verified','verification','changes','ref','undone_at','undone_by','undo_result','auto_run','workflow_id')) = 10; end $$;
select 'ok: action columns' as ok;
reset role;

-- Who reads: the admin yes, a coach no; nobody writes from the browser.
select t_as('00000000-0000-0000-0000-0000000000ad');
set role authenticated;
do $$ begin
  assert (select count(*) from cleo_config) = 1, 'admin reads config';
  assert (select count(*) from cleo_config_versions) = 3, 'admin reads versions';
  assert (select count(*) from cleo_memories) = 1, 'admin reads memories';
end $$;
do $$ begin
  insert into cleo_memories (body) values ('I can write');
  raise exception 'admin wrote from the browser';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform cleo_config_save('{}', '{}', null, 'admin', auth.uid(), null, null, null);
  raise exception 'browser called the save';
exception when insufficient_privilege then null;
end $$;
reset role;
select t_as('00000000-0000-0000-0000-00000000c0c1');
set role authenticated;
do $$ begin
  assert (select count(*) from cleo_config) = 0, 'coach reads no config';
  assert (select count(*) from cleo_config_versions) = 0, 'coach reads no versions';
  assert (select count(*) from cleo_memories) = 0, 'coach reads no memories';
end $$;
reset role;
select 'ok: only admins read, only the server writes' as ok;
