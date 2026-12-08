-- Share a verified person's messaging identity, without sharing staff roles.
CREATE OR REPLACE FUNCTION public.linked_messaging_peer_for(_actor uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN _actor=p.user_id THEN p.same_person_as ELSE p.user_id END
  FROM public.community_profiles p
  JOIN auth.users staff ON staff.id=p.user_id
  JOIN auth.users personal ON personal.id=p.same_person_as
  WHERE _actor IN (p.user_id,p.same_person_as)
    AND p.user_id <> p.same_person_as
    AND ((
      p.user_id='0076110b-cd9c-4459-9ac4-42df8bee5ca5'::uuid
      AND p.same_person_as='3d502a48-303a-48cd-97d6-fad7ca5cc7e3'::uuid
      AND public.has_role(p.user_id,'admin'::public.app_role)
    ) OR (
      public.has_role(p.user_id,'coach'::public.app_role)
      AND NOT public.has_role(p.user_id,'admin'::public.app_role)
      AND EXISTS(SELECT 1 FROM public.coaches co WHERE co.user_id=p.user_id AND co.status='Active' AND co.archived=false)
      AND NOT public.community_is_staff(p.same_person_as)
      AND NOT public.is_coach_or_admin(p.same_person_as)
      AND EXISTS(SELECT 1 FROM public.clients c WHERE c.user_id=p.same_person_as AND coalesce(c.archived,false)=false AND coalesce(c.portal_access_disabled,false)=false AND coalesce(c.status,'') NOT IN ('Archived','Inactive','Deactivated'))
    ))
    AND public.user_is_active(p.same_person_as)
    AND NOT EXISTS(SELECT 1 FROM public.community_profiles q WHERE (q.user_id=p.same_person_as AND q.same_person_as IS NOT NULL) OR (q.same_person_as IN (p.user_id,p.same_person_as) AND q.user_id<>p.user_id))
    AND NOT EXISTS(SELECT 1 FROM public.account_deletions d WHERE d.status='pending' AND (d.user_id IN (p.user_id,p.same_person_as) OR EXISTS(SELECT 1 FROM public.clients c WHERE c.id=d.client_id AND c.user_id IN (p.user_id,p.same_person_as))))
    AND staff.confirmed_at IS NOT NULL AND personal.confirmed_at IS NOT NULL
    AND staff.deleted_at IS NULL AND personal.deleted_at IS NULL
    AND NOT coalesce(staff.is_anonymous,false) AND NOT coalesce(personal.is_anonymous,false)
    AND coalesce(staff.banned_until,'-infinity'::timestamptz)<=now()
    AND coalesce(personal.banned_until,'-infinity'::timestamptz)<=now()
$$;
REVOKE ALL ON FUNCTION public.linked_messaging_peer_for(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.linked_messaging_peer_for(uuid) TO service_role;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.linked_messaging_preference_peer()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.linked_messaging_peer_for(auth.uid())
  WHERE auth.uid() IS NOT NULL AND public.caller_mfa_ok(auth.uid())
$$;
REVOKE ALL ON FUNCTION public.linked_messaging_preference_peer() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.linked_messaging_preference_peer() TO authenticated;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.linked_coaching_work_staff(_personal uuid,_staff uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(public.linked_messaging_peer_for(_personal)=_staff,false)
    AND EXISTS (SELECT 1 FROM public.community_profiles p WHERE p.user_id=_staff AND p.same_person_as=_personal)
    AND public.has_role(_staff,'coach'::public.app_role)
    AND NOT public.has_role(_staff,'admin'::public.app_role)
    AND EXISTS (SELECT 1 FROM public.coaches co WHERE co.user_id=_staff AND co.archived=false AND co.status='Active')
$$;
REVOKE ALL ON FUNCTION public.linked_coaching_work_staff(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.linked_coaching_work_staff(uuid,uuid) TO service_role;
--> statement-breakpoint
-- Match the coach's current coached_client_ids RLS (assignment or time-limited handling),
-- but never include the coach's own linked personal conversation.
CREATE OR REPLACE FUNCTION public.linked_coaching_work_clients(_personal uuid,_staff uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id FROM public.clients c
  WHERE public.linked_coaching_work_staff(_personal,_staff)
    AND coalesce(c.archived,false)=false
    AND c.user_id IS DISTINCT FROM _personal AND c.user_id IS DISTINCT FROM _staff
    AND (
      EXISTS (SELECT 1 FROM public.coaches co WHERE co.id=c.assigned_coach_id AND co.user_id=_staff AND co.archived=false AND co.status='Active')
      OR EXISTS (SELECT 1 FROM public.competition_handling h JOIN public.coaches co ON co.user_id=h.handler_user_id WHERE h.client_id=c.id AND h.handler_user_id=_staff AND co.archived=false AND co.status='Active' AND h.status<>'cancelled' AND (h.access_starts_on IS NULL OR h.access_starts_on<=(now() AT TIME ZONE 'UTC')::date+1) AND (h.access_ends_on IS NULL OR h.access_ends_on>=(now() AT TIME ZONE 'UTC')::date-1))
    )
$$;
REVOKE ALL ON FUNCTION public.linked_coaching_work_clients(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.linked_coaching_work_clients(uuid,uuid) TO service_role;
--> statement-breakpoint
-- Existing one-person links are administrator-only; prevent races from
-- attaching a second staff login to a personal identity.
CREATE UNIQUE INDEX IF NOT EXISTS community_profiles_one_staff_personal_link
ON public.community_profiles(same_person_as) WHERE same_person_as IS NOT NULL;
--> statement-breakpoint
-- A linked athlete may display the coach's public badge. That does not make
-- the athlete's signed-in personal session a staff session.
CREATE OR REPLACE FUNCTION public.linked_personal_social_login(_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $linked_personal$
  SELECT coalesce(EXISTS (
    SELECT 1 FROM public.community_profiles p
    WHERE p.same_person_as=_actor AND p.user_id=public.linked_messaging_peer_for(_actor)
      AND NOT public.community_is_staff(_actor) AND NOT public.is_coach_or_admin(_actor)
  ),false)
$linked_personal$;
REVOKE ALL ON FUNCTION public.linked_personal_social_login(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.linked_personal_social_login(uuid) TO service_role;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.chat_crew_add_invites(_group_id uuid, _by uuid, _users uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  u uuid;
  m public.chat_group_members;
  v_count int;
  v_out jsonb := '[]'::jsonb;
BEGIN
  PERFORM set_config('app.chat_rpc', 'on', true);
  FOR u IN SELECT DISTINCT x FROM unnest(coalesce(_users, '{}'::uuid[])) x LOOP
    CONTINUE WHEN u IS NULL OR u = _by OR NOT public.chat_community_ok(u)
             OR (coalesce((public.community_author(u)->>'is_coach')::boolean, false) AND NOT public.linked_personal_social_login(u));
    SELECT count(*) INTO v_count FROM public.chat_group_members gm
     WHERE gm.group_id = _group_id
       AND (gm.status = 'joined' OR gm.invited_at > now() - make_interval(days => public.chat_crew_invite_days()));
    EXIT WHEN v_count >= public.chat_crew_cap();
    SELECT * INTO m FROM public.chat_group_members WHERE group_id = _group_id AND user_id = u;
    IF FOUND THEN
      CONTINUE WHEN m.status = 'joined' OR m.invited_at > now() - make_interval(days => public.chat_crew_invite_days());
      UPDATE public.chat_group_members SET invited_by = _by, invited_at = now() WHERE group_id = _group_id AND user_id = u;
    ELSE
      INSERT INTO public.chat_group_members (group_id, user_id, role, status, invited_by, invited_at, added_by)
      VALUES (_group_id, u, 'member', 'invited', _by, now(), _by);
    END IF;
    IF public.chat_has_blocked(u, _by) THEN
      INSERT INTO public.chat_direct_closed (group_id, user_id, reason) VALUES (_group_id, u, 'declined')
      ON CONFLICT (group_id, user_id) DO NOTHING;
    END IF;
    v_out := v_out || to_jsonb(u);
  END LOOP;
  RETURN v_out;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.chat_direct_start(_user_id uuid, _body text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  IF (coalesce((public.community_author(_user_id)->>'is_coach')::boolean, false) AND NOT public.linked_personal_social_login(_user_id)) THEN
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
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.crew_create(_name text, _invite uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid uuid := auth.uid();
  v_name text := nullif(btrim(coalesce(_name, '')), '');
  g public.chat_groups;
  v_inv jsonb;
BEGIN
  IF NOT public.chat_community_ok(uid) OR (coalesce((public.community_author(uid)->>'is_coach')::boolean, false) AND NOT public.linked_personal_social_login(uid)) THEN
    RAISE EXCEPTION 'Group chats here are for members' USING ERRCODE = '42501';
  END IF;
  IF v_name IS NOT NULL AND char_length(v_name) > 60 THEN RAISE EXCEPTION 'Keep the name under 60 characters'; END IF;
  IF coalesce(array_length(_invite, 1), 0) = 0 THEN RAISE EXCEPTION 'Pick at least one person'; END IF;

  INSERT INTO public.chat_groups (name, kind, created_by, permission_mode)
  VALUES (coalesce(v_name, 'Group chat'), 'crew', uid, 'everyone')
  RETURNING * INTO g;
  PERFORM set_config('app.chat_rpc', 'on', true);
  INSERT INTO public.chat_group_members (group_id, user_id, role, status, joined_at, added_by)
  VALUES (g.id, uid, 'member', 'joined', now(), uid);
  v_inv := public.chat_crew_add_invites(g.id, uid, _invite);
  IF jsonb_array_length(v_inv) = 0 THEN RAISE EXCEPTION 'None of them can be added'; END IF;

  IF v_name IS NULL THEN
    UPDATE public.chat_groups SET name = left(
      (SELECT string_agg(s.n, ', ' ORDER BY s.o) FROM (
         SELECT public.community_author(uid)->>'name' AS n, 0::bigint AS o
         UNION ALL
         SELECT public.community_author(x.v::uuid)->>'name', x.o
           FROM jsonb_array_elements_text(v_inv) WITH ORDINALITY x(v, o) WHERE x.o <= 2) s)
      || CASE WHEN jsonb_array_length(v_inv) > 2 THEN ' +' || (jsonb_array_length(v_inv) - 2) ELSE '' END, 60)
     WHERE id = g.id;
  END IF;
  RETURN jsonb_build_object('group_id', g.id, 'invited', v_inv);
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.crew_respond(_group_id uuid, _action text, _reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  uid uuid := auth.uid();
  g public.chat_groups;
  v_st text;
  v_report uuid;
  v_people int;
  v_inviter uuid;
BEGIN
  SELECT * INTO g FROM public.chat_groups WHERE id = _group_id AND kind = 'crew' FOR UPDATE;
  v_st := public.chat_crew_status(_group_id, uid);
  IF g.id IS NULL OR uid IS NULL OR v_st IS NULL THEN RAISE EXCEPTION 'Chat not found'; END IF;
  PERFORM set_config('app.chat_rpc', 'on', true);

  IF _action = 'join' THEN
    IF v_st = 'invited' THEN
      UPDATE public.chat_group_members SET status = 'joined', joined_at = now(), last_read_at = now()
       WHERE group_id = g.id AND user_id = uid;
      DELETE FROM public.chat_request_reads WHERE group_id = g.id AND user_id = uid;
    END IF;
    RETURN jsonb_build_object('ok', true, 'status', 'joined');
  END IF;

  IF _action = 'decline' THEN
    IF v_st <> 'invited' THEN RAISE EXCEPTION 'There''s no invite to decline'; END IF;
    INSERT INTO public.chat_direct_closed (group_id, user_id, reason) VALUES (g.id, uid, 'declined')
    ON CONFLICT (group_id, user_id) DO NOTHING;
    RETURN jsonb_build_object('ok', true);
  END IF;

  IF _action = 'block' THEN
    IF v_st <> 'invited' THEN RAISE EXCEPTION 'There''s no invite to decline'; END IF;
    SELECT m.invited_by INTO v_inviter FROM public.chat_group_members m WHERE m.group_id = g.id AND m.user_id = uid;
    INSERT INTO public.chat_direct_closed (group_id, user_id, reason) VALUES (g.id, uid, 'declined')
    ON CONFLICT (group_id, user_id) DO NOTHING;
    IF v_inviter IS NOT NULL AND v_inviter <> uid
       AND NOT (coalesce((public.community_author(v_inviter)->>'is_coach')::boolean, false) AND NOT public.linked_personal_social_login(v_inviter)) THEN
      PERFORM public.chat_set_person_block(uid, v_inviter, true);
    END IF;
    RETURN jsonb_build_object('ok', true);
  END IF;

  IF _action = 'leave' THEN
    IF v_st <> 'joined' THEN RAISE EXCEPTION 'You''re not in this chat'; END IF;
    PERFORM public.chat_crew_drop_member(g.id, uid);
    RETURN jsonb_build_object('ok', true);
  END IF;

  IF _action = 'report' THEN
    SELECT count(*) INTO v_people FROM public.chat_group_members WHERE group_id = g.id AND status = 'joined';
    v_report := public.chat_file_report(g.id, uid, NULL, _reason,
      'the group chat “' || g.name || '” (' || v_people || CASE WHEN v_people = 1 THEN ' person' ELSE ' people' END || ')'
      || CASE WHEN v_st = 'joined' THEN ' and left it' ELSE ' they were invited to' END);
    INSERT INTO public.chat_direct_closed (group_id, user_id, reason) VALUES (g.id, uid, 'blocked')
    ON CONFLICT (group_id, user_id) DO UPDATE SET reason = 'blocked', created_at = now();
    IF v_st = 'joined' THEN PERFORM public.chat_crew_drop_member(g.id, uid); END IF;
    RETURN jsonb_build_object('ok', true, 'report_id', v_report);
  END IF;

  RAISE EXCEPTION 'Unknown action';
END;
$function$;
--> statement-breakpoint
NOTIFY pgrst,'reload schema';
