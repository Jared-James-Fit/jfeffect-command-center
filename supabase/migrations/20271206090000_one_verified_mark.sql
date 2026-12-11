-- One identity mark in public: the verification check for the admin and the coach, nothing else.
--
-- Clients and virtual Crew accounts no longer carry a membership badge, a role label or a "virtual"
-- flag in anything a signed-in member can read: `community_author` (every person card in Crew) and
-- `community_badges` (League, Hall, chats) now say `badge: null` and `virtual: false` for everyone.
-- What an account IS stays internal and unchanged: `_membership_badge`, `virtual_accounts`,
-- `account_classifications`, the admin directory and the admin virtual-accounts page read the
-- tables themselves, and no role, permission or AI behaviour moves. `is_coach` is still the
-- community's own coach rule and is what draws the check.
--
-- The virtual accounts' bios are rewritten in a natural voice (only where an account still has the
-- bio it was created with, so an admin's own edit stays; empty bios get one from the pool).
-- Rollback: docs/rollback/2026-12-06-one-verified-mark-rollback.sql.

CREATE OR REPLACE FUNCTION public.community_author(_user_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH me AS (
    SELECT coalesce((SELECT cp0.same_person_as FROM public.community_profiles cp0 WHERE cp0.user_id = _user_id), _user_id) AS uid
  ),
  -- materialized: has_role runs on these one or two accounts, never on every profile
  accounts AS MATERIALIZED (
    SELECT me.uid AS user_id FROM me
    UNION
    SELECT cpl.user_id FROM public.community_profiles cpl JOIN me ON cpl.same_person_as = me.uid
  )
  SELECT jsonb_build_object(
    'user_id', me.uid,
    'is_coach', (staff.yes OR cp.title IS NOT NULL),
    'title', CASE WHEN staff.yes OR cp.title IS NOT NULL THEN coalesce(cp.title, 'Coach · JF Effect') END,
    'name', CASE
      WHEN cp.title IS NOT NULL THEN coalesce(nullif(btrim(c.full_name), ''), nullif(btrim(co.full_name), ''), nullif(btrim(p.full_name), ''), 'Coach')
      WHEN staff.yes THEN coalesce(nullif(btrim(co.first_name), ''), nullif(split_part(btrim(coalesce(co.full_name, p.full_name, '')), ' ', 1), ''), 'Coach')
      ELSE coalesce(nullif(btrim(c.preferred_name), ''), nullif(btrim(c.first_name), ''),
                    nullif(split_part(btrim(coalesce(c.full_name, p.full_name, '')), ' ', 1), ''), 'Athlete') END,
    'avatar_url', public.community_avatar(me.uid),
    'username', cp.username,
    'badge', NULL,
    'virtual', false)
  FROM me
  LEFT JOIN public.community_profiles cp ON cp.user_id = me.uid
  LEFT JOIN public.profiles p ON p.id = me.uid
  LEFT JOIN LATERAL (SELECT * FROM public.clients c1 WHERE c1.user_id = me.uid LIMIT 1) c ON true
  LEFT JOIN LATERAL (SELECT * FROM public.coaches c2 WHERE c2.user_id = me.uid LIMIT 1) co ON true
  LEFT JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM accounts a WHERE public.has_role(a.user_id, 'admin') OR public.has_role(a.user_id, 'coach')) AS yes) staff ON true
$function$;

