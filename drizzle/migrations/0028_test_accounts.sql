-- Test accounts (docs/COACHING_PLATFORM_BUILD.md): fully set-up accounts the
-- platform admin operates (Operate as) to test anything, kept apart from real
-- members (0025's isolation). The 12 AI-created virtual accounts become test
-- accounts; the "AI-created" mark stays only in the admin's Test accounts list.
SET lock_timeout = '5s';

-- The "Virtual" label is for a virtual account not yet converted (its own experience shows no label).
DO $$
DECLARE f text; d text;
BEGIN
  FOREACH f IN ARRAY ARRAY['community_author', 'community_badges', '_membership_badge', 'is_virtual_account'] LOOP
    FOR d IN SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.proname = f LOOP
      IF d !~ 'converted_at IS NULL' THEN
        EXECUTE regexp_replace(d, '(virtual_accounts (v|va) WHERE (v|va)\.user_id = [a-z_.]+)', '\1 AND \3.converted_at IS NULL', 'g');
      END IF;
    END LOOP;
  END LOOP;
END $$;

/**
 * (internal) Finish a test account's setup with synthetic data, as the server
 * (the clients guards let trusted server work through): a member gets the
 * member records the free join makes; a client a coaching record with their
 * coach; everyone a confirmed unit, training days, Goals & Setup (clients) and
 * two weeks of weigh-ins. Coaches and team owners get their coach row from
 * the caller. Idempotent.
 */
CREATE OR REPLACE FUNCTION public._test_account_seed(_uid uuid, _kind text, _coach uuid DEFAULT NULL, _origin text DEFAULT 'admin', _org uuid DEFAULT NULL, _by uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  u record;
  v_name text;
  v_first text;
  v_last text;
  v_days text[];
  v_member uuid;
  v_client uuid;
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_seed int;
  i int;
BEGIN
  SELECT id, email, raw_user_meta_data INTO u FROM auth.users WHERE id = _uid;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such login' USING ERRCODE = '22023'; END IF;
  IF _kind NOT IN ('client', 'member', 'coach', 'team_owner') THEN RAISE EXCEPTION 'Unknown kind' USING ERRCODE = '22023'; END IF;
  SELECT coalesce(nullif(btrim(v.first_name || ' ' || coalesce(v.last_name, '')), ''), u.raw_user_meta_data ->> 'full_name', split_part(u.email, '@', 1)),
         v.first_name, v.last_name
    INTO v_name, v_first, v_last
    FROM (SELECT 1) x LEFT JOIN public.virtual_accounts v ON v.user_id = _uid;
  v_first := coalesce(v_first, split_part(v_name, ' ', 1));
  v_last := coalesce(v_last, nullif(btrim(substr(v_name, length(split_part(v_name, ' ', 1)) + 1)), ''));
  v_seed := abs(hashtext(_uid::text));
  v_days := CASE v_seed % 3 WHEN 0 THEN ARRAY['Monday', 'Wednesday', 'Friday']
                            WHEN 1 THEN ARRAY['Monday', 'Tuesday', 'Thursday', 'Saturday']
                            ELSE ARRAY['Tuesday', 'Thursday', 'Saturday'] END;

  -- a usable login: confirmed, never switched off (only Operate as reaches it: its address takes no mail)
  UPDATE auth.users SET banned_until = NULL, email_confirmed_at = coalesce(email_confirmed_at, now()) WHERE id = _uid;

  INSERT INTO public.test_accounts (user_id, kind, origin, org_id, created_by)
  VALUES (_uid, _kind, coalesce(_origin, 'admin'), _org, _by)
  ON CONFLICT (user_id) DO UPDATE SET kind = EXCLUDED.kind, org_id = coalesce(EXCLUDED.org_id, test_accounts.org_id), archived_at = NULL;
  INSERT INTO public.account_classifications (user_id, class, note, set_by, set_at)
  VALUES (_uid, 'test', CASE WHEN _origin = 'ai' THEN 'Converted from an AI-created virtual account' ELSE 'Test account' END, _by, now())
  ON CONFLICT (user_id) DO UPDATE SET class = 'test', set_at = now();
  UPDATE public.virtual_accounts SET converted_at = coalesce(converted_at, now()), active = false, likes_enabled = false WHERE user_id = _uid;

  IF _kind IN ('coach', 'team_owner') THEN
    UPDATE public.test_accounts SET seeded_at = now() WHERE user_id = _uid;
    RETURN jsonb_build_object('status', 'ok', 'kind', _kind);
  END IF;

  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  SELECT c.id INTO v_client FROM public.clients c WHERE c.user_id = _uid;
  IF _kind = 'member' AND v_client IS NULL THEN
    SELECT m.id INTO v_member FROM public.app_members m WHERE m.user_id = _uid;
    IF v_member IS NULL THEN
      INSERT INTO public.app_members (user_id, email, full_name, account_type, status, subscription_status, goals, training_background, committed_training_days)
      VALUES (_uid, lower(u.email), v_name, 'jf_member', 'Active', 'Free',
              (ARRAY['Get stronger', 'General fitness', 'Athletic performance'])[1 + v_seed % 3],
              (ARRAY['Lifting for about a year', 'New to structured training', 'Training for 3+ years'])[1 + v_seed % 3], v_days)
      RETURNING id INTO v_member;
    END IF;
    PERFORM public.apply_default_member_access(v_member);
    v_client := public.ensure_member_client(v_member);
  ELSIF _kind = 'client' AND v_client IS NULL THEN
    INSERT INTO public.clients (user_id, full_name, first_name, last_name, email, service_tier, status, assigned_coach_id, timezone)
    VALUES (_uid, v_name, v_first, v_last, lower(u.email), 'coaching', 'Active', _coach, 'America/Winnipeg')
    RETURNING id INTO v_client;
  ELSIF _kind = 'client' AND _coach IS NOT NULL THEN
    UPDATE public.clients SET assigned_coach_id = _coach WHERE id = v_client AND assigned_coach_id IS DISTINCT FROM _coach;
  END IF;
  IF v_client IS NOT NULL THEN
    UPDATE public.clients
       SET committed_training_days = coalesce(committed_training_days, v_days),
           preferred_weight_unit = coalesce(preferred_weight_unit, 'lb'),
           weight_unit_confirmed_at = coalesce(weight_unit_confirmed_at, now()),
           timezone = coalesce(timezone, 'America/Winnipeg')
     WHERE id = v_client;
    IF _kind = 'client' AND NOT EXISTS (SELECT 1 FROM public.client_goals_setup g WHERE g.client_id = v_client) THEN
      INSERT INTO public.client_goals_setup (client_id, available_weekdays, training_styles, equipment, equipment_by_location,
                                             food_restrictions_has, nutrition_challenges, injuries_has)
      VALUES (v_client, v_days, '{}', '{}', '{}'::jsonb, false, '{}', false);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.progress_bodyweight b WHERE b.user_id = _uid) THEN
      FOR i IN 0..13 LOOP
        INSERT INTO public.progress_bodyweight (user_id, logged_date, weight_value, weight_unit)
        VALUES (_uid, current_date - i, round((150 + (v_seed % 60) + (i * 0.15) + ((v_seed + i) % 5) * 0.3)::numeric, 1), 'lb')
        ON CONFLICT DO NOTHING;
      END LOOP;
    END IF;
  END IF;
  PERFORM set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  PERFORM set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  UPDATE public.test_accounts SET seeded_at = now() WHERE user_id = _uid;
  RETURN jsonb_build_object('status', 'ok', 'kind', _kind, 'client_id', v_client);
END $$;
REVOKE ALL ON FUNCTION public._test_account_seed(uuid, text, uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._test_account_seed(uuid, text, uuid, text, uuid, uuid) TO service_role;

/** (admin) Set up a test account the server just created (or convert an existing login the admin names). */
CREATE OR REPLACE FUNCTION public.admin_test_account_setup(_uid uuid, _kind text, _coach uuid DEFAULT NULL, _org uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_by uuid := auth.uid();
BEGIN
  IF NOT public.has_role(v_by, 'admin') THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _uid AND role = 'admin') THEN
    RAISE EXCEPTION 'An admin login can''t be a test account' USING ERRCODE = '22023';
  END IF;
  -- a test account's own address takes no mail: only test logins ever become test accounts
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = _uid AND lower(email) ~ '\.(test|example|invalid|localhost)$') THEN
    RAISE EXCEPTION 'Only a test login can be set up as a test account' USING ERRCODE = '22023';
  END IF;
  IF _coach IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.coaches co WHERE co.id = _coach AND co.user_id IN (SELECT public.synthetic_user_ids())
                                         UNION ALL SELECT 1 FROM public.coaches co JOIN public.user_roles r ON r.user_id = co.user_id AND r.role = 'admin' WHERE co.id = _coach) THEN
    RAISE EXCEPTION 'A test client''s coach is a test coach (or you)' USING ERRCODE = '22023';
  END IF;
  RETURN public._test_account_seed(_uid, _kind, _coach, 'admin', _org, v_by);
