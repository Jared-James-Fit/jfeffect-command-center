-- Use the signed-in staff member's existing access for audited account views.
-- Both entry points still check the staff role and client relationship before editing.

CREATE OR REPLACE FUNCTION public.admin_pov_start(_client_id uuid, _reason text DEFAULT NULL, _mode text DEFAULT 'view')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := nullif(left(btrim(coalesce(_reason, '')), 300), '');
  v_mode text := CASE WHEN _mode = 'edit' THEN 'edit' ELSE 'view' END;
  v_target uuid;
  v_sid uuid;
  s public.admin_pov_sessions;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  SELECT c.user_id INTO v_target FROM public.clients c WHERE c.id = _client_id;
  IF NOT FOUND THEN
    PERFORM public._log_access_denial(v_uid, NULL, 'view_as', jsonb_build_object('why', 'not_found'));
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  IF NOT public._staff_can_reach(v_uid, _client_id) THEN
    PERFORM public._log_access_denial(v_uid, _client_id, 'view_as', jsonb_build_object('mode', v_mode));
    RETURN jsonb_build_object('status', 'forbidden');
  END IF;
  BEGIN
    v_sid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  EXCEPTION WHEN others THEN v_sid := NULL;
  END;
  WITH ended AS (
    UPDATE public.admin_pov_sessions SET ended_at = now(), end_reason = 'replaced'
     WHERE staff_user_id = v_uid AND ended_at IS NULL
    RETURNING id)
  INSERT INTO public.admin_pov_events (session_id, kind, detail)
  SELECT id, 'end', '{"why":"replaced"}'::jsonb FROM ended;
  INSERT INTO public.admin_pov_sessions (staff_user_id, staff_role, client_id, target_user_id, reason, mode, edit_until,
                                         expires_at, max_until, auth_session_id, last_seen_at)
  VALUES (v_uid, public._staff_role_word(v_uid), _client_id, v_target, v_reason, v_mode,
          CASE WHEN v_mode = 'edit' THEN now() + interval '15 minutes' END,
          now() + interval '30 minutes', now() + interval '4 hours', v_sid, now())
  RETURNING * INTO s;
  INSERT INTO public.admin_pov_events (session_id, kind, detail)
  VALUES (s.id, 'start', jsonb_strip_nulls(jsonb_build_object('mode', v_mode, 'reason', v_reason)));
  IF v_mode = 'edit' THEN
    INSERT INTO public.admin_pov_events (session_id, kind, detail) VALUES (s.id, 'edit_on', '{}'::jsonb);
  END IF;
  RETURN public._pov_state(s);
END;
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.admin_pov_set_mode(_session uuid, _mode text, _reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := nullif(left(btrim(coalesce(_reason, '')), 300), '');
  s public.admin_pov_sessions;
BEGIN
  SELECT * INTO s FROM public.admin_pov_sessions WHERE id = _session AND staff_user_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF s.ended_at IS NOT NULL THEN RETURN public._pov_state(s); END IF;
  IF NOT public._staff_can_reach(v_uid, s.client_id) THEN
    s := public._pov_close(s.id, 'revoked');
    RETURN public._pov_state(s);
  END IF;
  IF s.max_until < now() THEN
    s := public._pov_close(s.id, 'expired');
    RETURN public._pov_state(s);
  END IF;
  IF s.expires_at < now() THEN
    s := public._pov_close(s.id, 'interrupted');
    RETURN public._pov_state(s);
  END IF;
  IF _mode = 'edit' THEN
    UPDATE public.admin_pov_sessions
       SET mode = 'edit', edit_until = least(now() + interval '15 minutes', max_until),
           expires_at = least(now() + interval '30 minutes', max_until), last_seen_at = now()
     WHERE id = s.id RETURNING * INTO s;
    INSERT INTO public.admin_pov_events (session_id, kind, detail)
    VALUES (s.id, 'edit_on', jsonb_strip_nulls(jsonb_build_object('reason', v_reason)));
  ELSE
    IF s.mode = 'edit' THEN
      UPDATE public.admin_pov_sessions SET mode = 'view', edit_until = NULL, last_seen_at = now() WHERE id = s.id RETURNING * INTO s;
      INSERT INTO public.admin_pov_events (session_id, kind, detail) VALUES (s.id, 'edit_off', '{}'::jsonb);
    END IF;
  END IF;
  RETURN public._pov_state(s);
END;
$$;