CREATE OR REPLACE FUNCTION public.community_badges(_ids uuid[])
RETURNS TABLE (user_id uuid, badge text, is_virtual boolean, is_coach boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH ids AS (SELECT DISTINCT x AS id FROM unnest(coalesce(_ids, '{}'::uuid[])) x WHERE x IS NOT NULL LIMIT 200),
       resolved AS (
         SELECT i.id, coalesce((SELECT c.user_id FROM public.clients c WHERE c.id = i.id), i.id) AS uid FROM ids i
       ),
       staff AS MATERIALIZED (SELECT s FROM public.community_staff_people() s WHERE s IS NOT NULL)
  SELECT r.id,
         NULL::text,
         false,
         r.uid IN (SELECT s FROM staff)
    FROM resolved r
   WHERE (SELECT auth.uid()) IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.community_badges(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.community_badges(uuid[]) TO authenticated, service_role;

-- Virtual accounts' bios: natural, one each.
UPDATE public.community_profiles cp SET bio = 'Three years in and still chasing a squat that doesn''t feel like a fight. Coffee first, chalk second.'
 WHERE cp.username = 'maya.lifts' AND cp.bio = 'Squats first, questions later. Year three of lifting.'
   AND cp.user_id IN (SELECT va.user_id FROM public.virtual_accounts va);
UPDATE public.community_profiles cp SET bio = 'Early shift, gym by 6. Bench is stuck and sleep is the main suspect. Open to theories.'
 WHERE cp.username = 'theo.trains' AND cp.bio = 'Chasing a cleaner bench and better sleep.'
   AND cp.user_id IN (SELECT va.user_id FROM public.virtual_accounts va);
UPDATE public.community_profiles cp SET bio = 'Hip thrust PRs, long hill walks and getting better at cooking in bulk. Oatmeal is a lifestyle now.'
 WHERE cp.username = 'priya.strong' AND cp.bio = 'Hip thrusts, hill walks and a lot of oatmeal.'
   AND cp.user_id IN (SELECT va.user_id FROM public.virtual_accounts va);
UPDATE public.community_profiles cp SET bio = 'Ex-soccer, full-time deadlift convert. Local meets, loud playlists, zero patience for skipped warm-ups.'
 WHERE cp.username = 'diego.pulls' AND cp.bio = 'Deadlift day is the best day. Prove me wrong.'
   AND cp.user_id IN (SELECT va.user_id FROM public.virtual_accounts va);
UPDATE public.community_profiles cp SET bio = 'Back in the gym at 41 and stronger than I was at 30. Full body, three days, no drama.'
 WHERE cp.username = 'hannah.reps' AND cp.bio = 'Getting stronger at 41. One workout at a time.'
   AND cp.user_id IN (SELECT va.user_id FROM public.virtual_accounts va);
UPDATE public.community_profiles cp SET bio = 'Back day is my favourite day. Rows, pulldowns, more rows. Five days a week and I''m not mad about it.'
 WHERE cp.username = 'kofi.benches' AND cp.bio = 'Bench, rows, repeat. Slowly building a bigger back.'
   AND cp.user_id IN (SELECT va.user_id FROM public.virtual_accounts va);
UPDATE public.community_profiles cp SET bio = 'Year one. I write down every set because I don''t trust my memory. Questions welcome, advice gently.'
 WHERE cp.username = 'ellie.moves' AND cp.bio = 'First year lifting. Learning the big three.'
   AND cp.user_id IN (SELECT va.user_id FROM public.virtual_accounts va);
UPDATE public.community_profiles cp SET bio = 'Garage gym, two kids, one rack. Lifts happen between bedtime and the baby monitor going off.'
 WHERE cp.username = 'sam.at.home' AND cp.bio = 'Garage gym, two kids, no excuses. Most days.'
   AND cp.user_id IN (SELECT va.user_id FROM public.virtual_accounts va);
UPDATE public.community_profiles cp SET bio = 'Prepping for my first meet next year. Pause squats are humbling and I''m weirdly into it.'
 WHERE cp.username = 'aiyana.squats' AND cp.bio = 'Paused squats build character.'
   AND cp.user_id IN (SELECT va.user_id FROM public.virtual_accounts va);
UPDATE public.community_profiles cp SET bio = '58, lifting since my thirties. Warm-ups take longer than the work sets now and I''ve made peace with it.'
 WHERE cp.username = 'graham.masters' AND cp.bio = 'Masters lifter. Warm-ups take longer every year.'
   AND cp.user_id IN (SELECT va.user_id FROM public.virtual_accounts va);
UPDATE public.community_profiles cp SET bio = 'Six-day split, a food scale and a lot of patience. Side delts are the long game.'
 WHERE cp.username = 'lena.builds' AND cp.bio = 'Shoulders and patience. Mostly patience.'
   AND cp.user_id IN (SELECT va.user_id FROM public.virtual_accounts va);
UPDATE public.community_profiles cp SET bio = 'Six weeks in. Still sore, still showing up. Walks after work are doing more than I expected.'
 WHERE cp.username = 'jordan.newbie' AND cp.bio = 'Week six. Still sore. Still showing up.'
   AND cp.user_id IN (SELECT va.user_id FROM public.virtual_accounts va);

DO $bios$
DECLARE
  pool text[] := ARRAY[
    'Trying to out-deadlift last month''s me. So far it''s a tie.',
    'Lifts after the kids are asleep. Protein shakes are my love language.',
    'Rugby retired, barbell hired. Knees are filing a complaint.',
    'Home gym, one adjustable bench, a very patient dog.',
    'Slow progress is still progress. Writing that on the mirror.',
    'Lunch break lifter. Forty minutes, no phone, no mercy.',
    'Learning to love squats one ugly rep at a time.',
    'Strength first, aesthetics later. Maybe. We''ll see.',
    'Post-injury comeback. Slower than I''d like, smarter than before.',
    'Night shift nurse. Train when I can, sleep when I must.',
    'Chasing a bodyweight bench. Currently chasing it from a distance.',
    'Runner who found the barbell and never went back.',
    'Meal prep Sundays, leg day Mondays, regret Tuesdays.',
    'Deadlift for the back, hip thrusts for the vibes.',
    'New to the gym, not new to showing up. Small wins add up.',
    'Dad strength in progress. Dad jokes already maxed out.',
    'Powerlifting for fun, spreadsheets for fun-er.',
    'Eating enough is the hardest lift I do.',
    'Soccer on weekends, strength work on weekdays.',
    'Aiming for a pull-up set I''m not embarrassed by.',
    'Big on form videos and small on ego. Mostly.',
    'College athlete turned regular person who still lifts a lot.',
    'Hybrid training: some running, some lifting, lots of snacks.',
    'Winter is for building. Spring is for pretending I planned it.'
  ];
  r record;
  n int := 0;
BEGIN
  FOR r IN
    SELECT cp.user_id FROM public.community_profiles cp
      JOIN public.virtual_accounts va ON va.user_id = cp.user_id
     WHERE coalesce(btrim(cp.bio), '') = ''
     ORDER BY cp.user_id
  LOOP
    UPDATE public.community_profiles cp
       SET bio = (SELECT t.p FROM unnest(pool) WITH ORDINALITY AS t(p, i)
                   WHERE NOT EXISTS (SELECT 1 FROM public.community_profiles o
                                       JOIN public.virtual_accounts v ON v.user_id = o.user_id
                                      WHERE o.bio = t.p)
                   ORDER BY (t.i + n) % array_length(pool, 1) LIMIT 1)
     WHERE cp.user_id = r.user_id;
    n := n + 1;
  END LOOP;
END
$bios$;
