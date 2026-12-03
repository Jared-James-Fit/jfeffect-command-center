-- An any-angle estimate the server reader accepted goes on its set (Dec 2 2026).
--
-- Why: Dwayne Gordon's 6-rep squat (455 lb, filmed ~35° round) was read by the
-- server worker as an estimate (≈0.586 m/s, one rep hidden mid-press) and
-- committed, but _apply_video_velocity refused it: it held the read to the
-- phone pipeline's rules (plate followed in 70 % of the whole clip, every rep
-- read) while the estimator (src/lib/lift-analysis/estimate.ts
-- estimateSetMean) counts what's followed inside the set (the walk to the bar
-- and back hides no rep; this clip: 61 % of the clip, 97 % of the set) and may
-- leave one unreadable rep out of a set of 4+. The two rules must agree, or the
-- worker logs a read the set never shows.
--
-- For a read marked estimated_track only (the estimator's), keep in step with
-- estimateSetMean:
--   * tracked = share of series frames followed from the first rep's start to
--     the last rep's end, half a second either side;
--   * a gap inside that window may run to 3 s (ESTIMATE_MAX_GAP_S);
--   * with rep_left_out, in a set of 4+ reps, one complete rep whose speed
--     couldn't be read is left out of the mean (never two), and the margin is
--     at least the read's own (which carries the left-out rep's spread).
-- Everything else (every other read, the scale, fps, view, camera, reps
-- against the logged set, the 35 % margin, device speeds never overwritten,
-- exclusions) is unchanged.

