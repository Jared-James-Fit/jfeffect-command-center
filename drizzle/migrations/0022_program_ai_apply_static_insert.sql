DO $mig$
DECLARE
  v_def text := pg_get_functiondef('public.program_ai_apply(uuid,text[],jsonb)'::regprocedure);
  v_old text := $o$execute format('insert into public.pl_exercise_rows (%1$s) select %1$s from jsonb_populate_record(null::public.pl_exercise_rows, $1)', v_cols) using v_patch;$o$;
  v_new text := $n$insert into public.pl_exercise_rows (id, day_id, exercise_id, exercise_name_override, sets, reps_text, rpe, rir, percentage, percentage_basis, load_kg, load_lb, load_unit, manual_override, rest_seconds, rest_seconds_override, tempo, notes, sort_order, time_profile, purpose_label, measurement_type, tracking_type, duration_seconds)
    select coalesce(p.id, gen_random_uuid()), p.day_id, p.exercise_id, p.exercise_name_override, p.sets, p.reps_text, p.rpe, p.rir, p.percentage, p.percentage_basis, p.load_kg, p.load_lb, p.load_unit, coalesce(p.manual_override, false), p.rest_seconds, p.rest_seconds_override, p.tempo, p.notes, coalesce(p.sort_order, 0), coalesce(p.time_profile, 'accessory_compound'), p.purpose_label, coalesce(p.measurement_type, 'reps'), coalesce(p.tracking_type, 'reps_weight'), p.duration_seconds
    from jsonb_populate_record(null::public.pl_exercise_rows, v_patch) p;$n$;
BEGIN
  IF position(v_old in v_def) = 0 THEN
    RAISE EXCEPTION 'program_ai_apply: expected dynamic insert not found';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
END
$mig$;