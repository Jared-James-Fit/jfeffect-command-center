-- Extend verified team POV to the actual finance login. Existing coach
-- grants and the ordinary finance login retain their current behavior.
-- Finance uses the legacy coach_id slot as its account UUID, not a
-- fabricated coach row. No password, Auth session, or role is issued.
ALTER TABLE public.coach_pov_sessions
  ADD COLUMN target_role text NOT NULL DEFAULT 'coach'
  CHECK (target_role IN ('coach','finance'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public._finance_pov_target_ok(_target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT _target IS NOT NULL AND _target<>auth.uid()
   AND EXISTS (SELECT 1 FROM public.business_owners b WHERE b.user_id=auth.uid())
   AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id=_target AND u.deleted_at IS NULL
       AND (u.banned_until IS NULL OR u.banned_until<=now()))
   AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id=_target AND r.role='finance')
   AND NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id=_target AND r.role::text NOT IN ('finance','client'))
   AND NOT EXISTS (SELECT 1 FROM public.business_owners b WHERE b.user_id=_target)
   AND NOT EXISTS (SELECT 1 FROM public.coaches c WHERE c.user_id=_target AND c.status='Active' AND NOT c.archived)
   AND public.has_permission(_target,'finance.read')
   AND public.has_permission(_target,'admin.view')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public._finance_pov_target_ok(uuid) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public._coach_pov_state(_row public.coach_pov_sessions)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT jsonb_build_object('id', _row.id, 'coachId', _row.coach_id,
   'coachUserId', _row.coach_user_id,
   'name', coalesce((SELECT full_name FROM public.coaches WHERE id=_row.coach_id), _row.coach_name),
   'email', (SELECT email FROM auth.users WHERE id=_row.coach_user_id),
   'expiresAt', _row.expires_at, 'targetRole', _row.target_role,
   'mode', CASE WHEN _row.edit_until > now() THEN 'edit' ELSE 'view' END,
   'editUntil', CASE WHEN _row.edit_until > now() THEN _row.edit_until ELSE NULL END);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.finance_pov_start(_target uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid:=auth.uid(); actor_session uuid:=public.jwt_session_id(); s public.coach_pov_sessions;
BEGIN
 IF NOT coalesce(public._coach_pov_actor_ok(),false) OR NOT coalesce(public._finance_pov_target_ok(_target),false) THEN
   RAISE EXCEPTION 'Finance POV unavailable' USING ERRCODE='42501';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(actor_session::text,43791));
 UPDATE public.coach_pov_sessions SET ended_at=now(),end_reason='replaced'
  WHERE actor_session_id=actor_session AND actor_user_id=actor AND ended_at IS NULL;
 INSERT INTO public.coach_pov_sessions(actor_user_id,actor_session_id,coach_id,coach_user_id,coach_name,expires_at,target_role)
 VALUES(actor,actor_session,_target,_target,coalesce((SELECT nullif(btrim(full_name),'') FROM public.profiles WHERE id=_target),'Finance'),now()+interval '20 minutes','finance') RETURNING * INTO s;
 RETURN public._coach_pov_state(s);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.finance_pov_start(uuid) FROM PUBLIC,anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.finance_pov_start(uuid) TO authenticated;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public._coach_pov_require(_session uuid)
RETURNS public.coach_pov_sessions
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  s public.coach_pov_sessions;
BEGIN
  IF NOT coalesce(public._coach_pov_actor_ok(),false) THEN
    RAISE EXCEPTION 'Coach POV unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO s FROM public.coach_pov_sessions
    WHERE id=_session AND actor_user_id=auth.uid()
      AND actor_session_id=public.jwt_session_id()
      AND ended_at IS NULL AND expires_at>now();
  IF NOT FOUND OR NOT coalesce(
    CASE s.target_role WHEN 'finance' THEN public._finance_pov_target_ok(s.coach_user_id)
      ELSE public._coach_pov_target_ok(s.coach_id,s.coach_user_id) END,false) THEN
    RAISE EXCEPTION 'Coach POV unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN s;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public._coach_pov_lock(_session uuid)
RETURNS public.coach_pov_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
DECLARE s public.coach_pov_sessions;
BEGIN
 s := public._coach_pov_require(_session);
 IF s.target_role <> 'coach' THEN RAISE EXCEPTION 'Finance POV is view only' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.coach_pov_sessions WHERE id=s.id FOR UPDATE;
 PERFORM 1 FROM public.coaches WHERE id=s.coach_id AND user_id=s.coach_user_id FOR UPDATE;
 s := public._coach_pov_require(_session);
 RETURN s;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.coach_pov_roster(_session uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  s public.coach_pov_sessions := public._coach_pov_require(_session);
  result jsonb;
BEGIN
  IF s.target_role <> 'coach' THEN RAISE EXCEPTION 'Not a coach roster' USING ERRCODE='42501'; END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.full_name,r.id),'[]'::jsonb)
  INTO result
  FROM (
    SELECT c.id,c.full_name,c.status,c.archived,c.service_tier,c.assigned_coach_id
    FROM public.clients c
    WHERE c.assigned_coach_id=s.coach_id OR c.id IN (
      SELECT h.client_id FROM public.competition_handling h
      WHERE h.handler_user_id=s.coach_user_id AND h.status<>'cancelled'
        AND (h.access_starts_on IS NULL OR h.access_starts_on <= (now() AT TIME ZONE 'UTC')::date+1)
        AND (h.access_ends_on IS NULL OR h.access_ends_on >= (now() AT TIME ZONE 'UTC')::date-1)
    )
  ) r;
  RETURN result;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.coach_pov_scope_request()
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  headers jsonb := coalesce(nullif(current_setting('request.headers',true),'')::jsonb,'{}'::jsonb);
  grant_id text := headers->>'x-jf-coach-pov';
  s public.coach_pov_sessions;
  scoped_claims jsonb;
