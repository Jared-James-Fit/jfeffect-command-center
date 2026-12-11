-- Put the starter posts into the next available turns in each lesson track.
-- Existing choices (including skips), posting mode and time overrides take priority.
WITH clock AS (
  SELECT public.instant_to_local(now(), 'America/Winnipeg')::date AS today,
         public.community_lesson_learned_time() AS learned
), slots AS (
  SELECT d.day, track.name, row_number() OVER (PARTITION BY track.name ORDER BY d.day) AS turn
    FROM clock CROSS JOIN generate_series(1, 126) n
   CROSS JOIN LATERAL (SELECT clock.today + n AS day) d
   CROSS JOIN LATERAL (SELECT public.community_lesson_track(d.day) AS name) track
   WHERE track.name IN ('methods', 'hypertrophy')
     AND NOT EXISTS (SELECT 1 FROM public.community_lesson_plan p WHERE p.day = d.day)
     AND NOT EXISTS (SELECT 1 FROM public.community_holidays h
                      WHERE h.active AND public.community_holiday_date(h.key, extract(year FROM d.day)::int) = d.day)
), items AS (
  SELECT i.id, i.data->>'track' AS track,
         row_number() OVER (PARTITION BY i.data->>'track' ORDER BY i.sort_order, i.id) AS turn
    FROM public.community_series_items i
   WHERE i.series = 'lesson' AND i.active AND i.use_count = 0
     AND i.data->>'key' IN ('bb-rep-range','bb-rest-clock','bb-triceps-angle','bb-rir-check','bb-priority-order','bb-grip-test')
     AND public.community_deck_current(i.body, i.data) IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.community_lesson_plan p WHERE p.item_id = i.id)
)
INSERT INTO public.community_lesson_plan (day, track, item_id, post_at)
SELECT s.day, i.track, i.id, public.community_lesson_default_at(s.day, clock.learned)
  FROM items i JOIN slots s ON s.name = i.track AND s.turn = i.turn CROSS JOIN clock
 ORDER BY s.day
ON CONFLICT (day) DO NOTHING;