CREATE OR REPLACE FUNCTION public._apply_video_velocity(_set_video_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  s public.pl_set_videos; a public.pl_set_video_analyses; r public.pl_row_results;
  raw jsonb; q jsonb; metric text; field text;
  v numeric; u numeric; tier text; nr int := 0; ng int := 0; nm int := 0; nc int := 0;
  err numeric; ratio numeric; scale_rel numeric; picked uuid; confirmed boolean; scale_ok boolean; view text;
  est boolean; left_out boolean; w_from numeric; w_to numeric; tracked numeric; max_gap numeric;
  num CONSTANT text := '^-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?$';
BEGIN
  SELECT * INTO s FROM public.pl_set_videos WHERE id = _set_video_id;
  UPDATE public.pl_row_results
     SET mean_concentric_velocity_mps = NULL, velocity_source = NULL, velocity_set_video_id = NULL,
         velocity_quality = NULL, velocity_uncertainty = NULL
   WHERE velocity_set_video_id = _set_video_id AND velocity_source = 'video'
     AND (s.id IS NULL OR s.deleted_at IS NOT NULL OR s.result_id IS DISTINCT FROM id);
  IF s.id IS NULL OR s.result_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO r FROM public.pl_row_results WHERE id = s.result_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF r.velocity_source = 'device' AND r.mean_concentric_velocity_mps IS NOT NULL THEN
    RETURN r.mean_concentric_velocity_mps;
  END IF;
  SELECT x.* INTO a
    FROM public.pl_set_video_analyses x JOIN public.pl_set_videos sv ON sv.id = x.set_video_id
   WHERE sv.result_id = r.id AND sv.deleted_at IS NULL AND sv.set_index > 0
     AND x.status = 'done' AND NOT x.excluded AND x.velocity_accepted AND x.units = 'mm'
     AND (r.velocity_selected_video_id IS NULL OR r.velocity_selected_video_id = x.set_video_id)
   ORDER BY sv.created_at, sv.id
   LIMIT 1;
  IF FOUND AND NOT r.velocity_excluded THEN
    raw := a.result;
    picked := a.set_video_id;
    metric := coalesce(raw#>>'{movement,metric}', raw#>>'{velocity,metric}', 'mcv');
    field := CASE WHEN metric = 'peak' THEN 'peak' ELSE 'mcv' END;
    view := coalesce(raw#>>'{plate,view}', 'side');
    est := coalesce(raw#>'{quality,notes}', '[]'::jsonb) ? 'estimated_track';
    v := 0; u := 0;
    FOR q IN SELECT value FROM jsonb_array_elements(coalesce(raw->'reps', '[]'::jsonb)) LOOP
      nr := nr + 1;
      IF (q->>'complete')::boolean IS TRUE THEN nc := nc + 1; END IF;
      IF (q->>'complete')::boolean IS TRUE
         AND q#>>ARRAY[field, 'tier'] IN ('measured', 'estimated')
         AND (q#>>ARRAY[field, 'v']) ~ num
         AND (q#>>ARRAY[field, 'v'])::numeric > 0 AND (q#>>ARRAY[field, 'v'])::numeric <= 3.5 THEN
        ng := ng + 1;
        IF q#>>ARRAY[field, 'tier'] = 'measured' THEN nm := nm + 1; END IF;
        v := v + (q#>>ARRAY[field, 'v'])::numeric;
        u := u + power(CASE WHEN (q#>>ARRAY[field, 'u']) ~ num THEN (q#>>ARRAY[field, 'u'])::numeric
                            ELSE 0.1 * (q#>>ARRAY[field, 'v'])::numeric END, 2);
      END IF;
    END LOOP;
    -- an estimate may leave one unreadable (but complete) rep out of a set of 4+
    left_out := est AND coalesce(raw#>'{quality,notes}', '[]'::jsonb) ? 'rep_left_out'
                AND nr >= 4 AND nc = nr AND ng = nr - 1;
    IF nr > 0 AND (nr = ng OR left_out) THEN
      v := v / ng;
      err := CASE WHEN (raw#>>'{calibration,relErr}') ~ num THEN (raw#>>'{calibration,relErr}')::numeric ELSE 1 END;
      ratio := CASE WHEN (raw#>>'{plate,ratio}') ~ num THEN (raw#>>'{plate,ratio}')::numeric ELSE 1 END;
      confirmed := coalesce((raw#>>'{plate,confirmed}')::boolean, false);
      scale_rel := sqrt(power(err, 2) + CASE WHEN confirmed THEN 0 ELSE power(0.02, 2) END);
      u := sqrt(u / power(ng, 2) + power(2 * scale_rel * v, 2));
      IF est AND (raw#>>'{velocity,uncertainty}') ~ num THEN
        u := greatest(u, (raw#>>'{velocity,uncertainty}')::numeric);
      END IF;
      tracked := CASE WHEN (raw#>>'{quality,tracked}') ~ num THEN (raw#>>'{quality,tracked}')::numeric END;
      max_gap := 1.5;
      IF est THEN
        -- the estimator's rule: what's followed inside the set, a gap there up to 3 s
        SELECT min(coalesce(x#>>'{ecc,start}', x#>>'{con,start}')::numeric) - 0.5,
               max((x#>>'{con,end}')::numeric) + 0.5
          INTO w_from, w_to
          FROM jsonb_array_elements(raw->'reps') x
         WHERE coalesce(x#>>'{ecc,start}', x#>>'{con,start}') ~ num AND (x#>>'{con,end}') ~ num;
        tracked := NULL; -- fail closed if the set window or its series is missing
        IF w_from IS NOT NULL AND w_to IS NOT NULL AND w_to > w_from THEN
          SELECT count(*) FILTER (WHERE o.val::numeric <> 0)::numeric / nullif(count(*), 0)
            INTO tracked
            FROM jsonb_array_elements_text(coalesce(raw#>'{series,t}', '[]'::jsonb)) WITH ORDINALITY ts(val, i)
            JOIN jsonb_array_elements_text(coalesce(raw#>'{series,ok}', '[]'::jsonb)) WITH ORDINALITY o(val, j) ON i = j
           WHERE ts.val ~ num AND o.val ~ num AND ts.val::numeric BETWEEN w_from AND w_to;
        END IF;
        max_gap := 3;
      END IF;
      scale_ok := confirmed
        OR (NOT coalesce(r.is_bodyweight, false) AND coalesce(r.actual_load_kg, 0) >= 59.5)
        OR coalesce((raw#>>'{velocity,plateCheck}')::boolean, false);
      IF NOT scale_ok
         OR NOT coalesce((raw#>>'{calibration,ok}')::boolean, false)
         OR coalesce(CASE WHEN (raw->>'fps') ~ num THEN (raw->>'fps')::numeric END, 0) < 24
         OR coalesce(tracked, 0) < 0.7
         OR err > 0.12
         OR (view <> 'front' AND ratio < (CASE WHEN view = 'turned' THEN 0.6 ELSE 0.75 END))
         OR coalesce(raw#>'{quality,notes}', '[]'::jsonb) ? 'camera_moved'
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(raw#>'{track,lost}', '[]'::jsonb)) g
                     WHERE (g->>'end') ~ num AND (g->>'start') ~ num
                       AND (g->>'end')::numeric - (g->>'start')::numeric > max_gap
                       AND (NOT est OR w_from IS NULL
                            OR ((g->>'end')::numeric > w_from AND (g->>'start')::numeric < w_to)))
         OR (r.actual_reps IS NOT NULL AND abs(r.actual_reps - nr) > 1)
         OR NOT (v > 0 AND v <= 3.5)
         OR u / v > 0.35 THEN
        v := NULL;
      ELSE
        tier := CASE WHEN raw#>>'{velocity,tier}' = 'measured' AND nm = nr AND u / v <= 0.08
                          AND r.actual_reps IS NOT DISTINCT FROM nr
                          AND NOT (coalesce(raw#>'{quality,notes}', '[]'::jsonb) ? 'estimated_track')
                     THEN 'measured' ELSE 'estimated' END;
      END IF;
    ELSE
      v := NULL;
    END IF;
  END IF;
  UPDATE public.pl_row_results
     SET mean_concentric_velocity_mps = round(v, 3),
         velocity_source = CASE WHEN v IS NOT NULL THEN 'video' END,
         velocity_set_video_id = CASE WHEN v IS NOT NULL THEN picked END,
         velocity_uncertainty = CASE WHEN v IS NOT NULL THEN round(u, 4) END,
         velocity_quality = CASE WHEN v IS NOT NULL THEN tier END
   WHERE id = r.id
     AND (mean_concentric_velocity_mps IS NULL OR velocity_source = 'video')
     AND (mean_concentric_velocity_mps IS DISTINCT FROM round(v, 3)
          OR velocity_set_video_id IS DISTINCT FROM (CASE WHEN v IS NOT NULL THEN picked END)
          OR velocity_quality IS DISTINCT FROM (CASE WHEN v IS NOT NULL THEN tier END)
          OR velocity_uncertainty IS DISTINCT FROM (CASE WHEN v IS NOT NULL THEN round(u, 4) END));
  RETURN round(v, 3);
END
$function$;

-- Keep the internal writeback function inaccessible to ordinary app roles.
REVOKE ALL ON FUNCTION public._apply_video_velocity(uuid) FROM PUBLIC, anon, authenticated;

-- Recover already accepted, linked estimates with no logged speed; leave
-- existing readings, manually excluded sets and explicitly selected videos alone.
DO $$
DECLARE candidate record;
BEGIN
  FOR candidate IN
    SELECT DISTINCT ON (r.id) s.id AS video_id
    FROM public.pl_row_results r
    JOIN public.pl_set_videos s ON s.result_id = r.id
    JOIN public.pl_set_video_analyses a ON a.set_video_id = s.id
    WHERE r.mean_concentric_velocity_mps IS NULL AND r.velocity_source IS NULL
      AND NOT r.velocity_excluded AND s.deleted_at IS NULL AND s.set_index > 0
      AND a.status = 'done' AND NOT a.excluded AND a.velocity_accepted AND a.units = 'mm'
      AND (r.velocity_selected_video_id IS NULL OR r.velocity_selected_video_id = s.id)
    ORDER BY r.id, s.created_at, s.id
  LOOP
    PERFORM public._apply_video_velocity(candidate.video_id);
  END LOOP;
END $$;
