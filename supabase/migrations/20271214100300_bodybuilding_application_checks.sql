-- Upgrade the two original preference polls before either lesson goes out.
-- A coach's edit to the library item or a scheduled sticker takes precedence.
WITH checks(key, previous, application_check) AS (VALUES
  ('bb-rep-range',
   $poll${"type":"poll","q":"What stalls first?","options":[{"label":"Next weight jump","tag":"progression"},{"label":"Keeping range","tag":"technique"}]}$poll$::jsonb,
   $poll${"type":"poll","q":"Same weight, range and effort. Eight clean reps became ten. Progress?","options":[{"label":"Yes, reps went up"},{"label":"Only if weight went up"}]}$poll$::jsonb),
  ('bb-rir-check',
   $poll${"type":"poll","q":"Which feels harder?","options":[{"label":"Calling reps left","tag":"rir"},{"label":"Keeping form","tag":"technique"}]}$poll$::jsonb,
   $poll${"type":"poll","q":"You called 2 reps left, did 4 more, then failed. How many were really left?","options":[{"label":"2 reps"},{"label":"4 reps"}]}$poll$::jsonb)
)
UPDATE public.community_series_items i
   SET data = jsonb_set(i.data, '{story}', c.application_check), updated_at = now()
  FROM checks c
 WHERE i.series = 'lesson' AND i.data->>'key' = c.key
   AND i.data->'story' = c.previous AND i.active
   AND i.updated_at = i.created_at AND i.use_count = 0 AND i.last_used_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM public.community_posts p WHERE p.series_item_id = i.id)
   AND NOT EXISTS (SELECT 1 FROM public.community_lesson_plan p
                    WHERE p.item_id = i.id
                      AND (p.status <> 'planned' OR p.sticker_set OR p.body IS NOT NULL
                           OR p.time_set OR p.media <> '[]'::jsonb OR p.post_id IS NOT NULL));
