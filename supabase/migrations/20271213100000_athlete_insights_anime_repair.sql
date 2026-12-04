-- Keep previously generated photography out of both scheduled and manual publication.
-- Staff uploads use their original path and bypass this generated-image check.
CREATE OR REPLACE FUNCTION public.community_daily_visual_held(r public.community_daily_visuals)
RETURNS boolean LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce(r.picture->>'path' LIKE '%/post-pictures/%', false)
     AND coalesce(r.review->>'medium', '') <> 'anime'
$$;

-- Apply and synchronize the reviewed picture in one transaction.
CREATE OR REPLACE FUNCTION public.community_daily_visual_apply(_id uuid, _patch jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r public.community_daily_visuals;
  old_post public.community_posts;
  replaces_picture boolean := _patch ? 'picture';
  picture_only boolean := replaces_picture AND NOT (_patch ? 'ai_line');
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO r FROM public.community_daily_visuals WHERE id = _id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such day'; END IF;
  IF _patch ? 'expected_updated_at' AND
     (r.regen IS NULL OR r.updated_at IS DISTINCT FROM (_patch->>'expected_updated_at')::timestamptz) THEN
    RETURN jsonb_build_object('status', 'superseded', 'post_id', r.post_id);
  END IF;
  IF replaces_picture AND coalesce(_patch->'review'->>'medium', '') <> 'anime' THEN
    RAISE EXCEPTION 'Athlete Insights pictures must pass the anime style review';
  END IF;
  IF r.status = 'posted' AND replaces_picture THEN
    SELECT * INTO old_post FROM public.community_posts WHERE id = r.post_id FOR UPDATE;
    IF NOT FOUND OR old_post.media_path IS DISTINCT FROM r.picture->>'path' OR
       (old_post.media_path IS NOT NULL AND old_post.media_path NOT LIKE '%/post-pictures/%') THEN
      RAISE EXCEPTION 'The live post media was edited separately';
    END IF;
  END IF;
  PERFORM set_config('jf.daily_visual_reason', coalesce(r.regen_reason, 'replaced'), true);
  UPDATE public.community_daily_visuals v SET
    ai_line = coalesce(_patch->>'ai_line', v.ai_line),
    coach_line = CASE WHEN _patch ? 'ai_line' THEN NULL ELSE v.coach_line END,
    picture = coalesce(_patch->'picture', v.picture),
    picture_provider = coalesce(_patch->>'picture_provider', v.picture_provider),
    audience = coalesce(_patch->>'audience', v.audience),
    style = coalesce(_patch->>'style', v.style),
    format = coalesce(_patch->>'format', v.format),
    topic = coalesce(_patch->>'topic', v.topic),
    shot = coalesce(_patch->>'shot', v.shot),
    concept = coalesce(_patch->'concept', v.concept),
    review = coalesce(_patch->'review', v.review),
    verse_ref = CASE WHEN _patch ? 'verse_ref' THEN _patch->>'verse_ref' ELSE v.verse_ref END,
    verse_text = CASE WHEN _patch ? 'verse_text' THEN _patch->>'verse_text' ELSE v.verse_text END,
    model = coalesce(_patch->>'model', v.model),
    learned = coalesce(_patch->'learned', v.learned),
    status = CASE WHEN v.status IN ('planned', 'failed') THEN 'ready' ELSE v.status END,
    regen = NULL, regen_style = NULL, regen_reason = NULL, candidate = NULL,
    attempts = 0, error = NULL, made_at = now(), approved_at = NULL, approved_by = NULL, updated_at = now()
   WHERE v.id = r.id
  RETURNING * INTO r;
  IF picture_only AND r.status = 'posted' THEN
    PERFORM public.community_apply_media(r.post_id, jsonb_build_array(r.picture) || coalesce(old_post.extra_media, '[]'::jsonb));
    UPDATE public.community_posts SET updated_at = old_post.updated_at WHERE id = r.post_id;
  ELSE
    PERFORM public.community_daily_visual_sync_post(r.id);
  END IF;
  RETURN jsonb_build_object('status', r.status, 'post_id', r.post_id);
END;
$$;

-- Wake the published worker on the production domain.
CREATE OR REPLACE FUNCTION public.community_daily_visuals_kick(_force boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_today date := public.instant_to_local(now(), 'America/Winnipeg')::date;
  v_raw text := (SELECT value FROM public.app_settings WHERE key = 'daily_visuals_status' LIMIT 1);
  v_status jsonb := CASE WHEN v_raw ~ '^\s*\{' THEN v_raw::jsonb END;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_community_staff() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT coalesce(_force, false) THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.community_daily_visuals v
       WHERE v.regen IS NOT NULL AND v.status <> 'skipped' AND v.day BETWEEN v_today - 45 AND v_today + 7
         AND (v.attempts = 0 OR v.updated_at < now() - interval '20 minutes')) THEN
      RETURN false;
    END IF;
    IF v_status->>'blocked' IS NOT NULL AND (v_status->>'at')::timestamptz > now() - interval '1 hour' THEN RETURN false; END IF;
  END IF;
  PERFORM net.http_post(
    url := 'https://jfeffect.com/api/public/hooks/daily-visuals-tick',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-hook-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_hook_secret' LIMIT 1)),
    body := '{}'::jsonb,
    timeout_milliseconds := 300000);
  RETURN true;
END;
$function$;
