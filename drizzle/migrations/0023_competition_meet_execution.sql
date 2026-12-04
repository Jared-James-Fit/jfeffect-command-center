-- Meet Day writes and their recoverable snapshots use the existing meet log and event history.
create or replace function public.competition_meet_execution(
  _competition uuid, _actor uuid, _action text, _payload jsonb
) returns bigint
language plpgsql
set search_path = public
as $$
declare
  meet public.competitions%rowtype;
  current_attempt public.competition_meet_log%rowtype;
  previous jsonb;
  target jsonb;
  schedule_now jsonb;
  checklist_now jsonb;
  last_event bigint;
  event_id bigint;
  anchor_key text;
  entrant_key text := _payload->>'entrant';
  lift_key text := _payload->>'lift';
  attempt_no integer := (_payload->>'attempt')::integer;
  execution_keys constant text[] := array['md_weighed_in','md_handed_in','md_ate','md_warmup_room'];
begin
  select * into strict meet from public.competitions where id = _competition for update;
  select max(id) into last_event from public.competition_events
    where competition_id = _competition and action = 'meet_execution';
  schedule_now := coalesce(meet.schedule, '{}'::jsonb);
  checklist_now := coalesce(meet.checklist, '{}'::jsonb);

  if _action in ('attempt', 'clear') then
    if entrant_key <> 'us' and not exists (
      select 1 from public.competition_competitors where competition_id = _competition and id::text = entrant_key and not archived
    ) then
      raise exception 'Unknown competitor for this meet';
    end if;
    select * into current_attempt from public.competition_meet_log
      where competition_id = _competition and entrant = entrant_key and lift = lift_key and attempt = attempt_no;
    if _action = 'attempt' and current_attempt.id is not null and current_attempt.client_key = _payload->>'clientKey' then
      return last_event;
    end if;
    if current_attempt.source = 'official' then
      raise exception 'This result came from the official record';
    end if;
    if _payload ? 'expectedKey' and coalesce(current_attempt.client_key, current_attempt.id::text) is distinct from _payload->>'expectedKey' then
      raise exception 'This attempt changed. Refresh Meet Day before editing it again' using errcode = '40001';
    end if;
  end if;
  if _action in ('reset', 'restore', 'undo') and last_event is distinct from (_payload->>'expectedEvent')::bigint then
    raise exception 'Meet Day changed. Refresh and review the latest execution before continuing' using errcode = '40001';
  end if;
  if _action = 'start' and schedule_now ? 'liveStartedAt' then
    return last_event;
  end if;
  if _action in ('attempt', 'progress', 'task') and not (schedule_now ? 'liveStartedAt')
    and not exists (select 1 from public.competition_meet_log where competition_id = _competition)
    and jsonb_array_length(coalesce(schedule_now->'progress', '[]'::jsonb)) = 0 then
    raise exception 'Start live Meet Day before recording execution';
  end if;

  previous := jsonb_build_object(
    'startedAt', schedule_now->'liveStartedAt',
    'progress', coalesce(schedule_now->'progress', '[]'::jsonb),
    'tasks', coalesce((select jsonb_object_agg(key, value) from jsonb_each(checklist_now) where key = any(execution_keys)), '{}'::jsonb),
    'attempts', coalesce((select jsonb_agg(to_jsonb(a) order by a.logged_at, a.id)
      from public.competition_meet_log a where a.competition_id = _competition and a.source = 'manual'), '[]'::jsonb)
  );

  case _action
    when 'start' then
      schedule_now := jsonb_set(schedule_now, '{liveStartedAt}', to_jsonb(clock_timestamp()));
    when 'progress' then
      anchor_key := _payload->>'anchor';
      schedule_now := jsonb_set(schedule_now, '{progress}',
        coalesce((select jsonb_agg(value order by ordinality) from jsonb_array_elements(previous->'progress') with ordinality
          where value->>'anchor' <> anchor_key), '[]'::jsonb) ||
        case when _payload->>'at' is null then '[]'::jsonb else
          jsonb_build_array(jsonb_build_object('anchor', anchor_key, 'at', _payload->>'at', 'by', _actor, 'ts', clock_timestamp())) end);
    when 'task' then
      anchor_key := _payload->>'key';
      if not (anchor_key = any(execution_keys)) then raise exception 'Unknown execution task'; end if;
      checklist_now := case when (_payload->>'done')::boolean then jsonb_set(checklist_now, array[anchor_key],
        jsonb_build_object('state', 'done', 'by', 'coach', 'at', clock_timestamp())) else checklist_now - anchor_key end;
    when 'attempt' then
      insert into public.competition_meet_log (competition_id, client_id, entrant, lift, attempt, kg, result, rpe, velocity, note, client_key, logged_by)
      values (_competition, meet.client_id, entrant_key, lift_key, attempt_no, (_payload->>'kg')::numeric,
        _payload->>'result', (_payload->>'rpe')::numeric, (_payload->>'velocity')::numeric, _payload->>'note', _payload->>'clientKey', _actor)
      on conflict (competition_id, entrant, lift, attempt) do update set
        kg = excluded.kg, result = excluded.result, rpe = excluded.rpe, velocity = excluded.velocity,
        note = excluded.note, client_key = excluded.client_key, logged_by = excluded.logged_by;
    when 'clear' then
      delete from public.competition_meet_log where id = current_attempt.id;
    when 'reset', 'restore', 'undo' then
      if _action = 'reset' then
        target := '{"startedAt":null,"progress":[],"tasks":{},"attempts":[]}'::jsonb;
      else
        select detail->'before' into strict target from public.competition_events
          where id = (_payload->>'stateId')::bigint and competition_id = _competition and action = 'meet_execution';
        if _action = 'undo' and last_event <> (_payload->>'stateId')::bigint then
          raise exception 'More entries have been saved since this action';
        end if;
      end if;
      schedule_now := jsonb_set(schedule_now - 'liveStartedAt', '{progress}', target->'progress');
      if target->>'startedAt' is not null then
        schedule_now := jsonb_set(schedule_now, '{liveStartedAt}', target->'startedAt');
      end if;
      -- Undo restores execution only. Eligibility, schedule confirmation and planned strategy stay on their own records.
      checklist_now := (checklist_now - execution_keys) || (target->'tasks');
      delete from public.competition_meet_log where competition_id = _competition and source = 'manual';
      insert into public.competition_meet_log
        select a.* from jsonb_populate_recordset(null::public.competition_meet_log, target->'attempts') a
          where a.competition_id = _competition and a.client_id = meet.client_id and a.source = 'manual'
        on conflict (competition_id, entrant, lift, attempt) do nothing;
    else
      raise exception 'Unknown Meet Day action';
  end case;

  if schedule_now is distinct from meet.schedule or checklist_now is distinct from meet.checklist then
    update public.competitions set schedule = schedule_now, checklist = checklist_now where id = _competition;
  end if;
  insert into public.competition_events (competition_id,client_id,actor_id,actor,action,detail)
  values (_competition,meet.client_id,_actor,'coach','meet_execution',jsonb_build_object(
    'operation', _action, 'before', previous, 'lift', lift_key, 'attempt', attempt_no,
    'anchor', _payload->>'anchor', 'task', _payload->>'key'
  )) returning id into event_id;
  return event_id;
end;
$$;
revoke all on function public.competition_meet_execution(uuid,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.competition_meet_execution(uuid,uuid,text,jsonb) to service_role;

-- Confirmed eligibility follows the athlete's existing certificate file across meets.
alter table public.documents add column if not exists clean_sport jsonb;
create or replace function public.guard_clean_sport_certificate()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('anon', 'authenticated')
    and (case when tg_op = 'INSERT' then new.clean_sport is not null else new.clean_sport is distinct from old.clean_sport end) then
    raise exception 'Clean Sport confirmation is written by the competition workspace';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_clean_sport_certificate() from public, anon, authenticated;
drop trigger if exists documents_clean_sport_guard on public.documents;
create trigger documents_clean_sport_guard before insert or update on public.documents
for each row execute function public.guard_clean_sport_certificate();
