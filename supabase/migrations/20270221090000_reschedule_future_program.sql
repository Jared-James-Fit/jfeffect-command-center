-- Atomic date changes for the unstarted remainder of an assigned program.
-- Never change history or silently override a manual workout placement.
create or replace function public.pl_reschedule_future_program(_anchor uuid, _requested date)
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
  delta integer;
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
  today := (now() at time zone coalesce(nullif(client_row.timezone,''), 'UTC'))::date;
  if _requested is null or _requested < today then raise exception 'Choose today or a later date.'; end if;

  -- Serialize changes to this assignment and use its stable program ordering.
  perform id from public.pl_blocks where prep_id = a.prep_id and client_id = a.client_id order by id for update;
  select array_agg(id order by pos) into ids from (
    select id, row_number() over (order by coalesce(sort_order,2147483647), start_date nulls last, id) as pos
      from public.pl_blocks where prep_id = a.prep_id and client_id = a.client_id
      and not coalesce(archived,false) and client_visible is true
      and status is distinct from 'Completed' and status is distinct from 'Archived'
      and completed_at is null
  ) s where pos >= (select pos from (
    select id, row_number() over (order by coalesce(sort_order,2147483647), start_date nulls last, id) as pos
      from public.pl_blocks where prep_id = a.prep_id and client_id = a.client_id
      and not coalesce(archived,false) and client_visible is true
      and status is distinct from 'Completed' and status is distinct from 'Archived'
      and completed_at is null
  ) t where id = _anchor);
  if coalesce(cardinality(ids),0)=0 then raise exception 'No upcoming blocks to move.'; end if;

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
    select min(d::date) into new_start from generate_series(cursor_date::timestamp,(cursor_date+6)::timestamp,interval '1 day') d
      where coalesce(cardinality(client_row.committed_training_days),0)=0
        or trim(to_char(d,'Day'))=any(client_row.committed_training_days);
    if new_start is null then raise exception 'Set valid committed training days before moving the program.'; end if;
    new_end := new_start + b.weeks*7-1;
    delta := new_start-b.start_date;
    if exists(select 1 from public.pl_blocks other where other.client_id=a.client_id and not(other.id=any(ids))
      and other.client_visible is true and not coalesce(other.archived,false) and other.status is distinct from 'Archived'
      and other.start_date<=new_end and coalesce(other.end_date,other.start_date)>=new_start) then
      raise exception 'The new dates overlap another block. Choose a later start.';
    end if;
    if exists(select 1 from public.pl_scheduled_workouts s join public.pl_days d on d.id=s.source_day_id join public.pl_weeks w on w.id=d.week_id
      where s.client_id=a.client_id and w.block_id=b.id and (s.scheduled_date+delta<new_start or s.scheduled_date+delta>new_end)) then
      raise exception 'A workout falls outside the new block dates. Adjust it individually first.';
    end if;
    update public.pl_blocks set start_date=new_start,end_date=new_end where id=b.id;
    update public.pl_weeks set start_date=new_start+(week_index-1)*7,end_date=new_start+(week_index-1)*7+6,date_source='auto'
      where block_id=b.id and not coalesce(archived,false) and deleted_at is null;
    update public.pl_scheduled_workouts s set scheduled_date=s.scheduled_date+delta, schedule_source='moved'
      from public.pl_days d, public.pl_weeks w
      where s.source_day_id=d.id and d.week_id=w.id and w.block_id=b.id and s.client_id=a.client_id
        and not coalesce(d.archived,false) and d.deleted_at is null and delta<>0;
    update public.pl_days d set scheduled_date=coalesce(
      (select min(s.scheduled_date) from public.pl_scheduled_workouts s where s.source_day_id=d.id and s.client_id=a.client_id),
      d.scheduled_date+delta)
      from public.pl_weeks w where d.week_id=w.id and w.block_id=b.id and not coalesce(d.archived,false) and d.deleted_at is null;
    result := result || jsonb_build_array(jsonb_build_object('blockId',b.id,'start',new_start,'end',new_end));
    changed := changed+1;
    cursor_date := new_end+1;
  end loop;
  return jsonb_build_object('blocks',result,'changed',changed,'clientId',a.client_id);
end;
$$;
revoke all on function public.pl_reschedule_future_program(uuid,date) from public, anon;
grant execute on function public.pl_reschedule_future_program(uuid,date) to authenticated;
