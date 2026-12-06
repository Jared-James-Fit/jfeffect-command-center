-- Change one comparison to a worked example in each of two scheduled, untouched lessons.
-- The full deck fingerprint also protects edits to the cover, caption, theme or another slide.
WITH revisions(key, title, source_hash, deck_hash, slide_index, original, worked_example) AS (VALUES
  ('bb-rep-range', 'The next pin can wait',
   'b83421eacd62fccb89457c29d55ef3717cd601290d5b758aa398baa360845f56', 'aa425c54e5130c9b6e4845c1f19196d2', 2,
   $slide${"type":"compare","left":{"label":"Last week","text":"Eight reps with two left."},"right":{"label":"This week","text":"Ten reps with two left."}}$slide$::jsonb,
   $slide${"type":"stat","value":"+2 reps","label":"with the same weight","bars":[{"label":"Last week","value":"8 reps"},{"label":"This week","value":"10 reps"}],"note":"Same setup. Two reps in reserve both weeks."}$slide$::jsonb),
  ('bb-rir-check', 'Two reps left. Then four.',
   'cc71a09d9bafd66bd451b7270ed93f7c9aef08eaaaa1311ecb65e3d5fff232c1', '8dde22dfe8c84fe22ef37cd55432c77a', 3,
   $slide${"type":"compare","left":{"label":"You called two","text":"You expected two more clean reps."},"right":{"label":"You got four","text":"You had two more than you thought."}}$slide$::jsonb,
   $slide${"type":"stat","value":"2 reps","label":"more than you predicted","bars":[{"label":"Predicted","value":"2 reps"},{"label":"Completed","value":"4 reps"}],"note":"Count clean reps after the call."}$slide$::jsonb)
)
UPDATE public.community_series_items AS i
   SET data = jsonb_set(i.data, ARRAY['deck','slides',r.slide_index::text], r.worked_example, false)
  FROM revisions AS r
 WHERE i.series = 'lesson' AND i.active AND i.use_count = 0 AND i.last_used_at IS NULL
   AND i.data->>'key' = r.key AND i.data->>'title' = r.title
   AND i.data->'deck'->>'src' = r.source_hash AND encode(sha256(convert_to(i.body, 'UTF8')), 'hex') = r.source_hash
   AND md5((i.data->'deck')::text) = r.deck_hash AND i.data->'deck'->'slides'->r.slide_index = r.original
   AND NOT EXISTS (SELECT 1 FROM public.community_posts AS p WHERE p.series_item_id = i.id)
   AND EXISTS (SELECT 1 FROM public.community_lesson_plan AS p
                WHERE p.item_id = i.id AND p.status = 'planned' AND p.post_at > now())
   AND NOT EXISTS (SELECT 1 FROM public.community_lesson_plan AS p
                    WHERE p.item_id = i.id AND (p.status <> 'planned' OR p.post_id IS NOT NULL
                      OR p.body IS NOT NULL OR p.sticker_set OR p.time_set OR p.media <> '[]'::jsonb))
RETURNING i.data->>'key' AS lesson;
