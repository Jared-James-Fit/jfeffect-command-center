-- An admin can initiate a private DM by login even before an athlete record exists.
-- Keep these checks local to staff DMs: Crew eligibility and community requests stay separate.
CREATE OR REPLACE FUNCTION public.chat_staff_recipient_ok(_uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = _uid AND u.confirmed_at IS NOT NULL AND u.deleted_at IS NULL
      AND NOT coalesce(u.is_anonymous, false)
      AND (u.banned_until IS NULL OR u.banned_until <= now())
  )
  AND NOT public.is_virtual_account(_uid)
  AND NOT EXISTS (
    SELECT 1 FROM public.account_deletions d WHERE d.user_id = _uid AND d.status = 'pending'
  )
  AND (
    (public.chat_community_ok(_uid) AND NOT EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.user_id = _uid AND c.status IN ('Deactivated', 'Deleted', 'Inactive')
    ))
    OR (NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.user_id = _uid)
        AND NOT EXISTS (
          SELECT 1 FROM public.app_members m WHERE m.user_id = _uid
            AND m.status IN ('Archived', 'Cancelled', 'Deactivated')
        ))
  )
$$;
REVOKE ALL ON FUNCTION public.chat_staff_recipient_ok(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.chat_can_see(_group_id uuid, _uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT _uid IS NOT NULL AND coalesce((
    SELECT CASE g.kind
      WHEN 'direct' THEN public.is_group_member(g.id, _uid)
           AND (public.chat_community_ok(_uid) OR public.is_coach_or_admin(_uid)
                OR (g.direct_status = 'active' AND g.created_by <> _uid
                    AND public.has_role(g.created_by, 'admin'::public.app_role)
                    AND NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.user_id = _uid)
                    AND public.chat_staff_recipient_ok(_uid)))
           AND NOT EXISTS (SELECT 1 FROM public.chat_direct_closed x WHERE x.group_id = g.id AND x.user_id = _uid)
      WHEN 'crew' THEN public.chat_community_ok(_uid) AND public.chat_crew_status(g.id, _uid) IS NOT NULL
      ELSE public.user_is_active(_uid)
           AND (public.is_coach_or_admin(_uid) OR public.is_group_member(g.id, _uid)) END
      FROM public.chat_groups g WHERE g.id = _group_id), false)
$$;

-- Start an ordinary private chat only on Send, from an authorized staff login.
-- No coach assignment, no support ticket, and no bypass of blocks.
CREATE OR REPLACE FUNCTION public.chat_staff_direct_start(_client_id uuid, _body text, _user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  uid uuid := auth.uid();
  peer uuid := _user_id;
  v_key text;
  v_body text := btrim(coalesce(_body, ''));
  g public.chat_groups;
  v_msg uuid;
BEGIN
  IF uid IS NULL OR NOT public.is_coach_or_admin(uid) OR NOT (
    public.has_role(uid, 'admin'::public.app_role)
    OR (_user_id IS NULL AND public.is_assigned_coach_for_client(_client_id))
  ) THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF _user_id IS NULL THEN
    SELECT c.user_id INTO peer FROM public.clients c WHERE c.id = _client_id;
  END IF;
  IF peer IS NULL OR peer = uid OR NOT public.chat_staff_recipient_ok(peer)
      OR (_user_id IS NULL AND NOT public.chat_community_ok(peer)) THEN
    RAISE EXCEPTION 'This account cannot receive messages right now';
  END IF;
  IF char_length(v_body) NOT BETWEEN 1 AND 2000 THEN RAISE EXCEPTION 'Write a message of up to 2,000 characters'; END IF;
  IF EXISTS (SELECT 1 FROM public.chat_user_blocks b WHERE
    (b.user_id = uid AND b.blocked_user_id = peer) OR (b.user_id = peer AND b.blocked_user_id = uid)) THEN
    RAISE EXCEPTION 'This conversation is unavailable';
  END IF;
  v_key := least(uid::text, peer::text) || ':' || greatest(uid::text, peer::text);
  INSERT INTO public.chat_groups (name, kind, direct_key, direct_status, requested_by, created_by, accepted_at)
    VALUES ('Direct message', 'direct', v_key, 'active', uid, uid, now())
    ON CONFLICT (direct_key) WHERE direct_key IS NOT NULL DO NOTHING;
  SELECT * INTO g FROM public.chat_groups WHERE direct_key = v_key FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.chat_direct_closed x WHERE x.group_id = g.id) THEN
    RAISE EXCEPTION 'This conversation is unavailable';
  END IF;
  INSERT INTO public.chat_group_members (group_id, user_id, role, added_by)
    VALUES (g.id, uid, 'member', uid), (g.id, peer, 'member', uid)
    ON CONFLICT (group_id, user_id) DO NOTHING;
  -- A prior request sent by the recipient can be accepted by replying.
  -- Do not change the recipient's pending request from this staff login.
  IF g.direct_status = 'request' AND g.requested_by = uid THEN
    RAISE EXCEPTION 'This conversation is awaiting a reply';
  END IF;
  INSERT INTO public.group_messages (group_id, sender_id, sender_role, body, attachments)
    VALUES (g.id, uid, 'member', v_body, '[]'::jsonb) RETURNING id INTO v_msg;
  SELECT * INTO g FROM public.chat_groups WHERE id = g.id;
  RETURN jsonb_build_object('route', 'direct', 'group_id', g.id, 'message_id', v_msg, 'status', g.direct_status);
END;
$$;
REVOKE ALL ON FUNCTION public.chat_staff_direct_start(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_staff_direct_start(uuid, text, uuid) TO authenticated;

-- Keep the client-scoped API available to existing web and native builds.
CREATE OR REPLACE FUNCTION public.chat_staff_direct_start(_client_id uuid, _body text)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path TO 'public' AS $$
  SELECT public.chat_staff_direct_start(_client_id, _body, NULL::uuid)
$$;
REVOKE ALL ON FUNCTION public.chat_staff_direct_start(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_staff_direct_start(uuid, text) TO authenticated;