END $$;

/** (admin) Turn every unconverted virtual account into a test account: the first half members, the rest a test coach's clients. */
CREATE OR REPLACE FUNCTION public.admin_test_accounts_convert_virtual(_coach uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_by uuid := auth.uid(); r record; n int := 0; half int;
BEGIN
  IF NOT public.has_role(v_by, 'admin') THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.coaches co WHERE co.id = _coach AND co.status = 'Active'
                   AND co.user_id IN (SELECT t.user_id FROM public.test_accounts t)) THEN
    RAISE EXCEPTION 'Pick a test coach for the converted clients' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) / 2 INTO half FROM public.virtual_accounts WHERE converted_at IS NULL;
  FOR r IN SELECT user_id, row_number() OVER (ORDER BY created_at, user_id) AS rn FROM public.virtual_accounts WHERE converted_at IS NULL LOOP
    PERFORM public._test_account_seed(r.user_id, CASE WHEN r.rn <= half THEN 'member' ELSE 'client' END,
                                      CASE WHEN r.rn <= half THEN NULL ELSE _coach END, 'ai', NULL, v_by);
    n := n + 1;
  END LOOP;
  RETURN jsonb_build_object('converted', n);
END $$;

/** (admin) The Test accounts list. */
CREATE OR REPLACE FUNCTION public.admin_test_accounts()
RETURNS TABLE (user_id uuid, name text, email text, kind text, origin text, business text, coach text, client_id uuid,
               created_at timestamptz, seeded_at timestamptz, archived_at timestamptz, last_operated timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT t.user_id,
         coalesce(nullif(btrim(c.full_name), ''), nullif(btrim(co.full_name), ''), nullif(btrim(v.first_name || ' ' || coalesce(v.last_name, '')), ''), u.raw_user_meta_data ->> 'full_name', u.email::text),
         u.email::text, t.kind, t.origin,
         coalesce(o.name, oc.name),
         (SELECT x.full_name FROM public.coaches x WHERE x.id = c.assigned_coach_id),
         c.id, t.created_at, t.seeded_at, t.archived_at,
         (SELECT max(s.started_at) FROM public.admin_pov_sessions s WHERE s.target_user_id = t.user_id)
    FROM public.test_accounts t
    JOIN auth.users u ON u.id = t.user_id
    LEFT JOIN public.clients c ON c.user_id = t.user_id
    LEFT JOIN public.coaches co ON co.user_id = t.user_id
    LEFT JOIN public.virtual_accounts v ON v.user_id = t.user_id
    LEFT JOIN public.organizations o ON o.id = t.org_id
    LEFT JOIN public.organizations oc ON oc.id = co.org_id AND oc.kind <> 'jf_effect'
   ORDER BY t.archived_at NULLS FIRST, t.kind, t.created_at;
END $$;

/** (admin) Archive or restore a test account (its login is switched off while archived; nothing is deleted). */
CREATE OR REPLACE FUNCTION public.admin_test_account_archive(_uid uuid, _archive boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  UPDATE public.test_accounts SET archived_at = CASE WHEN _archive THEN now() END WHERE user_id = _uid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not a test account' USING ERRCODE = '22023'; END IF;
  UPDATE auth.users SET banned_until = CASE WHEN _archive THEN 'infinity'::timestamptz END WHERE id = _uid;
END $$;

REVOKE ALL ON FUNCTION public.admin_test_account_setup(uuid, text, uuid, uuid), public.admin_test_accounts_convert_virtual(uuid),
  public.admin_test_accounts(), public.admin_test_account_archive(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_test_account_setup(uuid, text, uuid, uuid), public.admin_test_accounts_convert_virtual(uuid),
  public.admin_test_accounts(), public.admin_test_account_archive(uuid, boolean) TO authenticated, service_role;
