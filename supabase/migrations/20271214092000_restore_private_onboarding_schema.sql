-- Forward recovery for the partial onboarding migration already in production.
-- Run after the account RPC containment migration and retain its ledger entry.
DO $repair$
DECLARE
  rejected constant regprocedure := 'public.prepare_account(text,jsonb,uuid)'::regprocedure;
BEGIN
  IF (SELECT md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g')))
        FROM pg_proc WHERE oid = rejected) <> '1b58262334df194199044292aa20ad84' THEN
    RAISE EXCEPTION 'Unexpected account preparation definition';
  END IF;
  IF has_function_privilege('anon', rejected, 'EXECUTE')
    OR has_function_privilege('authenticated', rejected, 'EXECUTE')
    OR has_function_privilege('anon', 'public.account_onboarding(uuid)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.account_onboarding(uuid)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.complete_account_onboarding(text)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.complete_account_onboarding(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Apply the account RPC containment migration first';
  END IF;
  ALTER FUNCTION public.prepare_account(text, jsonb, uuid)
    RENAME TO prepare_account_release_quarantine;
END;
$repair$;

-- Prepare the existing account rows before they have a login. Invitation
-- state is separate from the account's operating, service and billing state.
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS onboarding jsonb,
  ADD COLUMN prepared_member_id uuid REFERENCES public.app_members(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX clients_prepared_member_id ON public.clients(prepared_member_id)
  WHERE prepared_member_id IS NOT NULL;
ALTER TABLE public.coaches ADD COLUMN IF NOT EXISTS onboarding jsonb, ALTER COLUMN email DROP NOT NULL;
ALTER TABLE public.app_members ADD COLUMN IF NOT EXISTS onboarding jsonb, ALTER COLUMN email DROP NOT NULL;
ALTER TABLE public.staff_invites ADD COLUMN onboarding jsonb, ALTER COLUMN email DROP NOT NULL;

CREATE FUNCTION public.account_contact_phone(_phone text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE WHEN length(digits) = 10 AND _phone NOT LIKE '+%' THEN '1' || digits ELSE digits END
  FROM (SELECT nullif(regexp_replace(_phone, '[^0-9]', '', 'g'), '') AS digits) p
$$;

CREATE FUNCTION public.prepared_account_table(_kind text)
RETURNS regclass LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE _kind WHEN 'client' THEN 'public.clients'::regclass
    WHEN 'coach' THEN 'public.coaches'::regclass
    WHEN 'member' THEN 'public.app_members'::regclass
    WHEN 'staff' THEN 'public.staff_invites'::regclass END
$$;

CREATE FUNCTION public.prepared_account_match(_email text, _phone text, _kind text, _id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT jsonb_build_object('kind', kind, 'id', id) FROM (
    SELECT 'client' AS kind, id, email, phone, CASE WHEN service_tier = 'self_serve' THEN 3 ELSE 0 END AS priority
    FROM public.clients WHERE prepared_member_id IS NULL
    UNION ALL SELECT 'member', id, email, phone, 1 FROM public.app_members
    UNION ALL SELECT 'coach', id, email, phone, 2 FROM public.coaches
    UNION ALL SELECT 'staff', id, email, phone, 4 FROM public.staff_invites
      WHERE status = 'pending' OR (onboarding IS NOT NULL AND status = 'draft')
    UNION ALL SELECT 'team', r.user_id, u.email, p.phone, 5
      FROM public.user_roles r JOIN auth.users u ON u.id = r.user_id
      LEFT JOIN public.profiles p ON p.id = r.user_id
      WHERE r.role <> 'client'
  ) accounts
  WHERE (kind, id) IS DISTINCT FROM (_kind, _id)
    AND ((_email IS NOT NULL AND lower(btrim(email)) = _email)
      OR (_phone IS NOT NULL AND public.account_contact_phone(phone) = public.account_contact_phone(_phone)))
  ORDER BY coalesce(lower(btrim(email)) = _email, false) DESC, priority, id
  LIMIT 1
$$;

CREATE FUNCTION public.prepare_account(_kind text, _fields jsonb, _actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_id uuid := (_fields->>'id')::uuid;
  v_email text := nullif(lower(btrim(_fields->>'email')), '');
  v_phone text := nullif(_fields->>'phone', '');
  v_name text := _fields->>'name';
  v_first text := _fields->>'firstName';
  v_last text := _fields->>'lastName';
  v_match jsonb;
  v_request jsonb;
  v_initial jsonb := jsonb_build_object('createdBy', _actor);
  v_type text := _fields->>'accountType';
  v_handling boolean := coalesce((_fields->>'handling')::boolean, false);
BEGIN
  -- Serialize the admin entry points even when request IDs or account types differ.
  PERFORM pg_advisory_xact_lock(hashtextextended('jf-account-contact', 0));
  EXECUTE format('SELECT onboarding FROM %s WHERE id = $1', public.prepared_account_table(_kind))
    INTO v_request USING v_id;
  IF v_request IS NOT NULL THEN
    RETURN jsonb_build_object('kind', _kind, 'id', v_id, 'existing', true,
      'ownRequest', v_request->>'createdBy' = _actor::text);
  END IF;
  v_match := public.prepared_account_match(v_email, v_phone, _kind, v_id);
  IF v_match IS NOT NULL THEN RETURN v_match || '{"existing":true}'::jsonb; END IF;

  CASE _kind
    WHEN 'client' THEN
      INSERT INTO public.clients (id, full_name, first_name, last_name, email, phone, coaching_type,
        assigned_coach_id, call_access_enabled, status, service_tier, source, preferred_weight_unit, onboarding)
      VALUES (v_id, v_name, v_first, v_last, v_email, v_phone, _fields->>'coachingType',
        (_fields->>'coachId')::uuid, coalesce((_fields->>'callAccess')::boolean, false),
        CASE WHEN v_handling THEN 'Member' ELSE 'Active' END,
        CASE WHEN v_handling THEN 'self_serve' ELSE 'coaching' END,
        CASE WHEN v_handling THEN 'competition_handling' END,
        CASE WHEN v_handling THEN 'kg' ELSE 'lb' END, v_initial);
    WHEN 'coach' THEN
      INSERT INTO public.coaches (id, full_name, first_name, last_name, email, phone, status, onboarding)
      VALUES (v_id, v_name, v_first, v_last, v_email, v_phone, 'Active', v_initial);
    WHEN 'member' THEN
      INSERT INTO public.app_members (id, full_name, email, phone, account_type, status, subscription_status, onboarding)
      VALUES (v_id, v_name, v_email, v_phone, v_type, 'Active', CASE WHEN v_type = 'jf_member' THEN 'Free' END, v_initial);
      IF v_type = 'jf_member' THEN
        INSERT INTO public.clients (full_name, status, service_tier, prepared_member_id, onboarding)
        VALUES (v_name, 'Member', 'self_serve', v_id, '{}');
      END IF;
      PERFORM public.apply_default_member_access(v_id);
      INSERT INTO public.member_access (member_id, access_level_key, source)
        SELECT v_id, key, 'admin_grant' FROM jsonb_array_elements_text(_fields->'extraAccess') AS keys(key)
        ON CONFLICT DO NOTHING;
      UPDATE public.member_access SET active = false WHERE member_id = v_id
        AND access_level_key IN (SELECT jsonb_array_elements_text(_fields->'excludedAccess'));
    WHEN 'staff' THEN
      INSERT INTO public.staff_invites (id, first_name, last_name, email, phone, role, status, created_by, onboarding)
      VALUES (v_id, v_first, v_last, v_email, v_phone, 'finance', 'draft', _actor, v_initial);
    ELSE RAISE EXCEPTION 'Unknown account type';
  END CASE;
  RETURN jsonb_build_object('kind', _kind, 'id', v_id, 'existing', false);
END
$$;

CREATE FUNCTION public.save_prepared_account_contact(
  _kind text, _id uuid, _expected jsonb, _email text, _phone text, _first text, _last text
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_table regclass := public.prepared_account_table(_kind);
  r jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('jf-account-contact', 0));
  EXECUTE format('SELECT to_jsonb(a) FROM %s a WHERE id = $1 FOR UPDATE', v_table) INTO r USING _id;
  IF r IS NULL OR r->'onboarding' IS DISTINCT FROM coalesce(_expected, 'null'::jsonb)
    OR r->>'user_id' IS NOT NULL OR r->>'redeemed_user_id' IS NOT NULL THEN
    RAISE EXCEPTION 'Account setup changed. Refresh and try again.';
  END IF;
  IF (r->>'email' IS DISTINCT FROM _email OR r->>'phone' IS DISTINCT FROM _phone)
    AND public.prepared_account_match(_email, _phone, _kind, _id) IS NOT NULL THEN
    RAISE EXCEPTION 'These contact details are already in use. Open the existing account.';
  END IF;
  EXECUTE format('UPDATE %s SET email = $1, phone = $2 WHERE id = $3', v_table) USING _email, _phone, _id;
  IF _kind IN ('coach', 'staff') AND _first IS NOT NULL THEN
    EXECUTE format('UPDATE %s SET first_name = $1, last_name = $2 WHERE id = $3', v_table) USING _first, _last, _id;
    IF _kind = 'coach' THEN
      UPDATE public.coaches SET full_name = concat_ws(' ', _first, _last) WHERE id = _id;
    END IF;
  END IF;
END
$$;

-- Guard every write path, including older clients and background jobs. Only
-- activation may attach a login to a prepared row or change its setup state.
CREATE FUNCTION public.guard_prepared_account()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE
  next_row jsonb := to_jsonb(NEW);
  prev_row jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
  uid_column text := CASE WHEN TG_TABLE_NAME = 'staff_invites' THEN 'redeemed_user_id' ELSE 'user_id' END;
BEGIN
  IF current_user IN ('anon', 'authenticated') AND
     next_row->'onboarding' IS DISTINCT FROM coalesce(prev_row->'onboarding', 'null'::jsonb) THEN
    RAISE EXCEPTION 'Use account management to change access setup' USING ERRCODE = '42501';
  END IF;
  IF TG_TABLE_NAME = 'clients' AND current_user IN ('anon', 'authenticated')
    AND next_row->>'prepared_member_id' IS DISTINCT FROM prev_row->>'prepared_member_id' THEN
    RAISE EXCEPTION 'Use account management to change the membership link' USING ERRCODE = '42501';
  END IF;
  IF NEW.onboarding IS NOT NULL AND NEW.onboarding->>'activatedAt' IS NULL THEN
    IF next_row->>uid_column IS NOT NULL THEN
      -- Existing auth signups can try to match a client by email. Leave that
      -- draft untouched and let the independent signup continue.
      IF TG_TABLE_NAME = 'clients' AND pg_trigger_depth() > 1 AND prev_row->>uid_column IS NULL THEN
        RETURN NULL;
      END IF;
      RAISE EXCEPTION 'Finish the invitation before linking this login' USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW.email IS DISTINCT FROM OLD.email OR NEW.phone IS DISTINCT FROM OLD.phone) THEN
      NEW.onboarding := '{}';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER clients_prepared_account BEFORE INSERT OR UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.guard_prepared_account();
CREATE TRIGGER coaches_prepared_account BEFORE INSERT OR UPDATE ON public.coaches
  FOR EACH ROW EXECUTE FUNCTION public.guard_prepared_account();
CREATE TRIGGER members_prepared_account BEFORE INSERT OR UPDATE ON public.app_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_prepared_account();
CREATE TRIGGER staff_prepared_account BEFORE INSERT OR UPDATE ON public.staff_invites
  FOR EACH ROW EXECUTE FUNCTION public.guard_prepared_account();

CREATE FUNCTION public.activate_prepared_account(_kind text, _id uuid, _invite uuid, _user uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  r jsonb;
  u auth.users%ROWTYPE;
  v_table regclass := public.prepared_account_table(_kind);
  v_email text;
  v_now timestamptz := clock_timestamp();
  v_staff boolean := _kind IN ('coach', 'staff');
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('jf-account-contact', 0));
  EXECUTE format('SELECT to_jsonb(a) FROM %s a WHERE id = $1 FOR UPDATE', v_table) INTO r USING _id;
  IF r IS NULL OR r->>'prepared_member_id' IS NOT NULL
    OR r->'onboarding'->>'key' IS DISTINCT FROM _invite::text
    OR coalesce((r->'onboarding'->>'expiresAt')::timestamptz, '-infinity') <= v_now
    OR r->'onboarding'->>'activatedAt' IS NOT NULL
    OR r->>'user_id' IS NOT NULL OR r->>'redeemed_user_id' IS NOT NULL THEN
    RAISE EXCEPTION 'This invitation has expired or was replaced. Ask for a new link.';
  END IF;
  IF coalesce((r->>'archived')::boolean, false) OR coalesce((r->>'portal_access_disabled')::boolean, false)
    OR r->>'status' IN ('Archived', 'Deleted', 'Revoked', 'revoked', 'Deactivated', 'Suspended', 'Inactive', 'Cancelled', 'Paused')
    OR coalesce((r->>'manual_access_disabled')::boolean, false) THEN
    RAISE EXCEPTION 'This account is unavailable. Contact JF Effect.';
  END IF;
  v_email := r->'onboarding'->>'verificationEmail';
  SELECT * INTO u FROM auth.users WHERE id = _user FOR UPDATE;
  IF NOT FOUND OR u.email_confirmed_at IS NULL OR lower(u.email) IS DISTINCT FROM v_email OR v_email IS NULL
    OR (u.banned_until IS NOT NULL AND u.banned_until > v_now)
    OR EXISTS (SELECT 1 FROM public.account_deletions d WHERE d.user_id = _user AND d.status = 'pending') THEN
    RAISE EXCEPTION 'Verify the email for this account.';
  END IF;
  IF public.prepared_account_match(v_email, NULL, _kind, _id) IS NOT NULL
    OR EXISTS (SELECT 1 FROM public.clients WHERE user_id = _user)
    OR EXISTS (SELECT 1 FROM public.app_members WHERE user_id = _user)
    OR EXISTS (SELECT 1 FROM public.coaches WHERE user_id = _user)
    OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user AND role <> 'client') THEN
    RAISE EXCEPTION 'This login already belongs to an account. Contact JF Effect.';
  END IF;
  IF (v_staff AND (u.raw_app_meta_data->>'prepared_account' IS DISTINCT FROM _id::text
    OR u.raw_app_meta_data->>'account_kind' IS DISTINCT FROM 'staff'))
    OR (NOT v_staff AND u.raw_app_meta_data->>'account_kind' = 'staff') THEN
    RAISE EXCEPTION 'This email needs a separate login for this account type.';
  END IF;

  CASE _kind
    WHEN 'client' THEN
      UPDATE public.clients SET user_id = _user, email = v_email, account_created_at = v_now,
        account_status = 'Account Created', onboarding = jsonb_build_object('activatedAt', v_now) WHERE id = _id;
    WHEN 'member' THEN
      IF EXISTS (SELECT 1 FROM public.clients WHERE prepared_member_id = _id
        AND (archived OR portal_access_disabled OR status IN ('Archived', 'Deleted', 'Deactivated', 'Suspended', 'Inactive'))) THEN
        RAISE EXCEPTION 'This athlete account is unavailable. Contact JF Effect.';
      END IF;
      UPDATE public.clients SET user_id = _user, email = v_email, phone = coalesce(phone, r->>'phone'),
        account_created_at = v_now, account_status = 'Account Created',
        onboarding = jsonb_build_object('activatedAt', v_now) WHERE prepared_member_id = _id;
      UPDATE public.app_members SET user_id = _user, email = v_email, setup_token = NULL, setup_token_expires_at = NULL,
        onboarding = jsonb_build_object('activatedAt', v_now) WHERE id = _id;
    WHEN 'coach' THEN
      UPDATE public.coaches SET user_id = _user, email = v_email,
        status = CASE WHEN status = 'Pending Invite' THEN 'Active' ELSE status END,
        onboarding = jsonb_build_object('activatedAt', v_now) WHERE id = _id;
      IF r->>'status' IN ('Active', 'Pending Invite') THEN
        INSERT INTO public.user_roles (user_id, role) VALUES (_user, 'coach') ON CONFLICT DO NOTHING;
      END IF;
      DELETE FROM public.user_roles WHERE user_id = _user AND role = 'client';
    WHEN 'staff' THEN
      IF r->>'role' <> 'finance' THEN RAISE EXCEPTION 'This role cannot be granted by an invitation'; END IF;
      UPDATE public.staff_invites SET status = 'redeemed', email = v_email, redeemed_user_id = _user, redeemed_at = v_now,
        setup_token = NULL, onboarding = jsonb_build_object('activatedAt', v_now) WHERE id = _id;
      UPDATE public.profiles SET phone = r->>'phone' WHERE id = _user AND phone IS NULL;
      INSERT INTO public.user_roles (user_id, role) VALUES (_user, 'finance') ON CONFLICT DO NOTHING;
      DELETE FROM public.user_roles WHERE user_id = _user AND role = 'client';
    ELSE RAISE EXCEPTION 'Unknown account type';
  END CASE;
END
$$;

REVOKE ALL ON FUNCTION public.account_contact_phone(text), public.prepared_account_table(text),
  public.prepared_account_match(text, text, text, uuid), public.guard_prepared_account(),
  public.prepare_account(text, jsonb, uuid), public.activate_prepared_account(text, uuid, uuid, uuid),
  public.save_prepared_account_contact(text, uuid, jsonb, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepared_account_match(text, text, text, uuid),
  public.prepare_account(text, jsonb, uuid), public.activate_prepared_account(text, uuid, uuid, uuid),
  public.save_prepared_account_contact(text, uuid, jsonb, text, text, text, text)
  TO service_role;
