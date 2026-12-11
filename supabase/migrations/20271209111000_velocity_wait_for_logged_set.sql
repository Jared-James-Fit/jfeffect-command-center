-- Analysis can be queued before the athlete saves the set. Keep the server job
-- queued without consuming a lease until the upload is linked and has reps.
-- The existing set-video link trigger resolves pre-log uploads by client, row
-- and set index. The next automatic poll can then read the correct set.

CREATE OR REPLACE FUNCTION public.velocity_worker_claim(_limit integer DEFAULT 1, _worker text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE out jsonb;
BEGIN
  PERFORM public._velocity_server_only();
  INSERT INTO public.app_settings (key, value, updated_at)
  VALUES ('velocity_worker', jsonb_build_object('last_seen', now(), 'worker', left(coalesce(_worker, ''), 80))::text, now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
  WITH due AS (
    SELECT j.set_video_id
      FROM public.set_velocity_jobs j
      JOIN public.pl_set_videos s ON s.id = j.set_video_id
      JOIN public.pl_row_results r ON r.id = s.result_id AND r.actual_reps > 0
     WHERE j.enabled AND s.deleted_at IS NULL AND s.set_index > 0
       AND j.server_attempts < 4 AND j.available_at <= now()
       AND (j.status = 'queued' OR (j.status = 'running' AND j.lease_until < now()))
       AND public._velocity_server_may_read(j.set_video_id)
     ORDER BY j.available_at, j.created_at
     LIMIT greatest(1, least(coalesce(_limit, 1), 5))
     FOR UPDATE OF j SKIP LOCKED
  ), claimed AS (
    UPDATE public.set_velocity_jobs j
       SET status = 'running', server_attempts = j.server_attempts + 1, worker = 'server', stage = 'claimed',
           lease_id = gen_random_uuid(), lease_until = now() + interval '20 minutes', claimed_by = NULL,
           started_at = now(), heartbeat_at = now(), updated_at = now(), error = NULL,
           analysis_base = (SELECT updated_at FROM public.pl_set_video_analyses a WHERE a.set_video_id = j.set_video_id)
      FROM due WHERE j.set_video_id = due.set_video_id
    RETURNING j.*
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'set_video_id', c.set_video_id,
           'lease_id', c.lease_id,
           'attempt', c.server_attempts,
           'exercise_name', c.exercise_name,
           'storage_path', s.storage_path,
           'duration_s', s.duration_s,
           'set_index', s.set_index,
           'has_set', s.result_id IS NOT NULL,
           'reps', r.actual_reps,
           'load_kg', r.actual_load_kg,
           'bodyweight', coalesce(r.is_bodyweight, false))), '[]'::jsonb)
    INTO out
    FROM claimed c
    JOIN public.pl_set_videos s ON s.id = c.set_video_id
    JOIN public.pl_row_results r ON r.id = s.result_id;
  RETURN out;
