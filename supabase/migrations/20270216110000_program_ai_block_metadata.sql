-- Extend the existing transactional program edit/restore RPCs with approved block metadata changes.
-- Existing workout operations, access checks and restore points are preserved.

create or replace function public.program_ai_apply(p_edit_id uuid, p_change_ids text[], p_plan jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_edit public.program_ai_edits%rowtype;
  v_client uuid;
  v_row_cols text[] := array['exercise_id', 'exercise_name_override', 'sets', 'reps_text', 'rpe', 'rir', 'percentage', 'percentage_basis', 'load_kg', 'load_lb', 'load_unit', 'manual_override', 'rest_seconds', 'rest_seconds_override', 'tempo', 'notes', 'sort_order', 'time_profile', 'purpose_label', 'measurement_type', 'tracking_type', 'duration_seconds'];
  v_touched uuid[];
  v_new_days uuid[];
  v_snapshot jsonb;
  v_version uuid;
  v_bad integer;
  r jsonb;
  v_patch jsonb;
  v_cols text;
  v_rec public.pl_exercise_rows%rowtype;
  v_new public.pl_exercise_rows%rowtype;
  v_counts jsonb;
  v_expected jsonb := '{}'::jsonb;
  v_block_updates jsonb := '[]'::jsonb;
  v_change jsonb;
  v_op jsonb;
  v_ref text;
  v_block_id uuid;
  v_base jsonb;
  v_after jsonb;
  v_block public.pl_blocks%rowtype;
begin
  if v_uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_plan is null or jsonb_typeof(p_plan) <> 'object' then raise exception 'Nothing to apply'; end if;
  select * into v_edit from public.program_ai_edits where id = p_edit_id for update;
  if not found then raise exception 'That proposal was not found'; end if;
  if v_edit.target_kind <> 'client' then raise exception 'That proposal is for a template'; end if;
  v_client := v_edit.client_id;
  if not public.program_intel_can_coach(v_uid, v_client) then
    raise exception 'Only this client''s coach or an admin can change their program' using errcode = '42501';
  end if;
  if v_edit.status = 'applied' then raise exception 'This proposal was already applied' using hint = 'program_ai_applied'; end if;
  if v_edit.status <> 'ready' then raise exception 'This proposal can''t be applied (it''s %)', v_edit.status; end if;
  if exists (select 1 from public.program_ai_edits e where e.thread_id = v_edit.thread_id and e.created_at > v_edit.created_at and e.status in ('pending', 'running', 'ready', 'applied')) then
    raise exception 'There''s a newer version of this proposal' using hint = 'program_ai_stale';
  end if;
  if coalesce(array_length(p_change_ids, 1), 0) = 0 then raise exception 'Pick at least one change'; end if;
  if exists (
    select 1 from unnest(p_change_ids) c
    where not exists (select 1 from jsonb_array_elements(coalesce(v_edit.result -> 'changes', '[]'::jsonb)) ch where ch ->> 'id' = c)
  ) then raise exception 'A picked change isn''t in this proposal'; end if;

  -- Every existing day the plan touches, and the days it makes.
  select coalesce(array_agg(distinct d), '{}') into v_touched from (
    select r2.day_id as d from public.pl_exercise_rows r2
     where r2.id in (select (x ->> 'id')::uuid from jsonb_array_elements(coalesce(p_plan -> 'row_updates', '[]'::jsonb) || coalesce(p_plan -> 'row_deletes', '[]'::jsonb)) x)
    union select (x ->> 'day_id')::uuid from jsonb_array_elements(coalesce(p_plan -> 'row_inserts', '[]'::jsonb)) x
    union select (x ->> 'id')::uuid from jsonb_array_elements(coalesce(p_plan -> 'day_updates', '[]'::jsonb) || coalesce(p_plan -> 'day_deletes', '[]'::jsonb)) x
  ) s where d is not null;
  select coalesce(array_agg((x ->> 'id')::uuid), '{}') into v_new_days from jsonb_array_elements(coalesce(p_plan -> 'day_inserts', '[]'::jsonb)) x;
  v_touched := array(select unnest(v_touched) except select unnest(v_new_days));
  -- one apply at a time on these workouts (a second one waits, then sees this one's changes)
  perform 1 from public.pl_days where id = any(v_touched) order by id for update;

  -- Rows to change must exist (a removed row is gone: ask again).
  select count(*) into v_bad
    from jsonb_array_elements(coalesce(p_plan -> 'row_updates', '[]'::jsonb) || coalesce(p_plan -> 'row_deletes', '[]'::jsonb)) x
    left join public.pl_exercise_rows r2 on r2.id = (x ->> 'id')::uuid
   where r2.id is null;
  if v_bad > 0 then raise exception 'This program changed since the proposal was made. Ask again so it starts from the latest version.' using hint = 'program_ai_stale'; end if;

  -- Everything it touches is this client's live program.
  select count(*) into v_bad from (
    select d.id, w.id as week_id from public.pl_days d join public.pl_weeks w on w.id = d.week_id where d.id = any(v_touched)
    union all
    select null, (x ->> 'week_id')::uuid from jsonb_array_elements(coalesce(p_plan -> 'day_inserts', '[]'::jsonb)) x
  ) t
  left join public.pl_weeks w2 on w2.id = t.week_id
  left join public.pl_blocks b on b.id = w2.block_id
  where b.id is null or b.client_id is distinct from v_client or b.archived;
  if v_bad > 0 or cardinality(v_touched) <> (select count(*) from public.pl_days where id = any(v_touched)) then
    raise exception 'Part of this proposal isn''t on this client''s current program' using errcode = '42501';
  end if;
  -- Rows can only be added to an existing touched day or a day this plan makes.
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_plan -> 'row_inserts', '[]'::jsonb)) x
     where not ((x ->> 'day_id')::uuid = any(v_touched) or (x ->> 'day_id')::uuid = any(v_new_days))
  ) then raise exception 'A new exercise points at a workout outside this proposal'; end if;

  -- Nothing started or logged (a trained workout stays as trained).
  if exists (select 1 from public.pl_day_completions c where c.day_id = any(v_touched) and (c.completed_at is not null or c.started_at is not null or c.in_progress_at is not null or c.training_started_at is not null))
     or exists (select 1 from public.pl_row_results rr join public.pl_exercise_rows r2 on r2.id = rr.row_id where r2.day_id = any(v_touched))
     or exists (select 1 from public.pl_warmup_sets ws join public.pl_exercise_rows r2 on r2.id = ws.row_id where r2.day_id = any(v_touched)) then
    raise exception 'A workout in this proposal has been started or logged since it was made, so it stays as trained. Ask again.' using hint = 'program_ai_locked';
  end if;

  -- Unchanged since the proposal: each touched day, its row count and its latest row edit.
  if exists (
    select 1 from unnest(v_touched) t(id)
     where not exists (select 1 from jsonb_array_elements(coalesce(p_plan -> 'day_bases', '[]'::jsonb)) b where (b ->> 'id')::uuid = t.id)
  ) then raise exception 'The proposal is missing a check for one of its workouts'; end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_plan -> 'day_bases', '[]'::jsonb)) b
      join public.pl_days d on d.id = (b ->> 'id')::uuid
     where d.updated_at is distinct from (b ->> 'day')::timestamptz
        or (select count(*) from public.pl_exercise_rows r2 where r2.day_id = d.id) <> (b ->> 'rows')::int
        or (select max(r2.updated_at) from public.pl_exercise_rows r2 where r2.day_id = d.id) is distinct from (b ->> 'rows_max')::timestamptz
  ) then raise exception 'This program changed since the proposal was made. Ask again so it starts from the latest version.' using hint = 'program_ai_stale'; end if;

  -- Exercises: from the library only, never an archived one.
  if exists (
    select 1 from (
      select x ->> 'exercise_id' as id from jsonb_array_elements(coalesce(p_plan -> 'row_inserts', '[]'::jsonb)) x
      union all select x -> 'patch' ->> 'exercise_id' from jsonb_array_elements(coalesce(p_plan -> 'row_updates', '[]'::jsonb)) x where x -> 'patch' ? 'exercise_id'
    ) e
    where e.id is null or not exists (select 1 from public.exercises ex where ex.id = e.id::uuid and not ex.archived)
  ) then raise exception 'An exercise in this proposal isn''t in the exercise library'; end if;

  -- Compile the approved metadata operations again inside the transaction.
  -- The caller cannot smuggle a different block or different field values into the plan.
  if jsonb_typeof(coalesce(p_plan -> 'block_updates', '[]'::jsonb)) <> 'array' then
    raise exception 'Invalid block changes';
  end if;
  for v_change in select value from jsonb_array_elements(coalesce(v_edit.result -> 'proposal', '[]'::jsonb)) where value ->> 'id' = any(p_change_ids) loop
    for v_op in select value from jsonb_array_elements(coalesce(v_change -> 'ops', '[]'::jsonb)) where value ->> 'op' = 'update_block' loop
      if jsonb_typeof(v_op -> 'blocks') is distinct from 'array' then raise exception 'Invalid block references'; end if;
      for v_ref in select value from jsonb_array_elements_text(v_op -> 'blocks') loop
        v_block_id := (v_edit.result -> 'refs' ->> v_ref)::uuid;
        v_base := v_edit.result -> 'blockBases' -> v_block_id::text;
        if v_block_id is null or v_base is null then raise exception 'The block proposal is missing its preview. Ask again.' using hint = 'program_ai_stale'; end if;
        v_patch := '{}'::jsonb;
        if v_op ? 'name' then
          if jsonb_typeof(v_op -> 'name') <> 'string' or length(btrim(v_op ->> 'name')) not between 1 and 100 then raise exception 'Invalid block name'; end if;
          v_patch := v_patch || jsonb_build_object('name', v_op ->> 'name');
        end if;
        if v_op ? 'focus' then
          if jsonb_typeof(v_op -> 'focus') <> 'string' or length(btrim(v_op ->> 'focus')) not between 1 and 500 then raise exception 'Invalid block objective'; end if;
          v_patch := v_patch || jsonb_build_object('focus', v_op ->> 'focus');
        end if;
        if v_op ? 'block_type' then
          if (v_op ->> 'block_type') is null or (v_op ->> 'block_type') not in ('general_prep','hypertrophy','accumulation','strength','intensification','peaking','taper','deload','rehab','custom') then raise exception 'Invalid block type'; end if;
          v_patch := v_patch || jsonb_build_object('type', v_op ->> 'block_type');
        end if;
        if v_patch = '{}'::jsonb then raise exception 'Nothing to change on the block'; end if;
        v_after := coalesce(v_expected -> v_block_id::text, v_base) || v_patch;
        v_expected := jsonb_set(v_expected, array[v_block_id::text], v_after, true);
      end loop;
    end loop;
  end loop;
  -- Lock in stable order, validate ownership, visibility, editable dates and the exact preview.
  for r in select jsonb_build_object('id',key,'after',value) from jsonb_each(v_expected) order by key loop
    v_block_id := (r ->> 'id')::uuid;
    v_base := v_edit.result -> 'blockBases' -> v_block_id::text;
    v_after := r -> 'after';
    if v_base = v_after then continue; end if;
    select * into v_block from public.pl_blocks where id = v_block_id for update;
    if not found or v_block.client_id is distinct from v_client or v_block.archived
       or lower(v_block.status) in ('completed','archived')
       or (v_block.end_date is not null and v_block.end_date < current_date)
       or position('|' || v_block_id::text || ':' || case when v_block.client_visible is not false then 'assigned' else 'draft' end || '|' in '|' || coalesce(v_edit.result ->> 'scopeSignature','') || '|') = 0 then
      raise exception 'That block is no longer in the editable program' using hint = 'program_ai_stale';
    end if;
    if jsonb_build_object('name',v_block.name,'focus',v_block.training_focus,'type',v_block.block_type) is distinct from v_base then
      raise exception 'The block changed since the proposal was made' using hint = 'program_ai_stale';
    end if;
    if not exists (
      select 1 from jsonb_array_elements(coalesce(p_plan -> 'block_updates','[]'::jsonb)) b
      where b ->> 'id' = v_block_id::text and b -> 'before' = v_base and b -> 'after' = v_after
    ) then raise exception 'Block changes do not match the approved preview' using hint = 'program_ai_stale'; end if;
    v_block_updates := v_block_updates || jsonb_build_array(jsonb_build_object('id',v_block_id,'before',v_base,'after',v_after));
  end loop;
  if jsonb_array_length(v_block_updates) <> jsonb_array_length(coalesce(p_plan -> 'block_updates','[]'::jsonb)) then
    raise exception 'Unexpected block changes in the plan';
  end if;

  -- The restore point: every touched day as it is now (its rows, warm-ups, calendar entries), and block metadata.
  select jsonb_build_object(
    'v', 2,
    'days', coalesce((
      select jsonb_agg(jsonb_build_object(
        'day', to_jsonb(d),
        'rows', coalesce((select jsonb_agg(to_jsonb(r2) order by r2.sort_order) from public.pl_exercise_rows r2 where r2.day_id = d.id), '[]'::jsonb),
        'scheduled', coalesce((select jsonb_agg(to_jsonb(s)) from public.pl_scheduled_workouts s where s.source_day_id = d.id), '[]'::jsonb),
        'warmup_assignments', coalesce((select jsonb_agg(to_jsonb(wa)) from public.warmup_assignments wa where wa.pl_day_id = d.id), '[]'::jsonb)
      ))
      from public.pl_days d where d.id = any(v_touched)
    ), '[]'::jsonb),
    'created_days', to_jsonb(v_new_days),
    'block_updates', v_block_updates,
    'change_ids', to_jsonb(p_change_ids)
  ) into v_snapshot;
  insert into public.pl_program_versions (client_id, block_id, kind, summary, payload, source, created_by, edit_id)
  values (v_client, v_edit.focus_block_id, 'ai_edit', left(coalesce(nullif(p_plan ->> 'summary', ''), v_edit.instruction), 2000), v_snapshot, 'ai_editor', v_uid, p_edit_id)
  returning id into v_version;

  -- The changes.
  delete from public.pl_exercise_rows where id in (select (x ->> 'id')::uuid from jsonb_array_elements(coalesce(p_plan -> 'row_deletes', '[]'::jsonb)) x);
  delete from public.pl_days where id in (select (x ->> 'id')::uuid from jsonb_array_elements(coalesce(p_plan -> 'day_deletes', '[]'::jsonb)) x);

  for r in select * from jsonb_array_elements(coalesce(p_plan -> 'day_inserts', '[]'::jsonb)) loop
    insert into public.pl_days (id, week_id, day_index, title, subtitle, focus, is_custom)
    values ((r ->> 'id')::uuid, (r ->> 'week_id')::uuid, (r ->> 'day_index')::int, nullif(btrim(r ->> 'title'), ''), nullif(btrim(r ->> 'subtitle'), ''), nullif(btrim(r ->> 'focus'), ''), false);
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p_plan -> 'day_updates', '[]'::jsonb)) loop
    v_patch := coalesce(r -> 'patch', '{}'::jsonb);
    update public.pl_days d set
      title = case when v_patch ? 'title' then nullif(btrim(v_patch ->> 'title'), '') else d.title end,
      subtitle = case when v_patch ? 'subtitle' then nullif(btrim(v_patch ->> 'subtitle'), '') else d.subtitle end,
      focus = case when v_patch ? 'focus' then nullif(btrim(v_patch ->> 'focus'), '') else d.focus end,
      day_index = case when v_patch ? 'day_index' then (v_patch ->> 'day_index')::int else d.day_index end
    where d.id = (r ->> 'id')::uuid;
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p_plan -> 'row_updates', '[]'::jsonb)) loop
    select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_patch from jsonb_each(coalesce(r -> 'patch', '{}'::jsonb)) where key = any(v_row_cols);
    select * into v_rec from public.pl_exercise_rows where id = (r ->> 'id')::uuid for update;
    v_new := jsonb_populate_record(v_rec, v_patch);
    update public.pl_exercise_rows set
      exercise_id = v_new.exercise_id, exercise_name_override = v_new.exercise_name_override,
      sets = v_new.sets, reps_text = v_new.reps_text, rpe = v_new.rpe, rir = v_new.rir,
      percentage = v_new.percentage, percentage_basis = v_new.percentage_basis,
      load_kg = v_new.load_kg, load_lb = v_new.load_lb, load_unit = v_new.load_unit, manual_override = v_new.manual_override,
      rest_seconds = v_new.rest_seconds, rest_seconds_override = v_new.rest_seconds_override,
      tempo = v_new.tempo, notes = v_new.notes, sort_order = v_new.sort_order, time_profile = v_new.time_profile,
      purpose_label = v_new.purpose_label, measurement_type = v_new.measurement_type, tracking_type = v_new.tracking_type,
      duration_seconds = v_new.duration_seconds
    where id = v_rec.id;
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p_plan -> 'row_inserts', '[]'::jsonb)) loop
    select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_patch from jsonb_each(r) where key = any(v_row_cols || array['id', 'day_id']);
    select string_agg(quote_ident(k), ', ') into v_cols from jsonb_object_keys(v_patch) k;
    execute format('insert into public.pl_exercise_rows (%1$s) select %1$s from jsonb_populate_record(null::public.pl_exercise_rows, $1)', v_cols) using v_patch;
  end loop;

  for r in select value from jsonb_array_elements(v_block_updates) loop
    update public.pl_blocks set name = r -> 'after' ->> 'name', training_focus = r -> 'after' ->> 'focus', block_type = r -> 'after' ->> 'type' where id = (r ->> 'id')::uuid;
  end loop;

  v_counts := jsonb_build_object(
    'blocks_updated', jsonb_array_length(v_block_updates),
    'rows_updated', jsonb_array_length(coalesce(p_plan -> 'row_updates', '[]'::jsonb)),
    'rows_added', jsonb_array_length(coalesce(p_plan -> 'row_inserts', '[]'::jsonb)),
    'rows_removed', jsonb_array_length(coalesce(p_plan -> 'row_deletes', '[]'::jsonb)),
    'days_added', jsonb_array_length(coalesce(p_plan -> 'day_inserts', '[]'::jsonb)),
    'days_removed', jsonb_array_length(coalesce(p_plan -> 'day_deletes', '[]'::jsonb)),
    'days_renamed', jsonb_array_length(coalesce(p_plan -> 'day_updates', '[]'::jsonb))
  );
  update public.program_ai_edits
     set status = 'applied', applied_at = now(), applied_by = v_uid, applied_changes = p_change_ids, version_id = v_version
   where id = p_edit_id;
  update public.program_ai_edits set status = 'superseded'
   where thread_id = v_edit.thread_id and id <> p_edit_id and status = 'ready';
  return v_counts || jsonb_build_object('version_id', v_version);
