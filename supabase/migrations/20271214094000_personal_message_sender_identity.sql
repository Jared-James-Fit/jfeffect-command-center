-- A linked athlete login can have a coach badge on its public Crew profile.
-- Route the sender by the signed-in login and keep the athlete as the sender.
CREATE OR REPLACE FUNCTION public.chat_direct_start(_user_id uuid, _body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid();
  v_body text := btrim(coalesce(_body, ''));
  g public.chat_groups;
  v_msg uuid;
BEGIN
  IF uid IS NULL OR NOT public.can_view_community() OR NOT public.chat_community_ok(uid) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF _user_id IS NULL OR public.community_main_account(_user_id) = public.community_main_account(uid) THEN
    RAISE EXCEPTION 'Pick someone to message';
  END IF;
  IF v_body = '' THEN RAISE EXCEPTION 'Write a message first'; END IF;
  IF char_length(v_body) > 2000 THEN RAISE EXCEPTION 'That message is too long'; END IF;
  IF public.community_is_staff(uid) THEN
    RAISE EXCEPTION 'Message clients from your inbox';
  END IF;
  IF coalesce((public.community_author(_user_id)->>'is_coach')::boolean, false) THEN
    RAISE EXCEPTION 'Message your coach in your coach chat';
  END IF;
  IF NOT public.chat_community_ok(_user_id) THEN RAISE EXCEPTION 'They can''t get messages right now'; END IF;

  g := public.chat_direct_open(uid, _user_id);
  INSERT INTO public.group_messages (group_id, sender_id, sender_role, body, attachments)
  VALUES (g.id, uid, 'member', v_body, '[]'::jsonb)
  RETURNING id INTO v_msg;

  SELECT * INTO g FROM public.chat_groups WHERE id = g.id;
  RETURN jsonb_build_object('route', 'direct', 'group_id', g.id, 'message_id', v_msg, 'status', g.direct_status);
END;
$$;
REVOKE ALL ON FUNCTION public.chat_direct_start(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_direct_start(uuid, text) TO authenticated;
