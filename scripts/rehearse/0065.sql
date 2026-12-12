-- Rehearse 0065 on the live data: one transaction, always rolled back.
\set ON_ERROR_STOP 1
BEGIN;
\i ../../drizzle/migrations/0065_log_pasted_workout.sql

SELECT 'grants' AS check,
       has_function_privilege('authenticated', 'public.athlete_program_fill_logged_day(uuid,uuid)', 'EXECUTE') AS authenticated_can,
       has_function_privilege('anon', 'public.athlete_program_fill_logged_day(uuid,uuid)', 'EXECUTE') AS anon_can,
       has_function_privilege('service_role', 'public.athlete_program_fill_logged_day(uuid,uuid)', 'EXECUTE') AS service_role_can;

-- a real logged workout of a real member (one with rows already), and two real exercises
CREATE TEMP TABLE t_day ON COMMIT DROP AS
SELECT d.id AS day_id, c.user_id
  FROM public.pl_days d
  JOIN public.pl_weeks w ON w.id = d.week_id
  JOIN public.pl_blocks b ON b.id = w.block_id
  JOIN public.clients c ON c.id = b.client_id
 WHERE b.source_template_block_key = 'at_home_backup_sessions_v1'
   AND d.at_home_backup_session_key IS NULL AND d.deleted_at IS NULL AND NOT d.archived
   AND c.user_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM public.pl_exercise_rows r WHERE r.day_id = d.id)
 ORDER BY d.scheduled_date DESC NULLS LAST
 LIMIT 1;
SELECT 'picked a logged day' AS check, count(*) AS days FROM t_day;

CREATE TEMP TABLE t_ex ON COMMIT DROP AS
SELECT id FROM public.exercises WHERE NOT archived ORDER BY name LIMIT 2;

CREATE TEMP TABLE t_prog ON COMMIT DROP AS
WITH one AS (
  INSERT INTO public.athlete_programs (owner_id, title, weeks, plan)
  SELECT user_id, 'Rehearsal pasted workout', 1,
         jsonb_build_object('v', 1, 'blocks', jsonb_build_array(jsonb_build_object('key','b','name','Block 1','weeks',
           jsonb_build_array(jsonb_build_object('key','w','days', jsonb_build_array(jsonb_build_object('key','d','title','Day 1','exercises',
             (SELECT jsonb_agg(jsonb_build_object('key', id::text, 'exercise_id', id, 'sets', 3, 'reps', '8', 'rpe', '7')) FROM t_ex)))))))))
    FROM t_day RETURNING id, 'one' AS kind),
two AS (
  INSERT INTO public.athlete_programs (owner_id, title, weeks, plan)
  SELECT user_id, 'Rehearsal two workouts', 1,
         jsonb_build_object('v', 1, 'blocks', jsonb_build_array(jsonb_build_object('key','b','name','Block 1','weeks',
           jsonb_build_array(jsonb_build_object('key','w','days', jsonb_build_array(
             jsonb_build_object('key','d1','title','A','exercises',(SELECT jsonb_agg(jsonb_build_object('key', id::text, 'exercise_id', id, 'sets', 3, 'reps', '8')) FROM t_ex)),
             jsonb_build_object('key','d2','title','B','exercises',(SELECT jsonb_agg(jsonb_build_object('key', id::text, 'exercise_id', id, 'sets', 3, 'reps', '8')) FROM t_ex))))))))
    FROM t_day RETURNING id, 'two' AS kind)
SELECT * FROM one UNION ALL SELECT * FROM two;

CREATE TEMP TABLE t_before ON COMMIT DROP AS
SELECT id, sort_order FROM public.pl_exercise_rows WHERE day_id = (SELECT day_id FROM t_day);

SELECT 'fill one workout' AS check,
       public.athlete_program_fill_logged_day((SELECT id FROM t_prog WHERE kind='one'), (SELECT day_id FROM t_day)) AS rows_added;

SELECT 'after fill' AS check,
       (SELECT count(*) FROM t_before) AS rows_before,
       (SELECT count(*) FROM public.pl_exercise_rows WHERE day_id = (SELECT day_id FROM t_day)) AS rows_after,
       (SELECT min(r.sort_order) FROM public.pl_exercise_rows r WHERE r.day_id = (SELECT day_id FROM t_day) AND r.id NOT IN (SELECT id FROM t_before))
         > (SELECT max(sort_order) FROM t_before) AS new_rows_after_old,
       (SELECT bool_and(sets = 3 AND reps_text = '8' AND rpe = '7') FROM public.pl_exercise_rows r WHERE r.day_id = (SELECT day_id FROM t_day) AND r.id NOT IN (SELECT id FROM t_before)) AS prescription_kept,
       (SELECT bool_and(b.sort_order = o.sort_order) FROM t_before o JOIN public.pl_exercise_rows b ON b.id = o.id) AS old_rows_untouched;

DO $$
BEGIN
  PERFORM public.athlete_program_fill_logged_day((SELECT id FROM t_prog WHERE kind='two'), (SELECT day_id FROM t_day));
  RAISE NOTICE 'two-workout program: NOT refused (bad)';
EXCEPTION WHEN others THEN
  RAISE NOTICE 'two-workout program refused: %', SQLERRM;
END $$;

DO $$
BEGIN
  PERFORM public.athlete_program_fill_logged_day(gen_random_uuid(), (SELECT day_id FROM t_day));
  RAISE NOTICE 'missing program: NOT refused (bad)';
EXCEPTION WHEN others THEN
  RAISE NOTICE 'missing program refused: %', SQLERRM;
END $$;

ROLLBACK;
