DO $$
<<scenario>>
DECLARE
  admin_id uuid := gen_random_uuid();
  client_id uuid := gen_random_uuid();
  coach_id uuid := gen_random_uuid();
  staff_id uuid := gen_random_uuid();
  member_id uuid := gen_random_uuid();
  member_athlete_id uuid;
  user_id uuid := gen_random_uuid();
  other_user_id uuid := gen_random_uuid();
  finance_user_id uuid := gen_random_uuid();
  coach_user_id uuid := gen_random_uuid();
  invitation uuid := gen_random_uuid();
  failed boolean;
  result jsonb;
BEGIN
  IF has_function_privilege('authenticated', 'public.activate_prepared_account(text,uuid,uuid,uuid)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.prepare_account(text,jsonb,uuid)', 'EXECUTE')
    OR NOT has_function_privilege('service_role', 'public.prepare_account(text,jsonb,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'bad account function grants';
  END IF;

  result := public.prepare_account('client', jsonb_build_object('id', client_id, 'name', 'First Client',
    'email', 'Client@Example.com', 'phone', '(204) 555-0100', 'coachId', coach_id, 'callAccess', true), admin_id);
  IF result->>'existing' <> 'false' OR EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND (c.user_id IS NOT NULL OR c.onboarding ? 'key')) THEN
    RAISE EXCEPTION 'private creation started access';
  END IF;
  result := public.prepare_account('member', jsonb_build_object('id', gen_random_uuid(), 'name', 'Duplicate', 'phone', '+12045550100'), admin_id);
  IF result->>'kind' <> 'client' OR result->>'id' <> client_id::text OR result->>'existing' <> 'true' THEN
    RAISE EXCEPTION 'did not find existing cross-type account';
  END IF;

  PERFORM public.prepare_account('member', jsonb_build_object('id', member_id, 'name', 'Free Member', 'accountType', 'jf_member',
    'extraAccess', ARRAY['training'], 'excludedAccess', ARRAY['default']), admin_id);
  SELECT id INTO STRICT member_athlete_id FROM public.clients WHERE prepared_member_id = member_id;
  INSERT INTO public.training_assignments VALUES (member_athlete_id, 'Prepared training');
  IF EXISTS (SELECT 1 FROM public.app_members m WHERE m.id = member_id AND (m.email IS NOT NULL OR m.setup_token IS NOT NULL
    OR m.user_id IS NOT NULL OR m.stripe_subscription_id IS NOT NULL))
    OR NOT EXISTS (SELECT 1 FROM public.member_access ma WHERE ma.member_id = scenario.member_id AND access_level_key = 'training' AND active)
    OR EXISTS (SELECT 1 FROM public.member_access ma WHERE ma.member_id = scenario.member_id AND access_level_key = 'default' AND active) THEN
    RAISE EXCEPTION 'member defaults, private identity or access overrides were lost';
  END IF;

  PERFORM public.prepare_account('coach', jsonb_build_object('id', coach_id, 'name', 'Coach'), admin_id);
  PERFORM public.prepare_account('staff', jsonb_build_object('id', staff_id, 'name', 'Finance'), admin_id);
  IF EXISTS (SELECT 1 FROM public.coaches co WHERE co.id = coach_id AND (co.email IS NOT NULL OR co.user_id IS NOT NULL))
    OR EXISTS (SELECT 1 FROM public.staff_invites WHERE id = staff_id AND (email IS NOT NULL OR status <> 'draft' OR setup_token IS NOT NULL)) THEN
    RAISE EXCEPTION 'private coach or staff needs a login';
  END IF;

  INSERT INTO auth.users VALUES (user_id, 'client@example.com', now(), NULL, '{}');
  INSERT INTO public.user_roles VALUES (user_id, 'client');
  IF EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'legacy email match bypassed invitation';
  END IF;

  UPDATE public.clients SET onboarding = jsonb_build_object('key', invitation, 'expiresAt', now() + interval '1 day',
    'verificationEmail', 'client@example.com') WHERE id = client_id;
  PERFORM public.save_prepared_account_contact('client', client_id, (SELECT onboarding FROM public.clients WHERE id = client_id),
    'next@example.com', NULL, NULL, NULL);
  failed := false;
  BEGIN
    PERFORM public.activate_prepared_account('client', client_id, invitation, user_id);
  EXCEPTION WHEN OTHERS THEN
    failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'contact change did not revoke invitation'; END IF;

  UPDATE public.clients SET email = 'client@example.com' WHERE id = client_id;
  UPDATE public.clients SET onboarding = jsonb_build_object('key', invitation, 'expiresAt', now() + interval '1 day',
    'verificationEmail', 'client@example.com') WHERE id = client_id;
  PERFORM public.activate_prepared_account('client', client_id, invitation, user_id);
  IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = scenario.user_id
    AND c.assigned_coach_id = coach_id AND c.call_access_enabled AND c.status = 'Active') THEN
    RAISE EXCEPTION 'activation displaced prepared client details';
  END IF;

  INSERT INTO auth.users VALUES (other_user_id, 'member@example.com', now(), NULL, '{}');
  UPDATE public.app_members SET onboarding = jsonb_build_object('key', invitation, 'expiresAt', now() + interval '1 day',
    'verificationEmail', 'member@example.com') WHERE id = member_id;
  PERFORM public.activate_prepared_account('member', member_id, invitation, other_user_id);
  IF NOT EXISTS (SELECT 1 FROM public.clients c JOIN public.training_assignments t ON t.client_id = c.id
    WHERE c.id = member_athlete_id AND c.user_id = other_user_id AND c.status = 'Member')
    OR NOT EXISTS (SELECT 1 FROM public.app_members m WHERE m.id = member_id AND m.user_id = other_user_id
      AND m.subscription_status = 'Free' AND m.stripe_subscription_id IS NULL) THEN
    RAISE EXCEPTION 'member activation displaced prepared athlete, programs or billing state';
  END IF;

  INSERT INTO auth.users VALUES (finance_user_id, 'finance@example.com', now(), NULL,
    jsonb_build_object('prepared_account', staff_id, 'account_kind', 'staff'));
  UPDATE public.staff_invites SET onboarding = jsonb_build_object('key', invitation, 'expiresAt', now() + interval '1 day',
    'verificationEmail', 'finance@example.com') WHERE id = staff_id;
  PERFORM public.activate_prepared_account('staff', staff_id, invitation, finance_user_id);
  IF NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = finance_user_id AND r.role = 'finance')
    OR EXISTS (SELECT 1 FROM public.clients c WHERE c.user_id = finance_user_id)
    OR EXISTS (SELECT 1 FROM public.app_members m WHERE m.user_id = finance_user_id) THEN
    RAISE EXCEPTION 'staff account was given the wrong access';
  END IF;

  INSERT INTO auth.users VALUES (coach_user_id, 'coach@example.com', now(), NULL,
    jsonb_build_object('prepared_account', coach_id, 'account_kind', 'staff'));
  UPDATE public.coaches SET status = 'Suspended',
    onboarding = jsonb_build_object('key', invitation, 'expiresAt', now() + interval '1 day',
    'verificationEmail', 'coach@example.com') WHERE id = coach_id;
  failed := false;
  BEGIN
    PERFORM public.activate_prepared_account('coach', coach_id, invitation, coach_user_id);
  EXCEPTION WHEN OTHERS THEN
    failed := true;
  END;
  IF NOT failed OR EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = coach_user_id) THEN
    RAISE EXCEPTION 'suspension did not prevent coach activation';
  END IF;
END
$$;
