-- A prescription can live on child set blocks. Give the existing program_ai_apply
-- workout version check the same visibility into those edits as top-level row edits.
create or replace function public.pl_touch_set_prescription_parents()
returns trigger language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  block_ids uuid[] := '{}';
  row_ids uuid[] := '{}';
  day_ids uuid[];
begin
  if tg_table_name = 'pl_exercise_blocks' then
    if tg_op in ('UPDATE', 'DELETE') then
      row_ids := array(select distinct row_id from old_sets where block_type <> 'warmup');
    end if;
    if tg_op in ('INSERT', 'UPDATE') then
      row_ids := row_ids || array(select distinct row_id from new_sets where block_type <> 'warmup');
    end if;
  else
    -- Explicit ascending sets and drop stages store their own prescription.
    if tg_op in ('UPDATE', 'DELETE') then
      block_ids := array(select distinct block_id from old_sets);
    end if;
    if tg_op in ('INSERT', 'UPDATE') then
      block_ids := block_ids || array(select distinct block_id from new_sets);
    end if;
    row_ids := array(select distinct b.row_id from public.pl_exercise_blocks b
                     where b.id = any(block_ids) and b.block_type <> 'warmup');
  end if;
  select array(select distinct r.day_id from public.pl_exercise_rows r where r.id = any(row_ids)) into day_ids;
  if cardinality(day_ids) = 0 then return null; end if;

  -- Apply locks days in this order before comparing their versions. Touch both
  -- the day and its changed rows once per statement, including both ends of a move.
  perform 1 from public.pl_days where id = any(day_ids) order by id for update;
  update public.pl_days set updated_at = now() where id = any(day_ids);
  update public.pl_exercise_rows set updated_at = now() where id = any(row_ids);
  return null;
end $$;

revoke all on function public.pl_touch_set_prescription_parents() from public, anon, authenticated;

create trigger pl_set_prescription_version_ins after insert on public.pl_exercise_blocks
  referencing new table as new_sets for each statement execute function public.pl_touch_set_prescription_parents();
create trigger pl_set_prescription_version_upd after update on public.pl_exercise_blocks
  referencing old table as old_sets new table as new_sets for each statement execute function public.pl_touch_set_prescription_parents();
create trigger pl_set_prescription_version_del after delete on public.pl_exercise_blocks
  referencing old table as old_sets for each statement execute function public.pl_touch_set_prescription_parents();

create trigger pl_set_row_version_ins after insert on public.pl_block_set_rows
  referencing new table as new_sets for each statement execute function public.pl_touch_set_prescription_parents();
create trigger pl_set_row_version_upd after update on public.pl_block_set_rows
  referencing old table as old_sets new table as new_sets for each statement execute function public.pl_touch_set_prescription_parents();
create trigger pl_set_row_version_del after delete on public.pl_block_set_rows
  referencing old table as old_sets for each statement execute function public.pl_touch_set_prescription_parents();

create trigger pl_drop_stage_version_ins after insert on public.pl_block_drop_stages
  referencing new table as new_sets for each statement execute function public.pl_touch_set_prescription_parents();
create trigger pl_drop_stage_version_upd after update on public.pl_block_drop_stages
  referencing old table as old_sets new table as new_sets for each statement execute function public.pl_touch_set_prescription_parents();
create trigger pl_drop_stage_version_del after delete on public.pl_block_drop_stages
  referencing old table as old_sets for each statement execute function public.pl_touch_set_prescription_parents();
