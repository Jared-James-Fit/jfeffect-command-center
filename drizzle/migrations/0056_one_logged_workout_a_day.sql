-- One logged workout a day (Dec 12 2026).
--
-- "Log a workout" (startLoggedWorkout) now opens the day's logged workout
-- instead of making another. Before that, some members tapped it once per
-- exercise, so one session became several one-exercise workouts on the same
-- date (and each finished one counted as a workout in the league). This merges
-- every such day back into ONE workout, keeping everything they logged.
--
-- Scope: days in a client's off-program sessions block (source key
-- at_home_backup_sessions_v1) that are not at-home backups, not archived and
-- not deleted, where one client has two or more on one date. Program workouts
-- and at-home backups are never touched.
--
-- Per date, the kept workout ("keeper") is the one whose finish was posted to
-- the Crew, else a finished one, else the one with the most exercises, else
-- the first made. Into it, in the order they were made:
--   * every exercise row (pl_exercise_rows.day_id; sort order after the keeper's),
--     with its sets (pl_row_results) and warm-up sets (pl_warmup_sets) moved to
--     the keeper's scheduled workout, and its notes, set videos, pain reports;
--   * a finish: if the keeper has none, the other's becomes the keeper's; if
--     both have one, the keeper's takes the earlier start, the later activity
--     and the summed set counts and times, the other's feedback moves over
--     when the keeper has none, and the other's finish is deleted.
-- The emptied workouts are archived (not deleted), so nothing is lost and they
-- leave the calendar, the league and every workout read.
--
-- Never: a sets value, load, rep, time, note or video changed; a Crew post
-- deleted (a date where two of the workouts were posted is left as it is and
-- reported). Every row changed is copied to logged_workout_merge_backup first.
-- The end checks every client's set count and the Crew post count against the
-- start: any difference raises, and the whole migration rolls back.
SET lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.logged_workout_merge_backup (
  id bigserial PRIMARY KEY,
  batch text NOT NULL,
  table_name text NOT NULL,
  row_id uuid NOT NULL,
  old jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE public.logged_workout_merge_backup ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.logged_workout_merge_backup FROM anon, authenticated;
--> statement-breakpoint
DO $merge$
DECLARE
  _batch constant text := 'one_logged_workout_2026_12_12';
  g record;
  o record;
  _keeper uuid;
  _ksw uuid;
  _osw uuid;
  _kc uuid;
  _oc record;
  _next int;
  _posted int;
  _groups int := 0;
  _skipped int := 0;
  _merged int := 0;
  _rows int := 0;
  _n int;
  _posts_before bigint;
  _posts_after bigint;
  _bad int;
BEGIN
  SELECT count(*) INTO _posts_before FROM public.community_posts;

  CREATE TEMP TABLE _logged ON COMMIT DROP AS
    SELECT b.client_id, d.id, d.scheduled_date, d.day_index, d.created_at, d.title
      FROM public.pl_days d
      JOIN public.pl_weeks w ON w.id = d.week_id
      JOIN public.pl_blocks b ON b.id = w.block_id
     WHERE b.source_template_block_key = 'at_home_backup_sessions_v1'
       AND d.at_home_backup_session_key IS NULL
       AND NOT d.archived AND d.deleted_at IS NULL
       AND d.scheduled_date IS NOT NULL;

  -- every affected client's logged sets, to compare at the end
  CREATE TEMP TABLE _sets_before ON COMMIT DROP AS
    SELECT x.client_id, count(*) AS n
      FROM public.pl_row_results x
     WHERE x.client_id IN (SELECT client_id FROM _logged)
     GROUP BY 1;

  FOR g IN
    SELECT client_id, scheduled_date FROM _logged GROUP BY 1, 2 HAVING count(*) > 1 ORDER BY 1, 2
  LOOP
    _groups := _groups + 1;

    SELECT count(DISTINCT l.id) INTO _posted
      FROM _logged l
      JOIN public.pl_day_completions c ON c.day_id = l.id
      JOIN public.community_posts p ON p.completion_id = c.id
     WHERE l.client_id = g.client_id AND l.scheduled_date = g.scheduled_date;
    IF _posted > 1 THEN
      _skipped := _skipped + 1;
      RAISE NOTICE 'skipped % %: % of its workouts were posted', g.client_id, g.scheduled_date, _posted;
      CONTINUE;
    END IF;

    SELECT l.id INTO _keeper
      FROM _logged l
     WHERE l.client_id = g.client_id AND l.scheduled_date = g.scheduled_date
     ORDER BY
       EXISTS (SELECT 1 FROM public.pl_day_completions c JOIN public.community_posts p ON p.completion_id = c.id WHERE c.day_id = l.id) DESC,
       EXISTS (SELECT 1 FROM public.pl_day_completions c WHERE c.day_id = l.id AND c.completed_at IS NOT NULL) DESC,
       (SELECT count(*) FROM public.pl_exercise_rows r WHERE r.day_id = l.id) DESC,
       l.day_index, l.created_at
     LIMIT 1;

    SELECT id INTO _ksw FROM public.pl_scheduled_workouts
     WHERE source_day_id = _keeper AND client_id = g.client_id
     ORDER BY created_at LIMIT 1;
    IF _ksw IS NULL THEN
      _skipped := _skipped + 1;
      RAISE NOTICE 'skipped % %: the kept workout has no scheduled instance', g.client_id, g.scheduled_date;
      CONTINUE;
    END IF;

    SELECT id INTO _kc FROM public.pl_day_completions
     WHERE day_id = _keeper AND client_id = g.client_id
     ORDER BY completed_at NULLS LAST, created_at LIMIT 1;

    FOR o IN
      SELECT l.* FROM _logged l
       WHERE l.client_id = g.client_id AND l.scheduled_date = g.scheduled_date AND l.id <> _keeper
       ORDER BY l.day_index, l.created_at
    LOOP
      SELECT id INTO _osw FROM public.pl_scheduled_workouts
       WHERE source_day_id = o.id AND client_id = g.client_id
       ORDER BY created_at LIMIT 1;

      -- backups of everything about to change
      INSERT INTO public.logged_workout_merge_backup (batch, table_name, row_id, old)
        SELECT _batch, 'pl_days', d.id, to_jsonb(d) FROM public.pl_days d WHERE d.id IN (o.id, _keeper);
      INSERT INTO public.logged_workout_merge_backup (batch, table_name, row_id, old)
        SELECT _batch, 'pl_exercise_rows', r.id, to_jsonb(r) FROM public.pl_exercise_rows r WHERE r.day_id = o.id;
      INSERT INTO public.logged_workout_merge_backup (batch, table_name, row_id, old)
        SELECT _batch, 'pl_row_results', x.id, to_jsonb(x) FROM public.pl_row_results x
          JOIN public.pl_exercise_rows r ON r.id = x.row_id WHERE r.day_id = o.id;
      INSERT INTO public.logged_workout_merge_backup (batch, table_name, row_id, old)
        SELECT _batch, 'pl_day_completions', c.id, to_jsonb(c) FROM public.pl_day_completions c WHERE c.day_id IN (o.id, _keeper);
      INSERT INTO public.logged_workout_merge_backup (batch, table_name, row_id, old)
        SELECT _batch, 'pl_workout_feedback', f.id, to_jsonb(f) FROM public.pl_workout_feedback f WHERE f.day_id = o.id;

      -- the exercises, after the keeper's, in their own order
      SELECT coalesce(max(sort_order), -1) + 1 INTO _next FROM public.pl_exercise_rows WHERE day_id = _keeper;
      WITH moved AS (
        SELECT r.id, _next + row_number() OVER (ORDER BY r.sort_order, r.created_at) - 1 AS so
          FROM public.pl_exercise_rows r WHERE r.day_id = o.id
      )
      UPDATE public.pl_exercise_rows r SET day_id = _keeper, sort_order = moved.so
        FROM moved WHERE r.id = moved.id;
      GET DIAGNOSTICS _n = ROW_COUNT;
      _rows := _rows + _n;

      -- their sets and warm-ups belong to the keeper's scheduled workout
      IF _osw IS NOT NULL THEN
        UPDATE public.pl_row_results x SET scheduled_workout_id = _ksw
          FROM public.pl_exercise_rows r
         WHERE r.id = x.row_id AND r.day_id = _keeper AND x.scheduled_workout_id = _osw;
        UPDATE public.pl_warmup_sets ws SET scheduled_workout_id = _ksw
          FROM public.pl_exercise_rows r
         WHERE r.id = ws.row_id AND r.day_id = _keeper AND ws.scheduled_workout_id = _osw;
      END IF;
      UPDATE public.pl_exercise_notes SET day_id = _keeper WHERE day_id = o.id;
      UPDATE public.pl_set_videos SET day_id = _keeper WHERE day_id = o.id;
      UPDATE public.pain_reports SET day_id = _keeper WHERE day_id = o.id;

      -- the finish
      FOR _oc IN SELECT * FROM public.pl_day_completions WHERE day_id = o.id ORDER BY created_at LOOP
        IF _kc IS NULL THEN
          UPDATE public.pl_day_completions SET day_id = _keeper, scheduled_workout_id = _ksw WHERE id = _oc.id;
          UPDATE public.pl_workout_feedback SET day_id = _keeper WHERE completion_id = _oc.id;
          _kc := _oc.id;
        ELSE
          UPDATE public.pl_day_completions k SET
            started_at = least(k.started_at, _oc.started_at),
            training_started_at = least(k.training_started_at, _oc.training_started_at),
            in_progress_at = least(k.in_progress_at, _oc.in_progress_at),
            last_activity_at = greatest(k.last_activity_at, _oc.last_activity_at),
            logged_sets_count = CASE WHEN k.logged_sets_count IS NULL AND _oc.logged_sets_count IS NULL THEN NULL
                                     ELSE coalesce(k.logged_sets_count, 0) + coalesce(_oc.logged_sets_count, 0) END,
            required_sets_count = CASE WHEN k.required_sets_count IS NULL AND _oc.required_sets_count IS NULL THEN NULL
                                       ELSE coalesce(k.required_sets_count, 0) + coalesce(_oc.required_sets_count, 0) END,
            active_duration_seconds = CASE WHEN k.active_duration_seconds IS NULL AND _oc.active_duration_seconds IS NULL THEN NULL
                                           ELSE coalesce(k.active_duration_seconds, 0) + coalesce(_oc.active_duration_seconds, 0) END,
            performed_duration_seconds = CASE WHEN k.performed_duration_seconds IS NULL AND _oc.performed_duration_seconds IS NULL THEN NULL
                                              ELSE coalesce(k.performed_duration_seconds, 0) + coalesce(_oc.performed_duration_seconds, 0) END
          WHERE k.id = _kc;
          IF NOT EXISTS (SELECT 1 FROM public.pl_workout_feedback WHERE completion_id = _kc) THEN
            UPDATE public.pl_workout_feedback SET completion_id = _kc, day_id = _keeper WHERE completion_id = _oc.id;
          END IF;
          IF EXISTS (SELECT 1 FROM public.community_posts WHERE completion_id = _oc.id) THEN
            RAISE EXCEPTION 'a posted finish would be deleted (%)', _oc.id;
          END IF;
          DELETE FROM public.pl_day_completions WHERE id = _oc.id;
        END IF;
      END LOOP;

      -- a name they gave it, when the keeper has only the automatic one
      UPDATE public.pl_days k SET title = o.title
       WHERE k.id = _keeper AND coalesce(nullif(btrim(k.title), ''), 'Workout') = 'Workout'
         AND coalesce(nullif(btrim(o.title), ''), 'Workout') <> 'Workout';

      UPDATE public.pl_days SET archived = true, archived_at = now() WHERE id = o.id;
      _merged := _merged + 1;
    END LOOP;
  END LOOP;

  -- checks: no set left behind or lost, no post lost, nothing left on an archived merge
  SELECT count(*) INTO _bad FROM (
    SELECT b.client_id FROM _sets_before b
      LEFT JOIN (SELECT client_id, count(*) n FROM public.pl_row_results WHERE client_id IN (SELECT client_id FROM _sets_before) GROUP BY 1) a
        ON a.client_id = b.client_id
     WHERE coalesce(a.n, 0) <> b.n) z;
  IF _bad > 0 THEN RAISE EXCEPTION 'set counts changed for % clients', _bad; END IF;
  SELECT count(*) INTO _posts_after FROM public.community_posts;
  IF _posts_after <> _posts_before THEN RAISE EXCEPTION 'posts % -> %', _posts_before, _posts_after; END IF;
  SELECT count(*) INTO _bad FROM public.pl_exercise_rows r
    JOIN public.logged_workout_merge_backup m ON m.batch = _batch AND m.table_name = 'pl_days' AND m.row_id = r.day_id
    JOIN public.pl_days d ON d.id = r.day_id AND d.archived AND (m.old->>'archived')::boolean = false;
  IF _bad > 0 THEN RAISE EXCEPTION '% exercises left on a merged-away workout', _bad; END IF;
  SELECT count(*) INTO _bad FROM public.pl_row_results x
    JOIN public.pl_exercise_rows r ON r.id = x.row_id
    JOIN public.pl_scheduled_workouts s ON s.id = x.scheduled_workout_id
   WHERE s.source_day_id <> r.day_id
     AND r.id IN (SELECT row_id FROM public.logged_workout_merge_backup WHERE batch = _batch AND table_name = 'pl_exercise_rows');
  IF _bad > 0 THEN RAISE EXCEPTION '% sets point at another workout', _bad; END IF;

  RAISE NOTICE 'one logged workout a day: % dates, % skipped, % workouts merged away, % exercises moved',
    _groups, _skipped, _merged, _rows;
END
$merge$;
