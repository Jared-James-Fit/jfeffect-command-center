-- Retry untouched scheduled slots that failed before the first verified replacement-model image.
-- The normal Athlete Insights worker makes and reviews them on its next scheduled wake.
UPDATE public.community_daily_visuals AS v
SET status = 'planned', regen = 'full', regen_reason = 'new',
    attempts = 0, error = NULL, updated_at = now()
FROM public.community_series_settings AS s
WHERE s.id AND s.daily_visuals_on AND NOT s.paused
  AND v.status = 'failed' AND v.regen IS NULL
  AND v.error = 'Couldn''t make it: OpenAI: The model ''gpt-image-1'' does not exist.'
  AND v.updated_at < timestamptz '2026-12-05 05:06:32.968764+00'
  AND v.day BETWEEN public.instant_to_local(now(), 'America/Winnipeg')::date + 1
                AND public.instant_to_local(now(), 'America/Winnipeg')::date + 7
  AND extract(isodow FROM v.day)::int = ANY(s.daily_visuals_days)
  AND public.community_coach_post_day(v.day) IS NULL
  AND v.approved_at IS NULL AND v.approved_by IS NULL AND v.post_id IS NULL
  AND v.picture IS NULL AND v.picture_provider IS NULL AND v.made_at IS NULL
  AND v.ai_line IS NULL AND v.coach_line IS NULL
  AND v.concept IS NULL AND v.review IS NULL AND v.candidate IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.community_daily_visual_versions x WHERE x.visual_id = v.id)
  AND EXISTS (
    SELECT 1 FROM public.community_daily_visuals AS made
    WHERE made.status IN ('ready', 'posted') AND made.picture->>'path' IS NOT NULL
      AND made.picture_provider IN ('openai:gpt-image-2', 'openai:gpt-image-2+ref')
      AND made.review->>'medium' = 'anime'
      AND made.made_at > greatest(v.updated_at, now() - interval '7 days')
  )
RETURNING v.day, v.status, v.regen;
