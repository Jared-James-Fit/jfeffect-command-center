-- Atomic date changes for the unstarted remainder of an assigned program.
-- Never change history or silently override a manual workout placement.
create or replace function public.pl_reschedule_future_program(_anchor uuid, _requested date, _expected uuid[], _mode text default 'smart', _overrides jsonb default '[]'::jsonb, _scope text default 'following')
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  a public.pl_blocks%rowtype;
  b public.pl_blocks%rowtype;
  client_row public.clients%rowtype;
  today date;
  cursor_date date := _requested;
  new_start date;
  new_end date;
  minimum_end date;
  entry jsonb;
  break_from date;
  break_to date;
  schedule_meta jsonb;
  wk public.pl_weeks%rowtype;
  day_row public.pl_days%rowtype;
  week_start date;
  committed_dates date[];
  free_dates date[];
  target date;
  core_count integer;
  slot integer;
  ids uuid[];
  day_ids uuid[];
  changed integer := 0;
  result jsonb := '[]'::jsonb;
begin
  select * into a from public.pl_blocks where id = _anchor;
  if not found or a.prep_id is null or auth.uid() is null
    or not public.program_intel_can_coach(auth.uid(), a.client_id) then
    raise exception 'Program not found or access denied.';
  end if;
  select * into client_row from public.clients where id = a.client_id for update;
  today := (now() at time zone case when exists(select 1 from pg_timezone_names where name=client_row.timezone) then client_row.timezone else 'UTC' end)::date;
  if coalesce(cardinality(client_row.committed_training_days),0)=0 then raise exception 'Set committed training days before moving the program.'; end if;
  if _requested is null or _requested < today then raise exception 'Choose today or a later date.'; end if;
  if _mode not in ('smart','custom') or _mode is null or _scope not in ('single','following') or _scope is null or jsonb_typeof(_overrides) is distinct from 'array' then raise exception 'Invalid schedule options.'; end if;

  -- Serialize changes to this assignment and use its stable program ordering.
  perform id from public.pl_blocks where prep_id = a.prep_id and client_id = a.client_id order by id for update;
  select array_agg(id order by pos) into ids from (
    select id, row_number() over (order by coalesce(sort_order,2147483647), start_date nulls last, id) as pos
      from public.pl_blocks where prep_id = a.prep_id and client_id = a.client_id
      and not coalesce(archived,false) and client_visible is true
      and coalesce(source_template_block_key,'') not in ('at_home_backup_definitions_v1','at_home_backup_sessions_v1')
      and status is distinct from 'Completed' and status is distinct from 'Archived'
      and completed_at is null
  ) s where pos >= (select pos from (
    select id, row_number() over (order by coalesce(sort_order,2147483647), start_date nulls last, id) as pos
      from public.pl_blocks where prep_id = a.prep_id and client_id = a.client_id
      and not coalesce(archived,false) and client_visible is true
      and coalesce(source_template_block_key,'') not in ('at_home_backup_definitions_v1','at_home_backup_sessions_v1')
      and status is distinct from 'Completed' and status is distinct from 'Archived'
      and completed_at is null
  ) t where id = _anchor);
  if coalesce(cardinality(ids),0)=0 then raise exception 'No upcoming blocks to move.'; end if;
  if _scope='single' then ids := array[_anchor]; end if;
  if ids is distinct from _expected then raise exception 'Program dates changed. Reopen the calendar and review the updated sequence.'; end if;
  if exists (select 1 from jsonb_array_elements(_overrides) x where x->>'blockId' is null or not ((x->>'blockId')::uuid=any(ids))) then raise exception 'A custom date is outside this program.'; end if;

  perform id from public.pl_weeks where block_id = any(ids) order by id for update;
  select array_agg(d.id) into day_ids from public.pl_days d join public.pl_weeks w on w.id=d.week_id where w.block_id=any(ids);
  perform id from public.pl_days where id=any(day_ids) order by id for update;
  perform id from public.pl_scheduled_workouts where source_day_id=any(day_ids) and client_id=a.client_id order by id for update;
  perform id from public.pl_day_completions where day_id=any(day_ids) order by id for update;

  if exists(select 1 from public.pl_day_completions where day_id=any(day_ids)
      and (started_at is not null or in_progress_at is not null or completed_at is not null))
    or exists(select 1 from public.pl_days where id=any(day_ids) and scheduled_date < today)
    or exists(select 1 from public.pl_scheduled_workouts where client_id=a.client_id and source_day_id=any(day_ids) and scheduled_date < today)
    or exists(select 1 from public.pl_weeks where block_id=any(ids) and (manually_completed is true or status in ('In Progress','Completed','Manually Completed'))) then
    raise exception 'This selection contains training history. Move the next unstarted block instead.';
  end if;
  if exists(select 1 from public.pl_weeks where block_id=any(ids) and date_source='manual')
    or exists(select 1 from public.pl_days where id=any(day_ids) and (schedule_locked is true or schedule_source='manual'))
    or exists(select 1 from public.pl_scheduled_workouts where client_id=a.client_id and source_day_id=any(day_ids) and schedule_source='manual') then
    raise exception 'A workout or week has a manual date. Adjust it individually first.';
  end if;

  for b in select * from public.pl_blocks where id=any(ids) order by array_position(ids,id) loop
    if b.start_date is null or b.start_date < today or coalesce(b.weeks,0)<1 or coalesce(b.week_duration_days,7)<>7 then
      raise exception 'Only dated, unstarted seven-day-week blocks can be moved together.';
    end if;
    select x into entry from jsonb_array_elements(_overrides) x where x->>'blockId'=b.id::text limit 1;
    break_from := nullif(entry->'breakBefore'->>'start','')::date;
    break_to := nullif(entry->'breakBefore'->>'end','')::date;
    if break_from is not null or break_to is not null then
      if break_from is null or break_to is null or break_to<break_from or break_from<cursor_date then
        raise exception 'Vacation / Break must have valid dates after the preceding block.';
      end if;
      cursor_date := break_to+1;
    end if;
    new_start := coalesce(nullif(entry->>'start','')::date,
      case when _mode='smart' then cursor_date + ((8-extract(isodow from cursor_date)::integer)%7) else cursor_date end);
    if new_start<cursor_date then raise exception 'Block dates overlap or start before the break ends.'; end if;
    schedule_meta := jsonb_strip_nulls(jsonb_build_object('mode',_mode,'customStart',entry->>'start','customEnd',entry->>'end','breakBefore',case when break_from is not null then jsonb_build_object('start',break_from,'end',break_to) end));
    minimum_end := new_start + b.weeks*7-1;
    new_end := coalesce(nullif(entry->>'end','')::date,minimum_end);
    if new_end < minimum_end then raise exception 'End date must cover every programmed week.'; end if;
    if exists(select 1 from public.pl_blocks other where other.client_id=a.client_id and not(other.id=any(ids))
      and other.client_visible is true and not coalesce(other.archived,false)
      and coalesce(other.source_template_block_key,'') not in ('at_home_backup_definitions_v1','at_home_backup_sessions_v1') and other.status is distinct from 'Archived'
      and other.start_date<=new_end and coalesce(other.end_date,other.start_date)>=new_start) then
      raise exception 'The new dates overlap another block. Choose a later start.';
    end if;
    -- Use the canonical week/day order. Core sessions consume committed days
    -- before optional recovery sessions, which may use other free dates.
    update public.pl_blocks set start_date=new_start,end_date=new_end,block_meta=jsonb_set(coalesce(block_meta,'{}'::jsonb),'{training_schedule}',schedule_meta,true) where id=b.id;
    for wk in select * from public.pl_weeks where block_id=b.id and not coalesce(archived,false) and deleted_at is null order by week_index loop
      if wk.week_index is null or wk.week_index<1 or wk.week_index>b.weeks then raise exception 'Invalid program week order.'; end if;
      week_start := new_start+(wk.week_index-1)*7;
      select array_agg(d::date order by d) into committed_dates
        from generate_series(week_start::timestamp,(week_start+6)::timestamp,interval '1 day') d
        where trim(to_char(d,'Day'))=any(client_row.committed_training_days);
      select array_agg(d::date order by d) into free_dates
        from generate_series(week_start::timestamp,(week_start+6)::timestamp,interval '1 day') d
        where not(trim(to_char(d,'Day'))=any(client_row.committed_training_days));
      select count(*) filter (where not coalesce(is_optional,false)) into core_count from public.pl_days
        where week_id=wk.id and not coalesce(archived,false) and deleted_at is null;
      if core_count>coalesce(cardinality(committed_dates),0) then
        raise exception 'This block has more required workouts than committed training days.';
      end if;
      update public.pl_weeks set start_date=week_start,end_date=week_start+6,date_source='auto' where id=wk.id;
      slot := 0;
      for day_row in select * from public.pl_days where week_id=wk.id and not coalesce(archived,false) and deleted_at is null
        order by coalesce(is_optional,false),day_index,id loop
        slot := slot+1;
        target := case when slot<=coalesce(cardinality(committed_dates),0) then committed_dates[slot]
          else free_dates[slot-coalesce(cardinality(committed_dates),0)] end;
        if target is null then raise exception 'This week has more workouts than available days.'; end if;
        if (select count(*) from public.pl_scheduled_workouts where client_id=a.client_id and source_day_id=day_row.id)>1 then
          raise exception 'A workout has multiple calendar instances. Resolve it individually first.';
        end if;
        update public.pl_scheduled_workouts set scheduled_date=target,schedule_source='moved'
          where client_id=a.client_id and source_day_id=day_row.id and scheduled_date is distinct from target;
        update public.pl_days set scheduled_date=target,schedule_source='auto',schedule_locked=false where id=day_row.id;
      end loop;
    end loop;
    result := result || jsonb_build_array(jsonb_build_object('blockId',b.id,'start',new_start,'end',new_end));
    changed := changed+1;
    cursor_date := new_end+1;
  end loop;
  update public.pl_preps set start_date=(select min(start_date) from public.pl_blocks where prep_id=a.prep_id and not coalesce(archived,false) and client_visible is true), end_date=(select max(end_date) from public.pl_blocks where prep_id=a.prep_id and not coalesce(archived,false) and client_visible is true) where id=a.prep_id and client_id=a.client_id;
  return jsonb_build_object('blocks',result,'changed',changed,'clientId',a.client_id);
end;
$$;
revoke all on function public.pl_reschedule_future_program(uuid,date,uuid[],text,jsonb,text) from public, anon;
grant execute on function public.pl_reschedule_future_program(uuid,date,uuid[],text,jsonb,text) to authenticated;
