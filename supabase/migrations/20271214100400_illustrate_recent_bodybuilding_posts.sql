-- The prior live deck stripped empty fields on some slides during publication.
-- Check both source and live fingerprints. Preserve the original ID and all other deck metadata.
WITH revisions(key, post_id, source_hash, item_slides_hash, post_slides_hash, caption_hash, slides, caption) AS (
  VALUES
  ('bb-curl-dead-spot', '7684740c-e96a-47b7-84c6-c598cefb18dc'::uuid, '289d9ec7613eec6dfc8c567374d2aa301145e667f669ca826321c09ed1726cd8', 'aa27f26dd8b9e4b61edf77a0bc22fd09', 'aa27f26dd8b9e4b61edf77a0bc22fd09', 'b72e8e4895699b352a42aa21abe4dc4f',
    $deck$[
  {
    "type": "cover",
    "title": "Your curl has a dead spot",
    "sub": "The top squeeze can feel brutal. Watch where the dumbbell actually pulls hardest."
  },
  {
    "type": "diagram",
    "mechanism": "curl_moment_arm",
    "title": "Follow the red gap",
    "note": "Gravity pulls straight down. A wider gap pulls harder against your elbow."
  },
  {
    "type": "stat",
    "value": "2×",
    "label": "the turning effect at your elbow",
    "bars": [
      {
        "label": "Short gap",
        "value": "10 cm"
      },
      {
        "label": "Long gap",
        "value": "20 cm"
      }
    ],
    "note": "Held still. Twice the distance, twice the torque."
  },
  {
    "type": "compare",
    "left": {
      "label": "Near the top",
      "text": "Weight nearly over your elbow. Short lever."
    },
    "right": {
      "label": "Halfway up",
      "text": "Forearm horizontal. The same weight has its longest lever."
    }
  },
  {
    "type": "takeaway",
    "title": "Catch your curl halfway",
    "body": "On a light set, hold halfway. Then hold near the top. Keep your upper arm still. Where does the weight pull harder?"
  }
]$deck$::jsonb,
    $caption$I like a hard squeeze on a curl. I also want to know whether I can stop that dumbbell halfway when I'm tired. If I have to throw it through the middle to earn the squeeze, I take weight off.$caption$),
  ('methods-drop-sets', '9f176f14-6374-42fd-bae4-2941cf9d218c'::uuid, '413b833c293384c6c3d38375ecb225bbeb63244afcd1b810e05ead22676b7d1c', '0422135f278279bd874145fb0a3b8773', '16fa29cfc65c1cc76a5f8a5d3b554cc4', 'b59fd8032c4e81744847cecbb133dca2',
    $deck$[
  {
    "type": "cover",
    "title": "One more set before you leave",
    "sub": "Short on time? Lower the weight and train the same muscle again."
  },
  {
    "type": "diagram",
    "mechanism": "drop_set",
    "title": "Select a lighter load",
    "note": "Go close to failure. Drop the load about 20 to 30%. Start your next reps."
  },
  {
    "type": "compare",
    "left": {
      "label": "Regular sets",
      "text": "Rest, then start your next set."
    },
    "right": {
      "label": "Drop set",
      "text": "Reduce the load and continue. Studies found similar muscle growth in less time."
    }
  },
  {
    "type": "takeaway",
    "title": "Try one drop on leg extensions",
    "body": "Choose your second weight before you start. When the hard reps run out, move the pin and lift again."
  }
]$deck$::jsonb,
    $caption$Ever spent longer unloading plates than doing the drop set? That’s why I like a pin-loaded machine for this.

Pick your second weight before the first rep. If you have ten minutes left on leg day, the time you save is the whole point.$caption$)
), items AS (
  UPDATE public.community_series_items i
  SET data = jsonb_set(i.data, '{deck}', (i.data->'deck') || jsonb_build_object('slides', r.slides, 'caption', r.caption))
  FROM revisions r
  WHERE i.series = 'lesson' AND i.data->>'key' = r.key AND i.data->'deck'->>'src' = r.source_hash
    AND md5((i.data->'deck'->'slides')::text) = r.item_slides_hash
    AND md5(i.data->'deck'->>'caption') = r.caption_hash
  RETURNING i.id, r.post_id, r.source_hash, r.post_slides_hash, r.caption_hash, r.slides, r.caption
)
UPDATE public.community_posts p
SET series_data = jsonb_set(p.series_data, '{deck}', (p.series_data->'deck') || jsonb_build_object('slides', i.slides, 'caption', i.caption)),
    caption = i.caption, updated_at = now()
FROM items i
WHERE p.id = i.post_id AND p.series = 'lesson' AND p.series_item_id = i.id AND p.visibility = 'community' AND NOT p.story_only
  AND p.edited_at IS NULL AND p.archived_at IS NULL AND p.series_data->'deck'->>'src' = i.source_hash
  AND md5((p.series_data->'deck'->'slides')::text) = i.post_slides_hash AND md5(p.caption) = i.caption_hash
RETURNING p.id, p.series_data->>'key' AS key;

-- Replace the reviewed squat pilot in place. A changed caption, new media or archived post is a coach override.
UPDATE public.community_posts AS p
SET media_path = t.data->>'picture', media_thumb_path = NULL,
    media_width = 1024, media_height = 1536,
    caption = $caption$The easiest rep to fake on a chest-supported row is the last one.

Watch her chest against the pad. On your next back set, notice where your elbows finish on the first rep. When a later rep slows down, see if you can reach that same spot with your chest still planted.

If you have to peel off the pad to finish, log the last rep that matched the first. That’s the one to beat next back day.$caption$,
    series_data = p.series_data || jsonb_build_object(
      'insight_test_id', t.id, 'theme', t.data->>'theme', 'category', 'hypertrophy',
      'style', t.data->>'style', 'format', t.data->>'format', 'topic', t.data->>'topic'),
    updated_at = now()
FROM public.community_daily_visual_tests AS t
WHERE p.id = '42de771a-92dc-466e-9d39-af57b2625077'
  AND p.series = 'daily_visual' AND p.visibility = 'community' AND NOT p.story_only
  AND p.archived_at IS NULL AND p.edited_at IS NULL AND p.series_data->>'insight_test_id' = 'a6d9e228-0480-4eed-b516-035fb85ffdb7'
  AND md5(p.caption) = '49f1487137bed587df497506b23e3baf'
  AND p.media_path = p.author_user_id::text || '/post-pictures/daily-test-1795200718382.jpg'
  AND t.id = 'dfc38135-7333-40df-91eb-27a7f126be07'
  AND t.data->>'medium' = 'anime' AND t.data->>'passed' = 'true' AND t.data->>'pillar' = 'hypertrophy'
  AND t.data->>'picture' LIKE p.author_user_id::text || '/post-pictures/%'
  AND EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'community-media' AND o.name = t.data->>'picture')
  AND NOT EXISTS (SELECT 1 FROM public.community_posts other WHERE other.id <> p.id AND other.media_path = t.data->>'picture')
RETURNING p.id, p.media_path;
