-- A pasted or uploaded single workout goes onto a day (Dec 12 2026).
--
-- A member imports one workout (paste or file); it's saved to My programs as a
-- one-workout program. From the import's Saved screen they put it on a day:
-- the app opens their own workout on that date (one a day, startLoggedWorkout's
-- rule, in TypeScript) and this copies the program's one workout into it with
-- the same row writer starting a program uses (athlete_program_insert_rows), so
-- set groups, warm-ups, top sets, % and loads read exactly as they do there.
-- A day that already has exercises keeps them first; the new ones follow.
--
-- Called only by the server (service role) after it has checked the program is
-- the member's own and the day is their own logged workout.
CREATE OR REPLACE FUNCTION public.athlete_program_fill_logged_day(_program uuid, _day uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_plan jsonb;
  v_days jsonb;
  v_before uuid[];
  v_max int;
  v_n int;
BEGIN
  SELECT coalesce(plan, '{}'::jsonb) INTO v_plan FROM public.athlete_programs WHERE id = _program AND archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Program not found.';
  END IF;
  SELECT coalesce(jsonb_agg(d.x), '[]'::jsonb) INTO v_days
    FROM jsonb_array_elements(coalesce(v_plan->'blocks', '[]'::jsonb)) b(x),
         jsonb_array_elements(coalesce(b.x->'weeks', '[]'::jsonb)) w(x),
         jsonb_array_elements(coalesce(w.x->'days', '[]'::jsonb)) d(x);
  IF jsonb_array_length(v_days) <> 1 THEN
    RAISE EXCEPTION 'This program has more than one workout. Start it from its page instead.';
  END IF;
  IF jsonb_array_length(coalesce(v_days->0->'exercises', '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'This workout has no exercises yet.';
  END IF;

  SELECT array_agg(id), max(sort_order) INTO v_before, v_max FROM public.pl_exercise_rows WHERE day_id = _day;
  v_n := public.athlete_program_insert_rows(_day, v_days->0->'exercises');
  IF v_max IS NOT NULL THEN
    UPDATE public.pl_exercise_rows
       SET sort_order = sort_order + v_max + 1
     WHERE day_id = _day AND NOT (id = ANY (v_before));
  END IF;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.athlete_program_fill_logged_day(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.athlete_program_fill_logged_day(uuid, uuid) TO service_role;
