-- Run against a migrated database. All fixture accounts and messages roll back.
BEGIN;
DO $$
DECLARE
  admin_id uuid := gen_random_uuid();
  coach_id uuid := gen_random_uuid();
  peer_id uuid := gen_random_uuid();
  member_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  unconfirmed_id uuid := gen_random_uuid();
  archived_id uuid := gen_random_uuid();
  member_client_id uuid;
  thread_id uuid;
  result jsonb;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at)
    SELECT uid, uid || '@account-dm.test', now()
    FROM unnest(ARRAY[admin_id, coach_id, peer_id, member_id, other_id, archived_id]) AS fixture(uid);
  INSERT INTO auth.users (id, email) VALUES (unconfirmed_id, unconfirmed_id || '@account-dm.test');
  INSERT INTO public.user_roles (user_id, role)
    VALUES (admin_id, 'admin'), (coach_id, 'coach') ON CONFLICT DO NOTHING;
  INSERT INTO public.clients (user_id, full_name, first_name, service_tier, status)
    VALUES (member_id, 'DM Member', 'Member', 'self_serve', 'Active')
    RETURNING id INTO member_client_id;
  INSERT INTO public.clients (user_id, full_name, first_name, status, archived)
    VALUES (archived_id, 'DM Archived', 'Archived', 'Archived', true);

  IF has_function_privilege('anon', 'public.chat_staff_direct_start(uuid,text,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Anonymous callers can invoke staff sends';
  END IF;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  result := public.chat_staff_direct_start(NULL, 'Account directory verification', peer_id);
  thread_id := (result->>'group_id')::uuid;
  IF result->>'status' IS DISTINCT FROM 'active' OR thread_id IS NULL THEN
    RAISE EXCEPTION 'A registered login without an athlete record did not receive an active DM';
  END IF;
  result := public.chat_staff_direct_start(NULL, 'Same direct chat', peer_id);
  IF (result->>'group_id')::uuid IS DISTINCT FROM thread_id THEN
    RAISE EXCEPTION 'Sending again did not reuse the direct chat';
  END IF;
  IF public.chat_staff_direct_start(member_client_id, 'Linked member message')->>'status' IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'The existing client-ID workflow failed';
  END IF;

  BEGIN
    PERFORM public.chat_staff_direct_start(NULL, 'Unconfirmed recipient', unconfirmed_id);
    RAISE EXCEPTION 'An unconfirmed login received a message' USING ERRCODE = 'XX000';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    PERFORM public.chat_staff_direct_start(NULL, 'Archived recipient', archived_id);
    RAISE EXCEPTION 'An archived login received a message' USING ERRCODE = 'XX000';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', coach_id, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.chat_staff_direct_start(NULL, 'Coach login targeting', peer_id);
    RAISE EXCEPTION 'A coach could use the admin-only route';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.chat_staff_direct_start(member_client_id, 'Unassigned coach');
    RAISE EXCEPTION 'A coach could message an unassigned client through the staff route';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF public.chat_can_see(thread_id, coach_id) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Nonparticipant staff can see the direct chat';
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', other_id, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.chat_staff_direct_start(NULL, 'Regular account targeting', peer_id);
    RAISE EXCEPTION 'A nonstaff account could use the admin-only route';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.group_messages WHERE group_id = thread_id) THEN
    RAISE EXCEPTION 'A nonparticipant could read the thread';
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', peer_id, 'role', 'authenticated')::text, true);
  IF NOT (public.chat_direct_threads() @> jsonb_build_array(jsonb_build_object('group_id', thread_id))) THEN
    RAISE EXCEPTION 'The recipient cannot find the conversation in their inbox';
  END IF;
  IF (SELECT count(*) FROM public.group_messages WHERE group_id = thread_id) <> 2 THEN
    RAISE EXCEPTION 'The recipient cannot read the messages';
  END IF;
  INSERT INTO public.group_messages (group_id, sender_id, sender_role, body, attachments)
    VALUES (thread_id, peer_id, 'member', 'Recipient reply', '[]'::jsonb);
  PERFORM public.chat_direct_respond(thread_id, 'block');

  PERFORM set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.chat_staff_direct_start(NULL, 'Blocked recipient', peer_id);
    RAISE EXCEPTION 'A blocked send succeeded' USING ERRCODE = 'XX000';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
END;
$$;
ROLLBACK;
