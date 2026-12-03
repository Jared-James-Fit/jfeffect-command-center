-- Operate as (docs/COACHING_PLATFORM_BUILD.md): the platform admin uses any
-- account (never another admin or the business owner) through a session the
-- server mints for that login, so every screen and policy sees that account's
-- own permissions. The record is the existing account access record
-- (admin_pov_sessions / admin_pov_events), kind 'operate'.
SET lock_timeout = '5s';

ALTER TABLE public.admin_pov_sessions ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'view';
DO $$ BEGIN
  ALTER TABLE public.admin_pov_sessions ADD CONSTRAINT admin_pov_sessions_kind_check CHECK (kind IN ('view', 'operate'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE public.admin_pov_sessions ALTER COLUMN client_id DROP NOT NULL;
ALTER TABLE public.admin_pov_sessions ADD COLUMN IF NOT EXISTS minted_session_id uuid;
ALTER TABLE public.admin_pov_sessions ADD COLUMN IF NOT EXISTS target_synthetic boolean NOT NULL DEFAULT false;
ALTER TABLE public.admin_pov_sessions ADD COLUMN IF NOT EXISTS target_kind text;
ALTER TABLE public.admin_pov_sessions ADD COLUMN IF NOT EXISTS step_up_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS admin_pov_sessions_minted_idx ON public.admin_pov_sessions (minted_session_id) WHERE minted_session_id IS NOT NULL;

-- A minted session of a login that has two-step set up is marked confirmed ('admin_pov') so its staff rights work.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'public.two_step_sessions'::regclass AND contype = 'c'
             AND pg_get_constraintdef(oid) LIKE '%method%' LOOP
    EXECUTE format('ALTER TABLE public.two_step_sessions DROP CONSTRAINT %I', c);
  END LOOP;
  ALTER TABLE public.two_step_sessions ADD CONSTRAINT two_step_sessions_method_check
    CHECK (method IN ('sms', 'email', 'passkey', 'totp', 'trusted_device', 'recovery_code', 'admin_pov'));
END $$;

/** (internal) The live Operate-as session the caller's own login session belongs to, if any. */
CREATE OR REPLACE FUNCTION public._pov_operate_session()
RETURNS public.admin_pov_sessions LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT s.* FROM public.admin_pov_sessions s
   WHERE s.kind = 'operate' AND s.ended_at IS NULL AND s.minted_session_id IS NOT NULL
     AND s.minted_session_id = public.jwt_session_id() AND s.target_user_id = auth.uid()
     AND s.expires_at > now() AND s.max_until > now()
   LIMIT 1
$$;

/** Is the caller's session an Operate-as session (the platform admin using this account)? */
CREATE OR REPLACE FUNCTION public.pov_operating()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT (public._pov_operate_session()).id IS NOT NULL
$$;

/** …on a test account (true) or a real one (false; also false when not operating). */
CREATE OR REPLACE FUNCTION public.pov_operating_synthetic()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce((public._pov_operate_session()).target_synthetic, false)
$$;

/** The platform admin starts operating as a login. Real accounts need the admin's two-step in the last 30 minutes. */
CREATE OR REPLACE FUNCTION public.admin_pov_operate_start(_target uuid, _reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_syn boolean;
  v_kind text;
  v_state text;
  v_client uuid;
  s public.admin_pov_sessions;
  r record;
BEGIN
  IF v_uid IS NULL OR NOT public.has_role(v_uid, 'admin') THEN
    RAISE EXCEPTION 'Only the platform admin can operate as an account' USING ERRCODE = '42501';
  END IF;
  IF _target IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = _target) THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'That account doesn''t exist.');
  END IF;
  IF _target = v_uid
     OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _target AND role = 'admin')
     OR EXISTS (SELECT 1 FROM public.business_owners WHERE user_id = _target) THEN
    RETURN jsonb_build_object('status', 'refused', 'reason', 'Admin accounts can''t be operated as.');
  END IF;
  v_syn := public.is_synthetic_user(_target);
  IF NOT v_syn THEN
    v_state := public._pov_step_up_state();
    IF v_state = 'confirm' THEN RETURN jsonb_build_object('status', 'confirm'); END IF;
    IF v_state = 'no_two_step' THEN
      RETURN jsonb_build_object('status', 'refused', 'reason', 'Set up two-step sign-in first.');
    END IF;
  END IF;
  v_kind := CASE
    WHEN EXISTS (SELECT 1 FROM public.organizations o WHERE o.owner_user_id = _target AND o.kind <> 'jf_effect') THEN 'team_owner'
    WHEN EXISTS (SELECT 1 FROM public.coaches co WHERE co.user_id = _target AND co.status = 'Active' AND NOT coalesce(co.archived, false)) THEN 'coach'
    WHEN EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _target AND role = 'finance') THEN 'finance'
    WHEN EXISTS (SELECT 1 FROM public.clients c WHERE c.user_id = _target AND c.service_tier = 'self_serve') THEN 'member'
    ELSE 'client' END;
  SELECT c.id INTO v_client FROM public.clients c WHERE c.user_id = _target ORDER BY c.created_at LIMIT 1;
  FOR r IN SELECT id FROM public.admin_pov_sessions WHERE staff_user_id = v_uid AND ended_at IS NULL LOOP
    PERFORM public._pov_close(r.id, 'switched');
  END LOOP;
  INSERT INTO public.admin_pov_sessions
    (staff_user_id, client_id, target_user_id, reason, mode, edit_until, expires_at, max_until, staff_role,
     kind, target_synthetic, target_kind, step_up_at)
  VALUES
    (v_uid, v_client, _target, nullif(left(btrim(coalesce(_reason, '')), 300), ''),
     CASE WHEN v_syn THEN 'edit' ELSE 'view' END,
     CASE WHEN v_syn THEN now() + interval '4 hours' END,
     now() + interval '30 minutes', now() + interval '4 hours', 'admin',
     'operate', v_syn, v_kind, CASE WHEN v_syn THEN NULL ELSE now() END)
  RETURNING * INTO s;
  INSERT INTO public.admin_pov_events (session_id, kind, detail)
  VALUES (s.id, 'start', jsonb_build_object('operate', true, 'target_kind', v_kind, 'synthetic', v_syn));
  RETURN jsonb_build_object('status', 'started', 'id', s.id, 'mode', s.mode, 'synthetic', v_syn, 'target_kind', v_kind);