BEGIN
  IF grant_id IS NULL THEN RETURN; END IF;
  IF current_setting('transaction_read_only') <> 'on'
     OR coalesce(auth.jwt()->>'role','') <> 'authenticated'
     OR grant_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  THEN
    RAISE EXCEPTION 'Coach POV is read-only' USING ERRCODE='42501';
  END IF;
  s := public._coach_pov_require(grant_id::uuid);
  -- Finance's existing admin.view capability is a read-only permission,
  -- never an actual admin role. Accept the header only on a finance grant.
  IF headers ? 'x-jf-admin-view' AND s.target_role <> 'finance' THEN
    RAISE EXCEPTION 'Invalid finance view' USING ERRCODE='42501';
  END IF;
  -- Internal transaction-local claims only, never a JWT or Auth session.
  -- The MFA decision is the verified administrator's delegated read grant.
  -- Do not copy the actor's session_id, email, user metadata or privileges.
  scoped_claims := jsonb_build_object(
    'sub',s.coach_user_id,'role','authenticated','aal','aal2',
    'jf_coach_pov',s.id,'jf_pov_actor',s.actor_user_id,'jf_pov_role',s.target_role
  );
  PERFORM set_config('request.jwt.claims',scoped_claims::text,true);
  PERFORM set_config('request.jwt.claim',scoped_claims::text,true);
  PERFORM set_config('request.jwt.claim.sub',s.coach_user_id::text,true);
  -- The server proxy will discard *every* response without this exact proof.
  -- A deployment missing the pre-request hook cannot return administrator data.
  PERFORM set_config('response.headers',jsonb_build_array(
    jsonb_build_object('x-jf-coach-pov-scoped',s.id::text))::text,true);
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.coach_pov_read_identity()
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
 SELECT CASE WHEN current_setting('transaction_read_only')='on'
              AND auth.jwt() ? 'jf_coach_pov'
   THEN jsonb_build_object('coachUserId',auth.uid(),'sessionId',auth.jwt()->>'jf_coach_pov','targetRole',auth.jwt()->>'jf_pov_role')
   ELSE NULL END;
$$;
--> statement-breakpoint
-- Ordinary coaching groups are not a global inbox for every coach.
-- Preserve real administrator oversight and the creator's unfinished draft.
CREATE OR REPLACE FUNCTION public._group_staff_admin(_uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.user_roles r WHERE r.user_id=_uid AND r.role='admin')
    AND public.caller_mfa_ok(_uid)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public._group_staff_admin(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.chat_can_see(_group_id uuid, _uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT _uid IS NOT NULL AND coalesce((
   SELECT CASE g.kind
    WHEN 'direct' THEN public.is_group_member(g.id,_uid)
      AND (public.chat_community_ok(_uid) OR public.is_coach_or_admin(_uid))
      AND NOT EXISTS (SELECT 1 FROM public.chat_direct_closed x WHERE x.group_id=g.id AND x.user_id=_uid)
    WHEN 'crew' THEN public.chat_community_ok(_uid) AND public.chat_crew_status(g.id,_uid) IS NOT NULL
    ELSE public.user_is_active(_uid) AND (
      public._group_staff_admin(_uid) OR public.is_group_member(g.id,_uid)
      OR (g.created_by=_uid AND g.archived AND g.name=''))
    END
    FROM public.chat_groups g WHERE g.id=_group_id),false)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.can_manage_group(_group_id uuid, _user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT _user_id IS NOT NULL AND coalesce((
   SELECT g.kind='group' AND public.user_is_active(_user_id) AND (
     public._group_staff_admin(_user_id)
     OR (public.is_group_member(g.id,_user_id) AND
         (public.is_group_admin(g.id,_user_id) OR g.created_by=_user_id))
     OR (g.created_by=_user_id AND g.archived AND g.name=''))
   FROM public.chat_groups g WHERE g.id=_group_id),false)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.chat_can_post(_group_id uuid, _uid uuid, _attachments jsonb DEFAULT '[]'::jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE g public.chat_groups;
BEGIN
 IF _uid IS NULL THEN RETURN false; END IF;
 SELECT * INTO g FROM public.chat_groups WHERE id=_group_id;
 IF NOT FOUND THEN RETURN false; END IF;
 IF g.kind='group' THEN
   RETURN public.user_is_active(_uid) AND (
     public._group_staff_admin(_uid)
     OR (public.is_group_member(g.id,_uid) AND NOT g.archived
         AND (public.is_coach_or_admin(_uid) OR g.permission_mode='everyone')));
 END IF;
 IF g.kind='crew' THEN
   RETURN public.chat_community_ok(_uid) AND public.chat_crew_status(g.id,_uid)='joined';
 END IF;
 IF NOT public.chat_can_see(g.id,_uid) THEN RETURN false; END IF;
 IF g.direct_status='active' OR _uid IS DISTINCT FROM g.requested_by THEN RETURN true; END IF;
 RETURN (jsonb_typeof(_attachments)='array' AND jsonb_array_length(_attachments)=0)
   AND (SELECT count(*) FROM public.group_messages m WHERE m.group_id=g.id AND m.sender_id=_uid)<public.chat_request_cap();
END;
$$;

--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
