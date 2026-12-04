ALTER TABLE public.chat_thread_prefs
  ADD COLUMN inbox text CHECK (inbox IN ('Work', 'Personal'));

-- Only the two verified logins associated by the existing administrator-
-- managed link share inbox preferences. Never resolve this by name or email.
CREATE FUNCTION public.linked_messaging_preference_peer()
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH owner_pair AS (
    SELECT '0076110b-cd9c-4459-9ac4-42df8bee5ca5'::uuid AS staff,
           '3d502a48-303a-48cd-97d6-fad7ca5cc7e3'::uuid AS personal
  )
  SELECT CASE WHEN auth.uid() = pair.staff THEN pair.personal ELSE pair.staff END
  FROM owner_pair pair
  JOIN public.community_profiles p ON p.user_id = pair.staff AND p.same_person_as = pair.personal
  JOIN auth.users staff ON staff.id = pair.staff
  JOIN auth.users personal ON personal.id = pair.personal
  WHERE auth.uid() IN (pair.staff, pair.personal)
    AND public.has_role(pair.staff, 'admin'::public.app_role)
    AND public.caller_mfa_ok(auth.uid())
    AND public.user_is_active(pair.personal)
    AND NOT EXISTS (
      SELECT 1 FROM public.account_deletions d
      WHERE d.user_id IN (pair.staff, pair.personal) AND d.status = 'pending'
    )
    AND staff.confirmed_at IS NOT NULL AND personal.confirmed_at IS NOT NULL
    AND staff.deleted_at IS NULL AND personal.deleted_at IS NULL
    AND NOT coalesce(staff.is_anonymous, false) AND NOT coalesce(personal.is_anonymous, false)
    AND coalesce(staff.banned_until, '-infinity'::timestamptz) <= now()
    AND coalesce(personal.banned_until, '-infinity'::timestamptz) <= now();
$$;
REVOKE ALL ON FUNCTION public.linked_messaging_preference_peer() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.linked_messaging_preference_peer() TO authenticated;

-- The fixed own-coach and own-support rows refer to different conversations
-- for the two accounts. Actual thread IDs and staff conversation keys can share.
CREATE POLICY chat_thread_prefs_verified_peer_read ON public.chat_thread_prefs
  FOR SELECT TO authenticated
  USING (
    thread_key ~ '^((client|support|contact):)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND user_id = (SELECT public.linked_messaging_preference_peer())
  );

CREATE FUNCTION public.save_messaging_thread_prefs(_changes jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := auth.uid();
  peer uuid := public.linked_messaging_preference_peer();
  owner_id uuid;
  change jsonb;
  patch jsonb;
  key text;
  current_pref public.chat_thread_prefs%ROWTYPE;
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(_changes) IS DISTINCT FROM 'array' OR jsonb_array_length(_changes) > 250 THEN
    RAISE EXCEPTION 'Invalid chat preferences';
  END IF;
  -- An account-global lock serializes changes from either linked login and
  -- the existing pin cap across devices. Order UUIDs to avoid lock inversion.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'messaging-prefs:' || least(actor, coalesce(peer, actor))::text, 0));
  FOR change IN SELECT value FROM jsonb_array_elements(_changes) LOOP
    key := change->>'key';
    patch := change->'patch';
    IF key IS NULL OR length(key) NOT BETWEEN 1 AND 64
      OR jsonb_typeof(patch) IS DISTINCT FROM 'object'
      OR (patch ? 'muted' AND jsonb_typeof(patch->'muted') IS DISTINCT FROM 'boolean')
      OR EXISTS (SELECT 1 FROM jsonb_object_keys(patch) k
        WHERE k NOT IN ('inbox', 'pinned_at', 'muted', 'hidden_at', 'unread_at')) THEN
      RAISE EXCEPTION 'Invalid chat preferences';
    END IF;
    SELECT p.* INTO current_pref FROM public.chat_thread_prefs p
      WHERE p.thread_key = key AND (
        p.user_id = actor OR
        (p.user_id = peer AND key ~ '^((client|support|contact):)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
      ORDER BY p.updated_at DESC, p.user_id LIMIT 1;

    FOR owner_id IN
      SELECT actor UNION ALL
      SELECT peer WHERE peer IS NOT NULL AND key ~ '^((client|support|contact):)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    LOOP
      INSERT INTO public.chat_thread_prefs (user_id, thread_key, inbox, pinned_at, muted, hidden_at, unread_at, updated_at)
      VALUES (owner_id, key,
        CASE WHEN patch ? 'inbox' THEN patch->>'inbox' ELSE current_pref.inbox END,
        CASE WHEN patch ? 'pinned_at' THEN (patch->>'pinned_at')::timestamptz ELSE current_pref.pinned_at END,
        CASE WHEN patch ? 'muted' THEN (patch->>'muted')::boolean ELSE coalesce(current_pref.muted, false) END,
        CASE WHEN patch ? 'hidden_at' THEN (patch->>'hidden_at')::timestamptz ELSE current_pref.hidden_at END,
        CASE WHEN patch ? 'unread_at' THEN (patch->>'unread_at')::timestamptz ELSE current_pref.unread_at END,
        now())
      ON CONFLICT (user_id, thread_key) DO UPDATE SET
        inbox = excluded.inbox, pinned_at = excluded.pinned_at, muted = excluded.muted,
        hidden_at = excluded.hidden_at, unread_at = excluded.unread_at, updated_at = excluded.updated_at;
    END LOOP;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.save_messaging_thread_prefs(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_messaging_thread_prefs(jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