END
$function$;
REVOKE ALL ON FUNCTION public.velocity_worker_claim(integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.velocity_worker_claim(integer, text) TO service_role;

-- A job waiting on a set log does not signal an unhealthy server reader.
CREATE OR REPLACE FUNCTION public.velocity_worker_watch()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE oldest timestamptz; seen timestamptz; waiting int; p_oldest timestamptz; p_waiting int;
BEGIN
  -- a read cut off on its last try (its lease ran out with no tries left) would wait as "running"
  -- forever: it's failed, with why, so it shows and can be read again
  UPDATE public.set_velocity_jobs
     SET status = 'failed', outcome = 'failed', error = 'The read was cut off on every try.',
         lease_id = NULL, lease_until = NULL, stage = NULL, finished_at = now(), updated_at = now()
   WHERE status = 'running' AND worker = 'server' AND server_attempts >= 4 AND lease_until < now();
  UPDATE public.pl_set_video_poses
     SET status = 'failed', error = 'The body read was cut off on every try.',
         lease_id = NULL, lease_until = NULL, finished_at = now(), updated_at = now()
   WHERE status = 'running' AND attempts >= 3 AND lease_until < now();
  SELECT min(j.updated_at), count(*) INTO oldest, waiting
    FROM public.set_velocity_jobs j JOIN public.pl_set_videos s ON s.id = j.set_video_id
    JOIN public.pl_row_results r ON r.id = s.result_id AND r.actual_reps > 0
   WHERE s.deleted_at IS NULL AND j.enabled AND j.status = 'queued' AND j.available_at <= now();
  SELECT min(p.available_at), count(*) INTO p_oldest, p_waiting
    FROM public.pl_set_video_poses p JOIN public.pl_set_videos s ON s.id = p.set_video_id
   WHERE s.deleted_at IS NULL AND p.status = 'queued' AND p.available_at <= now();
  oldest := least(oldest, p_oldest);
  waiting := coalesce(waiting, 0) + coalesce(p_waiting, 0);
  SELECT (value::jsonb->>'last_seen')::timestamptz INTO seen FROM public.app_settings WHERE key = 'velocity_worker';
  IF waiting > 0 AND oldest < now() - interval '45 minutes' AND (seen IS NULL OR seen < now() - interval '30 minutes') THEN
    IF NOT EXISTS (SELECT 1 FROM public.support_alerts WHERE error_type = 'velocity_worker_stalled' AND status = 'open') THEN
      INSERT INTO public.support_alerts (error_type, error_message, page_route, details, status)
      VALUES ('velocity_worker_stalled',
              waiting || ' set video read(s) waiting (bar speed or body); the server reader was last seen ' || coalesce(to_char(seen, 'YYYY-MM-DD HH24:MI TZ'), 'never'),
              '/admin/settings/velocity',
              jsonb_build_object('waiting', waiting, 'oldest', oldest, 'last_seen', seen), 'open');
    END IF;
  ELSE
    UPDATE public.support_alerts SET status = 'resolved', resolved_at = now(), updated_at = now()
     WHERE error_type = 'velocity_worker_stalled' AND status = 'open';
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION public.velocity_worker_watch() FROM PUBLIC, anon, authenticated;

-- Recover recent clips the server tried before reps were available. Keep
-- reviewed analyses, exclusions, already logged speeds and active leases.
UPDATE public.set_velocity_jobs j
   SET status = 'queued', available_at = now(), server_attempts = 0, error = NULL,
       stage = NULL, outcome = 'requeued', updated_at = now()
  FROM public.pl_set_videos s
  JOIN public.pl_row_results r ON r.id = s.result_id
  LEFT JOIN public.pl_set_video_analyses a ON a.set_video_id = s.id
 WHERE j.set_video_id = s.id AND j.enabled AND s.deleted_at IS NULL AND s.set_index > 0
   AND j.worker = 'server' AND j.status = 'needs_review' AND j.lease_id IS NULL
   AND j.error LIKE '%The set''s reps aren''t logged yet.%'
   AND s.created_at > now() - interval '60 days' AND r.actual_reps > 0
   AND r.mean_concentric_velocity_mps IS NULL AND NOT r.velocity_excluded
   AND (r.velocity_selected_video_id IS NULL OR r.velocity_selected_video_id = s.id)
   AND NOT coalesce(a.reviewed OR a.excluded OR a.source = 'tap', false);

-- Align job status with a reading the preceding writeback migration recovered.
UPDATE public.set_velocity_jobs j
   SET status = 'done', error = NULL, updated_at = now()
  FROM public.pl_row_results r
  JOIN public.pl_set_videos s ON s.id = r.velocity_set_video_id AND s.result_id = r.id
 WHERE j.set_video_id = s.id AND j.status = 'needs_review' AND j.lease_id IS NULL
   AND j.worker = 'server' AND j.outcome = 'estimated'
   AND r.velocity_source = 'video' AND r.velocity_quality = 'estimated'
   AND r.mean_concentric_velocity_mps IS NOT NULL AND NOT r.velocity_excluded
   AND s.deleted_at IS NULL;
