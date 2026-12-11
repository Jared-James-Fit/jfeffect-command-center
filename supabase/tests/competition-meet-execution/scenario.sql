-- Run against the disposable production-schema fixture with the migration installed.
begin;
do $$
declare
  athlete uuid := '3541272c-d032-4921-a478-f1c10ceffa3e';
  competition uuid := 'b727db20-384b-4801-a5d3-c61268a303eb';
  coach uuid := '8589f115-7d33-412f-bb10-70f4420c6f26';
  started bigint;
  edit_event bigint;
  cleared bigint;
  reset_event bigint;
  last_event bigint;
  manual_log jsonb := '{"entrant":"us","lift":"squat","attempt":1,"kg":140,"result":"no_lift","clientKey":"opener","expectedKey":null}';
begin
  insert into clients (id) values (athlete);
  insert into competitions (id, client_id, schedule, checklist) values
    (competition, athlete, '{"verified":{"lifting_start":true}}', '{"registered":{"state":"done"}}');

  begin
    perform competition_meet_execution(competition, coach, 'attempt', manual_log);
    raise exception 'Expected preview-only rejection' using errcode = 'XX000';
  exception when raise_exception then
    if sqlerrm <> 'Start live Meet Day before recording execution' then raise; end if;
  end;
  assert not has_function_privilege('anon', 'competition_meet_execution(uuid,uuid,text,jsonb)', 'execute');
  assert not has_function_privilege('authenticated', 'competition_meet_execution(uuid,uuid,text,jsonb)', 'execute');
  assert has_function_privilege('service_role', 'competition_meet_execution(uuid,uuid,text,jsonb)', 'execute');

  started := competition_meet_execution(competition, coach, 'start', '{}');
  assert competition_meet_execution(competition, coach, 'start', '{}') = started;
  edit_event := competition_meet_execution(competition, coach, 'attempt', manual_log);
  assert competition_meet_execution(competition, coach, 'attempt', manual_log) = edit_event;
  perform competition_meet_execution(competition, coach, 'attempt', manual_log || '{"attempt":2,"kg":140,"result":"good","clientKey":"second"}');
  begin
    perform competition_meet_execution(competition, coach, 'undo', jsonb_build_object('stateId', edit_event, 'expectedEvent', edit_event));
    raise exception 'Expected stale undo rejection' using errcode = 'XX000';
  exception when serialization_failure then null;
  end;
  cleared := competition_meet_execution(competition, coach, 'clear', manual_log || '{"expectedKey":"opener"}');
  assert (select count(*) = 1 and min(attempt) = 2 from competition_meet_log where competition_id = competition);
  perform competition_meet_execution(competition, coach, 'undo', jsonb_build_object('stateId', cleared, 'expectedEvent', cleared));
  assert (select count(*) = 2 from competition_meet_log where competition_id = competition);

  perform competition_meet_execution(competition, coach, 'progress', '{"anchor":"weigh_in","at":"08:10"}');
  last_event := competition_meet_execution(competition, coach, 'task', '{"key":"md_weighed_in","done":true}');
  insert into competition_meet_log (competition_id, client_id, entrant, lift, attempt, kg, result, source)
  values (competition, athlete, 'us', 'bench', 1, 85, 'good', 'official');
  reset_event := competition_meet_execution(competition, coach, 'reset', jsonb_build_object('expectedEvent', last_event));
  assert (select count(*) = 1 and min(source) = 'official' from competition_meet_log where competition_id = competition);
  assert (select not (schedule ? 'liveStartedAt') and schedule->'progress' = '[]' and schedule->'verified'->>'lifting_start' = 'true'
    and not (checklist ? 'md_weighed_in') and checklist->'registered'->>'state' = 'done' from competitions where id = competition);
  perform competition_meet_execution(competition, coach, 'restore', jsonb_build_object('stateId', reset_event, 'expectedEvent', reset_event));
  assert (select count(*) = 3 from competition_meet_log where competition_id = competition);
  assert (select schedule ? 'liveStartedAt' and schedule->'progress'->0->>'at' = '08:10'
    and checklist->'md_weighed_in'->>'state' = 'done' from competitions where id = competition);
  assert (select count(*) = 9 from competition_events where competition_id = competition and action = 'meet_execution');
end $$;
rollback;
