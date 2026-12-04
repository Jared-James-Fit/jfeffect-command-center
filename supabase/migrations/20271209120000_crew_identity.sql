-- One full name for social display and a stable handle on the existing main account.
-- Keep the previous short name solely for resolving legacy, text-only mentions.
CREATE OR REPLACE FUNCTION public.community_format_name(_first text, _last text, _full text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT string_agg(
    CASE WHEN word = lower(word) OR word = upper(word) THEN initcap(word) ELSE word END,
    ' ' ORDER BY position
  )
  FROM (
    SELECT btrim(regexp_replace(value, '\s+', ' ', 'g')) AS n
    FROM unnest(ARRAY[
      CASE WHEN nullif(btrim(_first), '') IS NOT NULL AND nullif(btrim(_last), '') IS NOT NULL
           THEN _first || ' ' || _last END,
      _full, _first, _last
    ]) WITH ORDINALITY AS names(value, priority)
    WHERE nullif(btrim(regexp_replace(value, '\s+', ' ', 'g')), '') IS NOT NULL
      AND position('@' IN value) = 0
    ORDER BY priority
    LIMIT 1
  ) name
  CROSS JOIN LATERAL regexp_split_to_table(name.n, ' ') WITH ORDINALITY AS words(word, position)
$$;
REVOKE ALL ON FUNCTION public.community_format_name(text, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.community_author_record(_user_id uuid)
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
    'name', coalesce(
      public.community_format_name(c.first_name, c.last_name, c.full_name),
      public.community_format_name(co.first_name, co.last_name, co.full_name),
      public.community_format_name(NULL, NULL, p.full_name),
      CASE WHEN staff.yes OR cp.title IS NOT NULL THEN 'Coach' ELSE 'Athlete' END),
    'legacy_name', CASE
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
REVOKE ALL ON FUNCTION public.community_author_record(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.community_author(_user_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.community_author_record(_user_id) - 'legacy_name'
$$;

CREATE OR REPLACE FUNCTION public.community_member_directory(_legacy boolean)
 RETURNS TABLE(user_id uuid, name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT m.user_id, public.community_author_record(m.user_id)->>(CASE WHEN _legacy THEN 'legacy_name' ELSE 'name' END)
    FROM (SELECT DISTINCT x.user_id FROM (
            SELECT c.user_id FROM public.clients c
             WHERE c.user_id IS NOT NULL AND coalesce(c.archived, false) = false AND c.archived_at IS NULL
               AND coalesce(c.status, '') <> 'Archived' AND coalesce(c.portal_access_disabled, false) = false
            UNION ALL
            SELECT ur.user_id FROM public.user_roles ur WHERE ur.role IN ('admin', 'coach')) x) m
   WHERE NOT EXISTS (SELECT 1 FROM public.community_profiles l WHERE l.user_id = m.user_id AND l.same_person_as IS NOT NULL)
     AND NOT public.is_test_login(m.user_id)
$function$;
REVOKE ALL ON FUNCTION public.community_member_directory(boolean) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.community_member_directory()
RETURNS TABLE(user_id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.user_id, d.name FROM public.community_member_directory(true) d
$$;

CREATE OR REPLACE FUNCTION public.community_findable_people(_viewer uuid)
RETURNS TABLE (user_id uuid, name text, username text, connected boolean, suggestable boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.user_id, d.name, cp.username::text,
         (EXISTS (SELECT 1 FROM public.community_follows f WHERE f.follower_id = _viewer AND f.followee_id = d.user_id)
          OR EXISTS (SELECT 1 FROM public.community_follows f WHERE f.follower_id = d.user_id AND f.followee_id = _viewer)
          OR EXISTS (SELECT 1 FROM public.community_follow_requests r WHERE r.requester_id = _viewer AND r.target_id = d.user_id)) AS connected,
         (coalesce(cp.discoverable, true) OR public.community_is_coach(d.user_id)) AS suggestable
    FROM public.community_member_directory(false) d
    LEFT JOIN public.community_profiles cp ON cp.user_id = d.user_id
   WHERE d.user_id <> _viewer
     AND public.community_main_account(d.user_id) <> _viewer
     AND NOT public.chat_has_blocked(_viewer, d.user_id)
     AND NOT public.chat_has_blocked(d.user_id, _viewer)
$$;

CREATE OR REPLACE FUNCTION public.community_people_search(_q text, _limit integer DEFAULT 20)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me uuid := public.community_main_account(auth.uid());
  v_q text := left(lower(btrim(regexp_replace(regexp_replace(coalesce(_q, ''), '^\s*@+', ''), '\s+', ' ', 'g'))), 120);
BEGIN
  IF auth.uid() IS NULL OR NOT public.can_view_community() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF v_q = '' THEN RETURN '[]'::jsonb; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(public.community_person_json(x.user_id, v_me) ORDER BY x.rank, x.following DESC, x.followers DESC, x.lname)
      FROM (
        SELECT p.user_id, lower(coalesce(p.name, '')) AS lname,
               CASE WHEN p.username = v_q THEN 0
                    WHEN lower(p.name) = v_q THEN 1
                    WHEN starts_with(coalesce(p.username, ''), v_q) THEN 2
                    WHEN starts_with(lower(coalesce(p.name, '')), v_q) THEN 3
                    WHEN position(' ' || v_q IN ' ' || lower(coalesce(p.name, ''))) > 0 THEN 4
                    ELSE 5 END AS rank,
               EXISTS (SELECT 1 FROM public.community_follows f WHERE f.follower_id = v_me AND f.followee_id = p.user_id) AS following,
               (SELECT count(*) FROM public.community_follows f WHERE f.followee_id = p.user_id) AS followers
          FROM public.community_findable_people(v_me) p
         WHERE (p.suggestable OR p.connected)
           AND (position(v_q IN lower(coalesce(p.username, ''))) > 0
                OR position(v_q IN lower(coalesce(p.name, ''))) > 0)
         ORDER BY 3, 4 DESC, 5 DESC, 2
         LIMIT greatest(1, least(coalesce(_limit, 20), 50))
      ) x), '[]'::jsonb);
END;
$$;

-- A legacy alias still resolves to its original person if it happens to look like
-- a new handle. Assigned handles always win when reading mentions.
CREATE OR REPLACE FUNCTION public.community_ensure_username(_user_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_main uuid := public.community_main_account(_user_id);
  v_have text;
  v_base text;
  v_try text;
  v_constraint text;
  v_suffix text;
  n bigint := 1;
BEGIN
  IF v_main IS NULL THEN RETURN NULL; END IF;
  SELECT cp.username INTO v_have FROM public.community_profiles cp WHERE cp.user_id = v_main;
  IF v_have IS NOT NULL THEN RETURN v_have; END IF;

  v_base := public.community_username_base(public.community_author(v_main)->>'name');
  IF char_length(v_base) < 3 OR v_base LIKE 'jfeffect%' THEN
    v_base := 'athlete' || v_base;
  END IF;
  LOOP
    v_suffix := CASE WHEN n = 1 THEN '' ELSE n::text END;
    v_try := left(v_base, 24 - length(v_suffix)) || v_suffix;
    IF NOT public.community_username_reserved(v_try)
       AND NOT EXISTS (SELECT 1 FROM public.community_profiles cp WHERE cp.username = v_try)
       AND NOT EXISTS (
         SELECT 1 FROM public.community_member_directory() d
         WHERE d.user_id <> v_main AND lower(btrim(d.name)) = v_try
       ) THEN
      BEGIN
        INSERT INTO public.community_profiles (user_id, username) VALUES (v_main, v_try)
        ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username
          WHERE public.community_profiles.username IS NULL;
        SELECT cp.username INTO v_have FROM public.community_profiles cp WHERE cp.user_id = v_main;
        RETURN v_have;
      EXCEPTION WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
        IF v_constraint <> 'community_profiles_username_key' THEN RAISE; END IF;
        -- A concurrent account took this handle. Its unique index entry wins.
      END;
    END IF;
    n := n + 1;
  END LOOP;
END;
$$;

-- Cover up to 24 characters before a collision suffix requires truncation.
CREATE OR REPLACE FUNCTION public.community_username_base(_name text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT left(regexp_replace(lower(translate(coalesce(_name, ''),
           'ÀÁÂÃÄÅàáâãäåÈÉÊËèéêëÌÍÎÏìíîïÒÓÔÕÖØòóôõöøÙÚÛÜùúûüÑñÇçÝýÿ',
           'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOOooooooUUUUuuuuNnCcYyy')), '[^a-z0-9]+', '', 'g'), 24)
$$;

-- The existing client and staff-role triggers use the revised allocator.
DO $$
DECLARE member record;
BEGIN
  FOR member IN
    SELECT d.user_id
    FROM public.community_member_directory() d
    LEFT JOIN public.community_profiles cp ON cp.user_id = d.user_id
    WHERE cp.username IS NULL
    ORDER BY d.user_id
  LOOP
    PERFORM public.community_ensure_username(member.user_id);
  END LOOP;
END
$$;

-- Retain the current bodies, ACLs and ranking logic of these RPCs. Change
-- only their display projections, and fail if a deployed definition differs.
-- Ranks still use the original tie-break order, including its old name key.
DO $identity$
DECLARE
  change record;
  definition text;
  previous_name constant text := $old$coalesce(nullif(trim(trim(coalesce(c.first_name, '')) || ' ' || left(trim(coalesce(c.last_name, '')), 1)), ''),
        split_part(coalesce(c.full_name, 'Athlete'), ' ', 1))$old$;
  hall_name constant text := $new$coalesce(
        CASE WHEN c.user_id IS NOT NULL AND coalesce(c.archived, false) = false AND c.archived_at IS NULL
                   AND coalesce(c.status, '') NOT IN ('Archived', 'Deactivated', 'Deleted')
                   AND coalesce(c.portal_access_disabled, false) = false
             THEN public.community_format_name(c.first_name, c.last_name, c.full_name) END,
        %s)$new$;
BEGIN
  FOR change IN
    SELECT * FROM (VALUES
      ('public.community_comment_json(public.community_comments,uuid,uuid,boolean,boolean)'::regprocedure,
        $old$THEN public.community_author(c.reply_to_user_id)->>'name' END,$old$,
        $new$THEN public.community_author(c.reply_to_user_id)->>'name' END,
    'reply_to_username', CASE WHEN c.reply_to_user_id IS NOT NULL
                              AND public.community_main_account(c.reply_to_user_id) <> public.community_main_account(c.author_user_id)
                             THEN public.community_author(c.reply_to_user_id)->>'username' END,$new$),
      ('public.get_group_member_profiles(uuid)'::regprocedure,
        $old$COALESCE(p.full_name, c.full_name, co.full_name, 'Member') AS full_name$old$,
        $new$coalesce(public.community_format_name(c.first_name, c.last_name, c.full_name),
                  public.community_format_name(co.first_name, co.last_name, co.full_name),
                  public.community_format_name(NULL, NULL, p.full_name), 'Member') AS full_name$new$),
      ('public.admin_pov_crew_read(uuid,text,jsonb)'::regprocedure,
        $old$public.community_people_search(left(coalesce(_args->>'_q',''),40),20)$old$,
        $new$public.community_people_search(coalesce(_args->>'_q',''),20)$new$),
      ('public.league_month_scores(date,timestamptz)'::regprocedure,
        'select s.client_id, s.user_id, s.display_name, s.avatar_url, s.qualified,',
        $new$select s.client_id, s.user_id,
  coalesce((SELECT public.community_format_name(c.first_name, c.last_name, c.full_name)
              FROM public.clients c WHERE c.id = s.client_id AND c.user_id = s.user_id), s.display_name),
  s.avatar_url, s.qualified,$new$),
      ('public.league_week_audience_rows(date,text)'::regprocedure,
        's.user_id, s.display_name, s.avatar_url, s.qualified,',
        $new$s.user_id,
    coalesce((SELECT public.community_format_name(c.first_name, c.last_name, c.full_name)
                FROM public.clients c WHERE c.id = s.client_id AND c.user_id = s.user_id), s.display_name),
    s.avatar_url, s.qualified,$new$),
      ('public.get_athlete_public_profile(uuid)'::regprocedure,
        $old$coalesce(nullif(trim(coalesce(c.first_name,'') || ' ' || left(coalesce(c.last_name,''),1)), ''), split_part(coalesce(c.full_name,'Athlete'),' ',1))$old$,
        $new$coalesce(CASE WHEN c.user_id IS NOT NULL THEN public.community_format_name(c.first_name, c.last_name, c.full_name) END,
      coalesce(nullif(trim(coalesce(c.first_name,'') || ' ' || left(coalesce(c.last_name,''),1)), ''), split_part(coalesce(c.full_name,'Athlete'),' ',1)))$new$),
      ('public.get_strength_board_all(uuid,text)'::regprocedure,
        replace(previous_name, chr(10) || '        split_part', chr(10) || '          split_part'),
        format(hall_name, replace(previous_name, chr(10) || '        split_part', chr(10) || '          split_part'))),
      ('public.get_strength_board_roster(uuid,text)'::regprocedure, previous_name, format(hall_name, previous_name)),
      ('public.get_strength_board_meets(uuid,text)'::regprocedure,
        $old$coalesce(nullif(regexp_replace(trim(coalesce(c.full_name, trim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')))), '\s+', ' ', 'g'), ''),
        a.athlete_name)$old$,
        'coalesce(public.community_format_name(c.first_name, c.last_name, c.full_name), a.athlete_name)')
    ) AS changes(signature, before_sql, after_sql)
  LOOP
    definition := pg_get_functiondef(change.signature);
    IF position(change.after_sql IN definition) > 0 THEN CONTINUE; END IF;
    IF array_length(string_to_array(definition, change.before_sql), 1) <> 2 THEN
      RAISE EXCEPTION 'Unexpected identity projection in %', change.signature;
    END IF;
    EXECUTE replace(definition, change.before_sql, change.after_sql);
  END LOOP;
END
$identity$;
