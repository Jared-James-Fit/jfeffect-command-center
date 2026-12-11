-- Run on a migrated test database. All three accounts and their chat roll back.
BEGIN;
DO $$
DECLARE
  athlete uuid := gen_random_uuid();
  staff uuid := gen_random_uuid();
  recipient uuid := gen_random_uuid();
  result jsonb;
  thread_id uuid;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at)
    SELECT uid, uid || '@personal-dm.test', now() FROM unnest(ARRAY[athlete, staff, recipient]) AS f(uid);
  INSERT INTO public.clients (user_id, full_name, first_name, service_tier, status) VALUES
    (athlete, 'Personal Athlete', 'Personal', 'self_serve', 'Active'),
    (staff, 'Staff Login', 'Staff', 'self_serve', 'Active'),
    (recipient, 'Recipient Athlete', 'Recipient', 'self_serve', 'Active');
  INSERT INTO public.user_roles (user_id, role) VALUES (staff, 'admin') ON CONFLICT DO NOTHING;
  INSERT INTO public.community_profiles (user_id, same_person_as) VALUES (staff, athlete)
    ON CONFLICT (user_id) DO UPDATE SET same_person_as = EXCLUDED.same_person_as;
  IF (public.community_author(athlete)->>'is_coach')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Fixture is missing the shared coach badge';
  END IF;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', athlete, 'role', 'authenticated')::text, true);
  result := public.chat_direct_start(recipient, 'First personal request');
  thread_id := (result->>'group_id')::uuid;
  IF thread_id IS NULL OR result->>'status' IS DISTINCT FROM 'request' OR NOT EXISTS (
    SELECT 1 FROM public.group_messages
      WHERE id = (result->>'message_id')::uuid AND group_id = thread_id AND sender_id = athlete AND sender_role = 'member'
  ) THEN RAISE EXCEPTION 'The athlete login did not send a personal request'; END IF;
  IF (public.chat_direct_start(recipient, 'Second')->>'group_id')::uuid IS DISTINCT FROM thread_id THEN
    RAISE EXCEPTION 'The second send did not reuse the original request';
  END IF;
  PERFORM public.chat_direct_start(recipient, 'Third');
  BEGIN
    PERFORM public.chat_direct_start(recipient, 'Fourth');
    RAISE EXCEPTION 'Exceeded the pending request cap' USING ERRCODE = 'XX000';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'request_limit' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.chat_direct_start(staff, 'My alternate login');
    RAISE EXCEPTION 'Opened a chat with a linked self' USING ERRCODE = 'XX000';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Pick someone to message' THEN RAISE; END IF;
  END;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', staff, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.chat_direct_start(recipient, 'Staff route');
    RAISE EXCEPTION 'Staff login sent through the community request route' USING ERRCODE = 'XX000';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Message clients from your inbox' THEN RAISE; END IF;
  END;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', recipient, 'role', 'authenticated')::text, true);
  IF NOT (public.chat_direct_threads() @> jsonb_build_array(jsonb_build_object('group_id', thread_id, 'incoming', true))) THEN
    RAISE EXCEPTION 'The recipient cannot find the request';
  END IF;
  PERFORM public.chat_direct_respond(thread_id, 'accept');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', athlete, 'role', 'authenticated')::text, true);
  result := public.chat_direct_start(recipient, 'After acceptance');
  IF (result->>'group_id')::uuid IS DISTINCT FROM thread_id OR result->>'status' IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Acceptance did not continue the same personal chat';
  END IF;
END $$;
ROLLBACK;
