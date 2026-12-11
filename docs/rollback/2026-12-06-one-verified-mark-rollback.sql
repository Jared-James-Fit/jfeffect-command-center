-- Rollback of 20271206090000_one_verified_mark.sql: puts the badge and virtual flags back on the person card.
-- (Bios aren't restored; the old ones are in STARTER_BIOS.)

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
    'badge', CASE WHEN staff.yes OR cp.title IS NOT NULL THEN NULL ELSE public._membership_badge(me.uid) END,
    'virtual', EXISTS (SELECT 1 FROM public.virtual_accounts va WHERE va.user_id = me.uid))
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
         CASE WHEN r.uid IN (SELECT s FROM staff) THEN NULL
              ELSE public._membership_badge(public.community_main_account(r.uid)) END,
         EXISTS (SELECT 1 FROM public.virtual_accounts v WHERE v.user_id = r.uid),
         r.uid IN (SELECT s FROM staff)
    FROM resolved r
   WHERE (SELECT auth.uid()) IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.community_badges(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.community_badges(uuid[]) TO authenticated, service_role;
