-- A Crew photo belongs to the verified person, not the login that uploaded it.
-- Storage still belongs to auth.uid(); only the existing admin-controlled link
-- can resolve a different community profile. Private account headshots and
-- staff/account photos are deliberately not touched.
SET lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.community_set_avatar(_path text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  v_main uuid;
  v_path text := nullif(btrim(coalesce(_path, '')), '');
  v_old text;
BEGIN
  IF uid IS NULL OR NOT public.can_view_community() THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  -- Never accept an identity or someone else's storage path from the client.
  v_main := public.community_main_account(uid);
  IF v_path IS NOT NULL AND (
       left(v_path, length(uid::text || '/community-')) <> uid::text || '/community-'
       OR v_path ~ '\.\.' OR char_length(v_path) > 300
       OR NOT EXISTS (
         SELECT 1 FROM storage.objects o
         WHERE o.bucket_id = 'avatars' AND o.name = v_path
       )
     ) THEN
    RAISE EXCEPTION 'Invalid or missing photo';
  END IF;

  -- Serialize writes to the same person's row, even from their two logins.
  INSERT INTO public.community_profiles (user_id, avatar_path, updated_at)
  VALUES (v_main, NULL, now()) ON CONFLICT (user_id) DO NOTHING;
  SELECT cp.avatar_path INTO v_old
    FROM public.community_profiles cp WHERE cp.user_id = v_main FOR UPDATE;
  UPDATE public.community_profiles
    SET avatar_path = v_path, updated_at = now()
    WHERE user_id = v_main;

  -- A different login may own the replaced image. Do not ask this login to
  -- delete it, and do not delete any path still referenced by another profile.
  RETURN jsonb_build_object(
    'previous', CASE WHEN v_old IS DISTINCT FROM v_path
      AND left(v_old, length(uid::text || '/community-')) = uid::text || '/community-'
      AND NOT EXISTS (SELECT 1 FROM public.community_profiles cp WHERE cp.avatar_path = v_old)
      THEN v_old ELSE NULL END,
    'canonical_user_id', v_main,
    'avatar_url', public.community_avatar(v_main)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.community_set_avatar(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.community_set_avatar(text) TO authenticated;
