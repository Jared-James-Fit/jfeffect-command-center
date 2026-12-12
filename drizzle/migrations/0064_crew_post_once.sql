-- Crew posts land once (Dec 12 2026, reliability audit).
--
-- community_create_post took no id from the phone, so a post whose answer was
-- lost on a bad connection (it landed, the phone never heard) was posted again
-- when the person tapped Share again: two copies in the feed. Now the phone
-- makes the post's id once per post (_client_id) and sends the same one on
-- every try. A try whose post already exists returns it ('existing': true)
-- instead of posting it again, including two tries racing each other. Only the
-- poster's own post is ever returned; an id that belongs to anyone else's post
-- fails as before.
--
-- Everything else is the function as it stood (20261212090000_story_shares_activity).
-- The 5-argument version is replaced (never two to pick from); calls without
-- _client_id (an app not yet updated) work exactly as before.
SET lock_timeout = '5s';
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.community_create_post(text, jsonb, text, boolean, uuid);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.community_create_post(_caption text DEFAULT NULL::text, _media jsonb DEFAULT NULL::jsonb, _visibility text DEFAULT 'community'::text, _story boolean DEFAULT false, _shared_post_id uuid DEFAULT NULL, _client_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  uid uuid := auth.uid();
  v_author uuid;
  v_client uuid;
  v_cap text := nullif(btrim(coalesce(_caption, '')), '');
  v_media jsonb;
  v_id uuid;
  v_why text;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  -- Sent again (the first try's answer was lost): it's already posted.
  IF _client_id IS NOT NULL THEN
    SELECT p.id INTO v_id FROM public.community_posts p
     WHERE p.id = _client_id AND p.author_user_id = public.community_main_account(uid);
    IF v_id IS NOT NULL THEN RETURN jsonb_build_object('id', v_id, 'existing', true); END IF;
  END IF;
  IF _visibility NOT IN ('community', 'followers', 'close_friends', 'coach', 'private') THEN RAISE EXCEPTION 'Invalid visibility'; END IF;
  IF _visibility IN ('community', 'followers', 'close_friends') AND NOT public.can_view_community() THEN
    RAISE EXCEPTION 'Community is not available on this account' USING ERRCODE = '42501';
  END IF;
  IF v_cap IS NOT NULL AND char_length(v_cap) > 1200 THEN RAISE EXCEPTION 'Keep it to 1200 characters'; END IF;
  v_media := public.community_clean_media(_media, uid);
  IF v_cap IS NULL AND jsonb_array_length(v_media) = 0 THEN RAISE EXCEPTION 'Add a photo or write something'; END IF;
  IF coalesce(_story, false) AND jsonb_array_length(v_media) = 0 THEN RAISE EXCEPTION 'A story needs a photo or a clip'; END IF;
  IF coalesce(_story, false) AND _visibility NOT IN ('community', 'followers', 'close_friends') THEN
    RAISE EXCEPTION 'A story is for the crew or Close friends';
  END IF;
  IF _shared_post_id IS NOT NULL THEN
    IF NOT coalesce(_story, false) THEN RAISE EXCEPTION 'A post is shared to your story'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.community_posts p
                    WHERE p.id = _shared_post_id AND public.community_post_visible(p.visibility, p.author_user_id, p.client_id)
                      AND (public.community_is_staff(uid) OR p.author_user_id NOT IN (SELECT public.community_blocked_authors()))) THEN
      RAISE EXCEPTION 'Post not found';
    END IF;
    v_why := public.community_share_refusal(_shared_post_id, uid);
    IF v_why IS NOT NULL THEN RAISE EXCEPTION '%', v_why; END IF;
  END IF;
  v_author := public.community_main_account(uid);
  SELECT c.id INTO v_client FROM public.clients c WHERE c.user_id = v_author LIMIT 1;
  IF v_client IS NULL AND NOT public.community_is_coach(uid) THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF (SELECT count(*) FROM public.community_posts p WHERE p.author_user_id = v_author AND p.kind = 'note' AND p.created_at > now() - interval '1 day') >= 25 THEN
    RAISE EXCEPTION 'That''s a lot of posts today. Try again tomorrow.';
  END IF;
  BEGIN
    INSERT INTO public.community_posts (id, author_user_id, client_id, kind, visibility, caption, story_only, shared_post_id)
    VALUES (coalesce(_client_id, gen_random_uuid()), v_author, v_client, 'note', _visibility, v_cap, coalesce(_story, false), _shared_post_id)
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    -- two sends of the same post at once (a double tap): the other one made it
    IF _client_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.community_posts p WHERE p.id = _client_id AND p.author_user_id = v_author) THEN
      RETURN jsonb_build_object('id', _client_id, 'existing', true);
    END IF;
    RAISE;
  END;
  IF jsonb_array_length(v_media) > 0 THEN PERFORM public.community_apply_media(v_id, v_media); END IF;
  RETURN jsonb_build_object('id', v_id);
END;
$$;

--> statement-breakpoint
REVOKE ALL ON FUNCTION public.community_create_post(text, jsonb, text, boolean, uuid, uuid) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.community_create_post(text, jsonb, text, boolean, uuid, uuid) TO authenticated, service_role;