end;
$$;
revoke all on function public.program_ai_apply(uuid, text[], jsonb) from public, anon;
grant execute on function public.program_ai_apply(uuid, text[], jsonb) to authenticated;

create or replace function public.program_ai_restore(p_version_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_ver public.pl_program_versions%rowtype;
  v_snap jsonb;
  d jsonb;
  x jsonb;
  v_day uuid;
  v_keep uuid[];
  v_rec public.pl_exercise_rows%rowtype;
  v_new public.pl_exercise_rows%rowtype;
  v_restored int := 0;
  v_skipped int := 0;
  v_removed int := 0;
  v_recreate uuid[] := '{}';
  v_delete uuid[] := '{}';
  v_all uuid[];
  v_locked uuid[];
  v_before jsonb;
  v_new_version uuid;
  v_tpl public.pl_templates%rowtype;
  v_block public.pl_blocks%rowtype;
  v_block_redo jsonb := '[]'::jsonb;
  v_block_count int := 0;
begin
  if v_uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into v_ver from public.pl_program_versions where id = p_version_id for update;
  if not found then raise exception 'That change wasn''t found in the history'; end if;
  if v_ver.kind <> 'ai_edit' then raise exception 'That change is undone from Cleo''s history'; end if;
  if v_ver.restored_at is not null then raise exception 'That change was already undone'; end if;
  v_snap := coalesce(v_ver.payload, '{}'::jsonb);

  -- Templates
  if v_ver.template_id is not null then
    if not coalesce(public.has_role(v_uid, 'admin'::app_role), false) then raise exception 'Only an admin can change library templates' using errcode = '42501'; end if;
    if v_snap ? 'created_template' then
      update public.pl_templates set archived = true, archived_at = now(), archived_by = v_uid where id = (v_snap ->> 'created_template')::uuid;
      update public.pl_program_versions set restored_at = now(), restored_by = v_uid, restore_note = 'The new template was archived.' where id = p_version_id;
      return jsonb_build_object('note', 'The new template was archived.', 'template_id', v_snap ->> 'created_template');
    end if;
    select * into v_tpl from public.pl_templates where id = v_ver.template_id for update;
    if not found then raise exception 'That template was not found'; end if;
    insert into public.pl_program_versions (template_id, kind, summary, payload, source, created_by)
    values (v_tpl.id, 'ai_edit', left('Before undoing: ' || v_ver.summary, 2000),
            jsonb_build_object('v', 2, 'template_before', v_tpl.payload, 'meta_before', jsonb_build_object('weeks', v_tpl.weeks, 'days_per_week', v_tpl.days_per_week)), 'restore', v_uid)
    returning id into v_new_version;
    update public.pl_templates set
      payload = v_snap -> 'template_before',
      weeks = coalesce((v_snap -> 'meta_before' ->> 'weeks')::int, weeks),
      days_per_week = coalesce((v_snap -> 'meta_before' ->> 'days_per_week')::int, days_per_week)
    where id = v_tpl.id;
    update public.pl_program_versions set restored_at = now(), restored_by = v_uid, restore_note = 'The template is back the way it was.' where id = p_version_id;
    return jsonb_build_object('note', 'The template is back the way it was.', 'template_id', v_tpl.id, 'redo_version_id', v_new_version);
  end if;

  -- Client programs
  if not public.program_intel_can_coach(v_uid, v_ver.client_id) then
    raise exception 'Only this client''s coach or an admin can change their program' using errcode = '42501';
  end if;
  select coalesce(array_agg((e -> 'day' ->> 'id')::uuid), '{}') into v_all from jsonb_array_elements(coalesce(v_snap -> 'days', '[]'::jsonb)) e;
  v_all := v_all || coalesce((select array_agg(value::text::uuid) from jsonb_array_elements_text(coalesce(v_snap -> 'created_days', '[]'::jsonb))), '{}');
  -- trained or started since: left exactly as it is
  perform 1 from public.pl_days where id = any(v_all) order by id for update;
  select coalesce(array_agg(distinct x2), '{}') into v_locked from (
    select c.day_id as x2 from public.pl_day_completions c where c.day_id = any(v_all) and (c.completed_at is not null or c.started_at is not null or c.in_progress_at is not null or c.training_started_at is not null)
    union select r2.day_id from public.pl_row_results rr join public.pl_exercise_rows r2 on r2.id = rr.row_id where r2.day_id = any(v_all)
    union select r2.day_id from public.pl_warmup_sets ws join public.pl_exercise_rows r2 on r2.id = ws.row_id where r2.day_id = any(v_all)
  ) s;

  -- Undo block metadata only when it still matches the applied revision.
  -- If a workout in this revision has since been trained, don't undo the phase
  -- underneath it. Abort cleanly instead of leaving a mixed program.
  for x in select value from jsonb_array_elements(coalesce(v_snap -> 'block_updates','[]'::jsonb)) order by value ->> 'id' loop
    select * into v_block from public.pl_blocks where id = (x ->> 'id')::uuid for update;
    if not found or v_block.client_id is distinct from v_ver.client_id or v_block.archived
       or lower(v_block.status) in ('completed','archived')
       or (v_block.end_date is not null and v_block.end_date < current_date)
       or jsonb_build_object('name',v_block.name,'focus',v_block.training_focus,'type',v_block.block_type) is distinct from x -> 'after'
       or exists (select 1 from public.pl_days dd join public.pl_weeks ww on ww.id=dd.week_id where dd.id=any(v_locked) and ww.block_id=v_block.id) then
      raise exception 'The phase or its training changed since this revision; review the current program instead of undoing it.' using hint = 'program_ai_stale';
    end if;
    v_block_redo := v_block_redo || jsonb_build_array(jsonb_build_object('id',v_block.id,'before',x -> 'after','after',x -> 'before'));
    v_block_count := v_block_count + 1;
  end loop;

  -- What gets re-made (deleted by the change) and removed (made by it).
  select coalesce(array_agg((e -> 'day' ->> 'id')::uuid), '{}') into v_recreate
    from jsonb_array_elements(coalesce(v_snap -> 'days', '[]'::jsonb)) e
   where not exists (select 1 from public.pl_days dd where dd.id = (e -> 'day' ->> 'id')::uuid)
     and exists (select 1 from public.pl_weeks w where w.id = (e -> 'day' ->> 'week_id')::uuid);
  select coalesce(array_agg(t.id), '{}') into v_delete
    from (select value::text::uuid as id from jsonb_array_elements_text(coalesce(v_snap -> 'created_days', '[]'::jsonb))) t
   where exists (select 1 from public.pl_days dd where dd.id = t.id) and not (t.id = any(v_locked));

  -- So this undo can be undone too: the same days as they are now.
  select jsonb_build_object(
    'v', 2,
    'days', coalesce((
      select jsonb_agg(jsonb_build_object(
        'day', to_jsonb(dd),
        'rows', coalesce((select jsonb_agg(to_jsonb(r2) order by r2.sort_order) from public.pl_exercise_rows r2 where r2.day_id = dd.id), '[]'::jsonb),
        'scheduled', coalesce((select jsonb_agg(to_jsonb(s)) from public.pl_scheduled_workouts s where s.source_day_id = dd.id), '[]'::jsonb),
        'warmup_assignments', coalesce((select jsonb_agg(to_jsonb(wa)) from public.warmup_assignments wa where wa.pl_day_id = dd.id), '[]'::jsonb)
      ))
      from public.pl_days dd where dd.id = any(v_all) and not (dd.id = any(v_locked))
    ), '[]'::jsonb),
    'created_days', to_jsonb(v_recreate),
    'block_updates', v_block_redo,
    'undo_of', p_version_id
  ) into v_before;

  -- Days the change made: gone (unless trained since).
  if cardinality(v_delete) > 0 then
    delete from public.pl_days where id = any(v_delete);
    v_removed := cardinality(v_delete);
  end if;

  for d in select * from jsonb_array_elements(coalesce(v_snap -> 'days', '[]'::jsonb)) loop
    v_day := (d -> 'day' ->> 'id')::uuid;
    if v_day = any(v_locked) then v_skipped := v_skipped + 1; continue; end if;
    if v_day = any(v_recreate) then
      insert into public.pl_days select (jsonb_populate_record(null::public.pl_days, d -> 'day')).*;
    elsif not exists (select 1 from public.pl_days dd where dd.id = v_day) then
      v_skipped := v_skipped + 1; continue;  -- its week is gone
    else
      update public.pl_days dd set
        title = (d -> 'day' ->> 'title'), subtitle = (d -> 'day' ->> 'subtitle'), focus = (d -> 'day' ->> 'focus'),
        day_index = coalesce((d -> 'day' ->> 'day_index')::int, dd.day_index)
      where dd.id = v_day;
    end if;
    select coalesce(array_agg((rw ->> 'id')::uuid), '{}') into v_keep from jsonb_array_elements(coalesce(d -> 'rows', '[]'::jsonb)) rw;
    delete from public.pl_exercise_rows where day_id = v_day and not (id = any(v_keep));
    for x in select * from jsonb_array_elements(coalesce(d -> 'rows', '[]'::jsonb)) loop
      select * into v_rec from public.pl_exercise_rows where id = (x ->> 'id')::uuid;
      if found then
        v_new := jsonb_populate_record(v_rec, x);
        update public.pl_exercise_rows set
          exercise_id = v_new.exercise_id, exercise_name_override = v_new.exercise_name_override,
          sets = v_new.sets, reps_text = v_new.reps_text, rpe = v_new.rpe, rir = v_new.rir,
          percentage = v_new.percentage, percentage_basis = v_new.percentage_basis, basis_row_id = v_new.basis_row_id,
          load_kg = v_new.load_kg, load_lb = v_new.load_lb, load_unit = v_new.load_unit, manual_override = v_new.manual_override,
          rest_seconds = v_new.rest_seconds, rest_seconds_override = v_new.rest_seconds_override,
          tempo = v_new.tempo, notes = v_new.notes, sort_order = v_new.sort_order, time_profile = v_new.time_profile,
          purpose_label = v_new.purpose_label, measurement_type = v_new.measurement_type, tracking_type = v_new.tracking_type,
          duration_seconds = v_new.duration_seconds, intensity_techniques = v_new.intensity_techniques,
          progression_method = v_new.progression_method, cardio_target_id = v_new.cardio_target_id, day_id = v_day
        where id = v_rec.id;
      else
        insert into public.pl_exercise_rows select (jsonb_populate_record(null::public.pl_exercise_rows, x)).*;
      end if;
    end loop;
    for x in select * from jsonb_array_elements(coalesce(d -> 'scheduled', '[]'::jsonb)) loop
      if not exists (select 1 from public.pl_scheduled_workouts s where s.id = (x ->> 'id')::uuid) then
        insert into public.pl_scheduled_workouts select (jsonb_populate_record(null::public.pl_scheduled_workouts, x)).*;
      end if;
    end loop;
    for x in select * from jsonb_array_elements(coalesce(d -> 'warmup_assignments', '[]'::jsonb)) loop
      if not exists (select 1 from public.warmup_assignments wa where wa.id = (x ->> 'id')::uuid) then
        insert into public.warmup_assignments select (jsonb_populate_record(null::public.warmup_assignments, x)).*;
      end if;
    end loop;
    v_restored := v_restored + 1;
  end loop;

  for x in select value from jsonb_array_elements(v_block_redo) loop
    update public.pl_blocks set name = x -> 'after' ->> 'name', training_focus = x -> 'after' ->> 'focus', block_type = x -> 'after' ->> 'type' where id = (x ->> 'id')::uuid;
  end loop;

  insert into public.pl_program_versions (client_id, block_id, kind, summary, payload, source, created_by)
  values (v_ver.client_id, v_ver.block_id, 'ai_edit', left('Before undoing: ' || v_ver.summary, 2000), v_before, 'restore', v_uid)
  returning id into v_new_version;
  update public.pl_program_versions
     set restored_at = now(), restored_by = v_uid,
         restore_note = format('Put back %s workout%s%s%s.', v_restored, case when v_restored = 1 then '' else 's' end,
                               case when v_removed > 0 then format(', removed %s added', v_removed) else '' end,
                               case when v_skipped > 0 then format(' (%s trained since, left as trained)', v_skipped) else '' end) || case when v_block_count > 0 then format(' Restored %s block phase(s).', v_block_count) else '' end
   where id = p_version_id;
  return jsonb_build_object('blocks_restored', v_block_count, 'restored', v_restored, 'removed', v_removed, 'skipped', v_skipped, 'redo_version_id', v_new_version,
                            'schedule', v_snap -> 'schedule');
end;
$$;
revoke all on function public.program_ai_restore(uuid) from public, anon;
grant execute on function public.program_ai_restore(uuid) to authenticated;
