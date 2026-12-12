\set ON_ERROR_STOP 1
-- After 0062 only 0059_coach_exercises' model is left.
create or replace function pg_temp.ok(_c boolean, _w text) returns void language plpgsql as $$
begin if not coalesce(_c, false) then raise exception 'ASSERT %', _w; end if; raise notice 'ok: %', _w; end $$;
select pg_temp.ok(not exists (select 1 from information_schema.columns where table_name = 'exercises' and column_name in ('library', 'deleted_at')), 'no library / deleted_at columns');
select pg_temp.ok((select array_agg(policyname::text order by policyname) from pg_policies where tablename = 'exercises')
  = array['Add own exercises', 'Admin manage exercises', 'Edit own exercises', 'Read global or reachable coach exercises'], 'exactly the one model''s policies');
select pg_temp.ok(not exists (select 1 from pg_trigger where tgname in ('exercises_a_scope_guard', 'trg_pl_exercise_rows_zz_exercise_scope', 'athlete_programs_exercise_scope')), 'no scope triggers from the other model');
select pg_temp.ok(not exists (select 1 from pg_proc where proname in ('exercises_scope_guard', 'exercise_usable_by', 'my_exercise_coach_ids', 'my_exercise_client_ids', 'exercise_is_coach', 'exercise_coach_user_ids', 'exercise_client_user_ids')), 'no helpers from the other model');
select pg_temp.ok(not (select prosecdef from pg_proc where proname = 'resolve_exercise_id'), 'name lookup runs as the caller again (0059_coach_exercises)');
select pg_temp.ok(pg_get_triggerdef((select oid from pg_trigger where tgname = 'exercises_prevent_duplicate_identity')) like '%UPDATE OF name, archived, owner_user_id%', 'duplicate check runs when an owner changes (promotion)');
select pg_temp.ok(not exists (select 1 from exercises where name = 'Fay Old Move' and not archived), 'what that model hid stays archived');
select pg_temp.ok((select owner_user_id from exercises where name = 'Fay Cable Fly') = '00000000-0000-0000-0000-00000000000f' or not exists (select 1 from exercises where name = 'Fay Cable Fly'), 'rows keep their owner');