END $$;

/** (server) Tie the minted login session to its Operate-as row. */
CREATE OR REPLACE FUNCTION public.admin_pov_operate_attach(_pov uuid, _minted uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  UPDATE public.admin_pov_sessions SET minted_session_id = _minted
   WHERE id = _pov AND kind = 'operate' AND minted_session_id IS NULL AND ended_at IS NULL
$$;

/** As the operated account: who is operating, in which mode, until when (null when this isn't Operate as). */
CREATE OR REPLACE FUNCTION public.pov_operate_whoami()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object(
    'id', s.id,
    'mode', CASE WHEN s.mode = 'edit' AND s.edit_until > now() THEN 'edit' ELSE 'view' END,
    'edit_until', s.edit_until, 'expires_at', s.expires_at, 'max_until', s.max_until,
    'synthetic', s.target_synthetic, 'target_kind', s.target_kind,
    'staff_name', (SELECT coalesce(nullif(btrim(p.full_name), ''), 'The admin') FROM public.profiles p WHERE p.id = s.staff_user_id))
  END
  FROM (SELECT (public._pov_operate_session()).*) s
$$;

/** As the operated account: still here (pages, writes, refusals), keeps the session alive up to its limit. */
CREATE OR REPLACE FUNCTION public.pov_operate_touch(_events jsonb DEFAULT '[]'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s public.admin_pov_sessions; e jsonb;
BEGIN
  s := public._pov_operate_session();
  IF s.id IS NULL THEN RETURN jsonb_build_object('status', 'ended'); END IF;
  UPDATE public.admin_pov_sessions SET expires_at = least(now() + interval '30 minutes', max_until), last_seen_at = now()
   WHERE id = s.id;
  FOR e IN SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(_events) = 'array' THEN _events ELSE '[]'::jsonb END) LIMIT 50 LOOP
    IF e ->> 'kind' IN ('view', 'write', 'blocked') THEN
      INSERT INTO public.admin_pov_events (session_id, kind, detail)
      VALUES (s.id, e ->> 'kind', coalesce(e -> 'detail', '{}'::jsonb) - 'token');
    END IF;
  END LOOP;
  RETURN jsonb_build_object('status', 'ok');
END $$;

/** As the operated account: edits on or off. Real accounts: only within 30 minutes of the admin's two-step. */
CREATE OR REPLACE FUNCTION public.pov_operate_set_mode(_mode text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s public.admin_pov_sessions;
BEGIN
  s := public._pov_operate_session();
  IF s.id IS NULL THEN RETURN jsonb_build_object('status', 'ended'); END IF;
  IF _mode = 'edit' THEN
    IF NOT s.target_synthetic AND (s.step_up_at IS NULL OR s.step_up_at < now() - interval '30 minutes') THEN
      RETURN jsonb_build_object('status', 'confirm');
    END IF;
    UPDATE public.admin_pov_sessions
       SET mode = 'edit', edit_until = CASE WHEN s.target_synthetic THEN max_until ELSE least(now() + interval '15 minutes', max_until) END
     WHERE id = s.id;
    INSERT INTO public.admin_pov_events (session_id, kind) VALUES (s.id, 'edit_on');
  ELSE
    UPDATE public.admin_pov_sessions SET mode = 'view', edit_until = NULL WHERE id = s.id;
    INSERT INTO public.admin_pov_events (session_id, kind) VALUES (s.id, 'edit_off');
  END IF;
  RETURN jsonb_build_object('status', 'ok');
END $$;

/** As the operated account: end it (the server then deletes the minted session). Returns the minted session id. */
CREATE OR REPLACE FUNCTION public.pov_operate_end()
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s public.admin_pov_sessions;
BEGIN
  SELECT * INTO s FROM public.admin_pov_sessions
   WHERE kind = 'operate' AND ended_at IS NULL AND minted_session_id = public.jwt_session_id() AND target_user_id = auth.uid();
  IF s.id IS NULL THEN RETURN NULL; END IF;
  PERFORM public._pov_close(s.id, 'exit');
  RETURN s.minted_session_id;
END $$;

/** (server) Delete a minted login session; its refresh tokens go with it. */
CREATE OR REPLACE FUNCTION public._pov_drop_session(_session uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  DELETE FROM auth.sessions WHERE id = _session
     AND EXISTS (SELECT 1 FROM public.admin_pov_sessions s WHERE s.minted_session_id = _session AND s.kind = 'operate')
$$;

/** (server) A login's sign-in stamps, read before minting and put back after (a real account's record stays as it was). */
CREATE OR REPLACE FUNCTION public._pov_auth_stamps(_uid uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT jsonb_build_object('recovery_sent_at', u.recovery_sent_at, 'last_sign_in_at', u.last_sign_in_at)
    FROM auth.users u WHERE u.id = _uid
$$;
CREATE OR REPLACE FUNCTION public._pov_restore_auth_stamps(_uid uuid, _recovery_sent_at timestamptz, _last_sign_in_at timestamptz)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  UPDATE auth.users SET recovery_sent_at = _recovery_sent_at, last_sign_in_at = _last_sign_in_at WHERE id = _uid
$$;

/** (server) Mark a minted session of a login with two-step set up as confirmed by the admin's own two-step. */
CREATE OR REPLACE FUNCTION public._pov_mark_two_step(_session uuid, _uid uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  INSERT INTO public.two_step_sessions (session_id, user_id, method, verified_at)
  SELECT _session, _uid, 'admin_pov', now()
   WHERE EXISTS (SELECT 1 FROM public.admin_pov_sessions s WHERE s.minted_session_id = _session AND s.target_user_id = _uid AND s.ended_at IS NULL)
  ON CONFLICT (session_id) DO NOTHING
$$;

-- Changes made under an Operate-as session are on the record with the admin who made them.
CREATE OR REPLACE FUNCTION public.tg_pov_record_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_uid uuid := auth.uid();
  s public.admin_pov_sessions;
  v_operate boolean := false;
  j_new jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  j_old jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  j jsonb := coalesce(j_new, j_old);
  v_client text;
  v_user text;
  v_changes jsonb;
  meta constant text[] := ARRAY['id', 'created_at', 'updated_at', 'last_updated_at', 'client_id', 'user_id'];
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;
  s := public._pov_operate_session();
  IF s.id IS NOT NULL THEN
    v_operate := true;
  ELSE
    SELECT * INTO s FROM public.admin_pov_sessions WHERE staff_user_id = v_uid AND ended_at IS NULL AND kind = 'view' LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  v_client := CASE WHEN TG_TABLE_NAME = 'clients' THEN j ->> 'id' ELSE j ->> 'client_id' END;
  v_user := coalesce(j ->> 'user_id', j ->> 'author_user_id', j ->> 'owner_user_id', j ->> 'owner_id');
  IF NOT v_operate AND NOT (v_client = s.client_id::text OR (s.target_user_id IS NOT NULL AND v_user = s.target_user_id::text)) THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    SELECT jsonb_object_agg(n.key, jsonb_build_object('from', public._pov_value(n.key, o.value), 'to', public._pov_value(n.key, n.value)))
      INTO v_changes
      FROM jsonb_each(j_new) n JOIN jsonb_each(j_old) o USING (key)
     WHERE n.value IS DISTINCT FROM o.value AND NOT (n.key = ANY (meta));
    IF v_changes IS NULL THEN RETURN NULL; END IF;
  ELSE
    SELECT jsonb_object_agg(x.key, public._pov_value(x.key, x.value))
      INTO v_changes
      FROM (SELECT key, value FROM jsonb_each(j) WHERE NOT (key = ANY (meta)) AND jsonb_typeof(value) <> 'null' LIMIT 25) x;
  END IF;
  INSERT INTO public.admin_pov_events (session_id, kind, detail)
  VALUES (s.id, 'change', jsonb_strip_nulls(jsonb_build_object(
    'table', TG_TABLE_NAME, 'op', lower(TG_OP), 'row', j ->> 'id',
    'mode', CASE WHEN s.mode = 'edit' AND s.edit_until > now() THEN 'edit' ELSE 'view' END,
    'changes', coalesce(v_changes, '{}'::jsonb))));
  RETURN NULL;
END $$;

-- The sweep: an Operate-as session needs its admin to still be the admin; ended ones lose their login session.
CREATE OR REPLACE FUNCTION public.admin_pov_sweep()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  r record;
  n integer := 0;
BEGIN
  FOR r IN SELECT id, staff_user_id, client_id, expires_at, max_until, kind FROM public.admin_pov_sessions WHERE ended_at IS NULL LOOP
    IF (r.kind = 'operate' AND NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = r.staff_user_id AND role = 'admin'))
       OR (r.kind <> 'operate' AND NOT public._staff_can_reach(r.staff_user_id, r.client_id)) THEN
      PERFORM public._pov_close(r.id, 'revoked'); n := n + 1;
    ELSIF r.max_until < now() THEN
      PERFORM public._pov_close(r.id, 'expired'); n := n + 1;
    ELSIF r.expires_at < now() THEN
      PERFORM public._pov_close(r.id, 'interrupted'); n := n + 1;
    END IF;
  END LOOP;
  DELETE FROM auth.sessions a USING public.admin_pov_sessions s
   WHERE s.kind = 'operate' AND s.ended_at IS NOT NULL AND s.minted_session_id = a.id;
  RETURN n;
END $$;

-- A real account's consent and deletion are theirs: never changed under Operate as (test accounts: allowed).
CREATE OR REPLACE FUNCTION public.tg_refuse_under_operate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF public.pov_operating() AND NOT public.pov_operating_synthetic() THEN
    RAISE EXCEPTION 'That''s the account owner''s own decision; it can''t be made while operating as them'
      USING ERRCODE = '42501', HINT = 'operate_as';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_data_consents', 'account_deletions', 'legal_acceptances', 'two_step_methods', 'two_step_trusted_devices', 'two_step_settings']
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS refuse_under_operate ON public.%I', t);
      EXECUTE format('CREATE TRIGGER refuse_under_operate BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.tg_refuse_under_operate()', t);
    END IF;
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION public._pov_operate_session(), public.admin_pov_operate_attach(uuid, uuid), public._pov_drop_session(uuid),
  public._pov_auth_stamps(uuid), public._pov_restore_auth_stamps(uuid, timestamptz, timestamptz), public._pov_mark_two_step(uuid, uuid),
  public.tg_refuse_under_operate() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_pov_operate_attach(uuid, uuid), public._pov_drop_session(uuid),
  public._pov_auth_stamps(uuid), public._pov_restore_auth_stamps(uuid, timestamptz, timestamptz),
  public._pov_mark_two_step(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.pov_operating(), public.pov_operating_synthetic(), public.admin_pov_operate_start(uuid, text),
  public.pov_operate_whoami(), public.pov_operate_touch(jsonb), public.pov_operate_set_mode(text), public.pov_operate_end() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pov_operating(), public.pov_operating_synthetic(), public.admin_pov_operate_start(uuid, text),
  public.pov_operate_whoami(), public.pov_operate_touch(jsonb), public.pov_operate_set_mode(text), public.pov_operate_end() TO authenticated, service_role;
