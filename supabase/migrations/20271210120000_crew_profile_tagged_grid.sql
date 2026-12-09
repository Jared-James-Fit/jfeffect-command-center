-- Separate profile authorship from caption tags without moving/deleting any posts.
-- The existing feed still powers the story rail; only its profile-author
-- predicate changes. Tagged has its own cursor and original-post permissions.
CREATE OR REPLACE FUNCTION public.community_tagged_feed(
  _limit integer DEFAULT 12, _before_at timestamptz DEFAULT NULL,
  _before_id uuid DEFAULT NULL, _author_user_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  uid uuid := auth.uid();
  target uuid := public.community_main_account(_author_user_id);
  staff boolean := public.community_is_staff(auth.uid());
  lim integer := least(greatest(coalesce(_limit, 12), 1), 30);
  result jsonb;
BEGIN
  IF uid IS NULL OR NOT public.can_view_community() THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF target IS NULL OR NOT public.community_can_see_account(target)
     OR (NOT staff AND target IN (SELECT public.community_blocked_authors())) THEN
    RETURN jsonb_build_object('posts', '[]'::jsonb, 'has_more', false);
  END IF;
  WITH blocked AS (SELECT public.community_blocked_authors() AS id),
  page AS (
    SELECT p.id, p.created_at AS at
      FROM public.community_posts p
     WHERE EXISTS (
       SELECT 1 FROM public.community_post_mentions m
        WHERE m.post_id = p.id AND m.user_id = target AND m.removed_at IS NULL
     )
       AND public.community_main_account(p.author_user_id) <> target
       AND p.archived_at IS NULL
       AND NOT coalesce(p.story_only, false)
       AND NOT public.community_is_workout_card(p.id)
       AND public.community_post_visible(p.visibility, p.author_user_id, p.client_id)
       AND public.community_can_see_account(p.author_user_id)
       AND (staff OR p.author_user_id NOT IN (SELECT id FROM blocked))
       AND NOT EXISTS (SELECT 1 FROM public.community_reports rr
                        WHERE rr.reporter_id = uid AND rr.target_kind = 'post' AND rr.target_id = p.id)
       AND (_before_at IS NULL OR (p.created_at, p.id)
             < (_before_at, coalesce(_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT lim + 1
  ), numbered AS (
    SELECT page.*, row_number() OVER (ORDER BY at DESC, id DESC) AS rn FROM page
  )
  SELECT jsonb_build_object('posts', coalesce((
      SELECT jsonb_agg(public.community_post_json(n.id, uid)
              || jsonb_build_object('feed_at', n.at) ORDER BY n.rn)
        FROM numbered n WHERE n.rn <= lim
    ), '[]'::jsonb), 'has_more', (SELECT count(*) FROM page) > lim) INTO result;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.community_tagged_feed(integer,timestamptz,uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.community_tagged_feed(integer,timestamptz,uuid,uuid) TO authenticated;

-- Patch only the current definitions' profile predicates and fixed POV dispatch.
-- Fail rather than replacing unrelated visibility or staff authorization logic.
DO $patch$
DECLARE
  def text;
  old text;
  new text;
BEGIN
  def := pg_get_functiondef('public.community_feed(integer,timestamptz,uuid,uuid)'::regprocedure);
  old := $old$AND (_author_user_id IS NULL OR p.author_user_id = _author_user_id
            OR _author_user_id = ANY (public.community_post_collab_ids(p.id)))$old$;
  new := $new$AND (_author_user_id IS NULL OR p.author_user_id = _author_user_id)$new$;
  IF position(new IN def) = 0 THEN
    IF array_length(string_to_array(def, old), 1) <> 2 THEN
      RAISE EXCEPTION 'community_feed profile predicate changed; inspect before applying';
    END IF;
    EXECUTE replace(def, old, new);
  END IF;

  def := pg_get_functiondef('public.community_profile(uuid)'::regprocedure);
  old := $old$WHERE (p.author_user_id = _user_id OR _user_id = ANY (public.community_post_collab_ids(p.id)))$old$;
  new := $new$WHERE p.author_user_id = _user_id
                 AND NOT v_blocked AND public.community_can_see_account(v_them)
                 AND NOT public.community_is_workout_card(p.id)
                 AND NOT EXISTS (SELECT 1 FROM public.community_reports rr
                    WHERE rr.reporter_id = uid AND rr.target_kind = 'post' AND rr.target_id = p.id)$new$;
  IF position(new IN def) = 0 THEN
    IF array_length(string_to_array(def, old), 1) <> 2 THEN
      RAISE EXCEPTION 'community_profile count predicate changed; inspect before applying';
    END IF;
    EXECUTE replace(def, old, new);
  END IF;

  def := pg_get_functiondef('public.admin_pov_crew_read(uuid,text,jsonb)'::regprocedure);
  old := $old$_read NOT IN ('feed', 'ranked'$old$;
  new := $new$_read NOT IN ('feed', 'tagged', 'ranked'$new$;
  IF position(new IN def) = 0 THEN
    IF array_length(string_to_array(def, old), 1) <> 2 THEN
      RAISE EXCEPTION 'POV read allowlist changed; inspect before applying';
    END IF;
    def := replace(def, old, new);
  END IF;
  old := $old$    WHEN 'ranked' THEN$old$;
  new := $new$    WHEN 'tagged' THEN
      v_result := public.community_tagged_feed(
        coalesce((_args->>'_limit')::integer, 12),
        (_args->>'_before_at')::timestamptz, (_args->>'_before_id')::uuid,
        (_args->>'_author_user_id')::uuid);
    WHEN 'ranked' THEN$new$;
  IF position(new IN def) = 0 THEN
    IF array_length(string_to_array(def, old), 1) <> 2 THEN
      RAISE EXCEPTION 'POV read dispatch changed; inspect before applying';
    END IF;
    def := replace(def, old, new);
  END IF;
  EXECUTE def;
END;
$patch$;
