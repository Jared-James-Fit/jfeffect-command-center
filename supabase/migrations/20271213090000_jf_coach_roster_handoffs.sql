-- JF Effect only: a coach can add to their own roster and request a handoff.
-- Independent organizations remain behind the isolation gate in COACHING_PLATFORM.md.
-- All RPCs below are service-role only. Server callers verify the real actor's MFA
-- using their own authenticated connection before passing the actor ID.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.coach_roster_handoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  client_name text NOT NULL,
  from_coach_id uuid REFERENCES public.coaches(id) ON DELETE SET NULL,
  to_coach_id uuid REFERENCES public.coaches(id) ON DELETE SET NULL,
  to_user_id uuid NOT NULL,
  requested_by uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined','cancelled','expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS coach_roster_one_pending
  ON public.coach_roster_handoffs (client_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS coach_roster_recipient ON public.coach_roster_handoffs (to_user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS coach_roster_sender ON public.coach_roster_handoffs (requested_by, created_at DESC);
ALTER TABLE public.coach_roster_handoffs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.coach_roster_handoffs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.coach_roster_handoffs TO service_role;

-- Lock the real membership/role when mutating. No global coach access alone,
-- no finance/preview account, no arbitrary org ID supplied by the browser.
CREATE OR REPLACE FUNCTION public._jf_roster_actor(_actor uuid, _lock boolean DEFAULT false)
RETURNS TABLE (is_admin boolean, coach_id uuid, member_role text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  m public.organization_members%ROWTYPE;
  c uuid;
  a boolean;
BEGIN
  IF _actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.organizations o
    WHERE o.id=public.jf_org_id() AND o.kind='jf_effect' AND o.status='active'
  ) THEN RAISE EXCEPTION 'Team access unavailable' USING ERRCODE='42501'; END IF;
  IF _lock THEN
    SELECT * INTO m FROM public.organization_members
      WHERE org_id=public.jf_org_id() AND user_id=_actor AND status='active' FOR SHARE;
  ELSE
    SELECT * INTO m FROM public.organization_members
      WHERE org_id=public.jf_org_id() AND user_id=_actor AND status='active';
  END IF;
  IF m.user_id IS NULL OR m.role NOT IN ('owner','admin','coach') THEN
    RAISE EXCEPTION 'Active coaching team membership required' USING ERRCODE='42501';
  END IF;
  a := m.role IN ('owner','admin') AND EXISTS (
    SELECT 1 FROM public.user_roles WHERE user_id=_actor AND role='admin');
  IF _lock THEN
    SELECT co.id INTO c FROM public.coaches co
      WHERE co.user_id=_actor AND co.status='Active' AND NOT co.archived FOR SHARE;
  ELSE
    SELECT co.id INTO c FROM public.coaches co
      WHERE co.user_id=_actor AND co.status='Active' AND NOT co.archived;
  END IF;
  IF NOT a AND (m.role <> 'coach' OR c IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.user_roles WHERE user_id=_actor AND role='coach'
  )) THEN RAISE EXCEPTION 'Active coach required' USING ERRCODE='42501'; END IF;
  RETURN QUERY SELECT a,c,m.role;
END $$;
REVOKE ALL ON FUNCTION public._jf_roster_actor(uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public._jf_roster_actor(uuid,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.jf_roster_client_eligible(_c public.clients)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=public AS $$
  SELECT NOT (_c).archived AND (_c).service_tier='coaching'
    AND (_c).status NOT IN ('Archived','Deleted','Deactivated','Inactive','Suspended','Cancelled','Lead','Member')
$$;
REVOKE ALL ON FUNCTION public.jf_roster_client_eligible(public.clients) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.jf_roster_client_eligible(public.clients) TO service_role;

-- Any independent reassignment, archive, or service conversion expires pending
-- requests even if the old assignment is subsequently restored.
CREATE OR REPLACE FUNCTION public.tg_jf_roster_invalidate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NEW.assigned_coach_id IS DISTINCT FROM OLD.assigned_coach_id
    OR NOT public.jf_roster_client_eligible(NEW) THEN
    UPDATE public.coach_roster_handoffs
      SET status='expired',decided_at=now()
      WHERE client_id=NEW.id AND status='pending';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.tg_jf_roster_invalidate() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS clients_jf_roster_invalidate ON public.clients;
CREATE TRIGGER clients_jf_roster_invalidate
  AFTER UPDATE OF assigned_coach_id,archived,service_tier,status ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.tg_jf_roster_invalidate();

CREATE OR REPLACE FUNCTION public._jf_roster_target(_coach uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE uid uuid;
BEGIN
  SELECT c.user_id INTO uid
  FROM public.coaches c JOIN public.organization_members m ON m.user_id=c.user_id
    AND m.org_id=public.jf_org_id() AND m.status='active'
  WHERE c.id=_coach AND c.status='Active' AND NOT c.archived
    AND ((m.role='coach' AND EXISTS (SELECT 1 FROM public.user_roles u WHERE u.user_id=c.user_id AND u.role='coach'))
      OR (m.role IN ('owner','admin') AND EXISTS (SELECT 1 FROM public.user_roles u WHERE u.user_id=c.user_id AND u.role='admin')))
  FOR SHARE OF c,m;
  IF uid IS NULL THEN RAISE EXCEPTION 'That coach is not currently available'; END IF;
  RETURN uid;
END $$;
REVOKE ALL ON FUNCTION public._jf_roster_target(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public._jf_roster_target(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.jf_roster_board(_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE a record; result jsonb;
BEGIN
  SELECT * INTO a FROM public._jf_roster_actor(_actor,false);
  SELECT jsonb_build_object(
    'teamName',o.name,'ownerName',coalesce(p.full_name,'Team owner'),
    'isAdmin',a.is_admin,'selfCoachId',a.coach_id,
    'coaches',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',c.id,'name',c.full_name,'role',m.role,'avatar',coalesce(cp.avatar_url,c.profile_picture_url),
        'count',(SELECT count(*) FROM public.clients cl WHERE cl.assigned_coach_id=c.id AND public.jf_roster_client_eligible(cl))
      ) ORDER BY (m.role='owner') DESC,c.full_name)
      FROM public.organization_members m JOIN public.coaches c ON c.user_id=m.user_id
      LEFT JOIN public.profiles cp ON cp.id=c.user_id
      WHERE m.org_id=o.id AND m.status='active' AND c.status='Active' AND NOT c.archived
        AND ((m.role='coach' AND EXISTS (SELECT 1 FROM public.user_roles u WHERE u.user_id=c.user_id AND u.role='coach'))
          OR (m.role IN ('owner','admin') AND EXISTS (SELECT 1 FROM public.user_roles u WHERE u.user_id=c.user_id AND u.role='admin')))
    ),'[]'::jsonb),
    'clients',coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',cl.id,'name',cl.full_name,'coachId',cl.assigned_coach_id) ORDER BY cl.full_name)
      FROM public.clients cl WHERE public.jf_roster_client_eligible(cl)
        AND (a.is_admin OR cl.assigned_coach_id=a.coach_id)
    ),'[]'::jsonb),
    'requests',coalesce((
      SELECT jsonb_agg(q.obj ORDER BY q.pending DESC,q.created_at DESC)
      FROM (
        SELECT h.created_at,h.status='pending' AND h.created_at>now()-interval '14 days'
          AND public.jf_roster_client_eligible(cl) AND cl.assigned_coach_id IS NOT DISTINCT FROM h.from_coach_id
          AND tc.id IS NOT NULL AND tc.user_id=h.to_user_id AND tc.status='Active' AND NOT tc.archived AS pending,
          jsonb_build_object('id',h.id,'name',h.client_name,'fromName',fc.full_name,
            'toName',coalesce(tc.full_name,'Former coach'),'createdAt',h.created_at,
            'status',CASE WHEN h.status='pending' AND (h.created_at<=now()-interval '14 days'
              OR NOT public.jf_roster_client_eligible(cl) OR cl.assigned_coach_id IS DISTINCT FROM h.from_coach_id
              OR tc.id IS NULL OR tc.user_id IS DISTINCT FROM h.to_user_id OR tc.status<>'Active' OR tc.archived)
              THEN 'expired' ELSE h.status END,
            'canRespond',h.to_user_id=_actor AND h.to_coach_id=a.coach_id,
            'canCancel',h.requested_by=_actor OR a.is_admin
          ) obj
        FROM public.coach_roster_handoffs h JOIN public.clients cl ON cl.id=h.client_id
        LEFT JOIN public.coaches fc ON fc.id=h.from_coach_id LEFT JOIN public.coaches tc ON tc.id=h.to_coach_id
        WHERE h.org_id=o.id AND (a.is_admin OR h.requested_by=_actor OR h.to_user_id=_actor)
        ORDER BY pending DESC,h.created_at DESC LIMIT 100
      ) q
    ),'[]'::jsonb)
  ) INTO result
  FROM public.organizations o LEFT JOIN public.profiles p ON p.id=o.owner_user_id
  WHERE o.id=public.jf_org_id();
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.jf_roster_board(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.jf_roster_board(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.jf_roster_create_client(_actor uuid,_fields jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE a record; result jsonb; cid uuid;
BEGIN
  SELECT * INTO a FROM public._jf_roster_actor(_actor,true);
  IF a.coach_id IS NULL THEN RAISE EXCEPTION 'No active coaching roster'; END IF;
  IF length(btrim(coalesce(_fields->>'name',''))) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'A client name is required';
  END IF;
  -- Explicit allowlist: caller cannot set billing, roles, service tier, another coach,
  -- or attach an existing member. The existing prepare RPC serializes duplicate checks.
  result := public.prepare_account('client',jsonb_build_object(
    'id',(_fields->>'id')::uuid,'name',btrim(_fields->>'name'),
    'email',_fields->>'email','phone',_fields->>'phone',
    'coachingType',_fields->>'coachingType','coachId',a.coach_id,'callAccess',false
  ),_actor);
  IF result->>'kind' IS DISTINCT FROM 'client' THEN
    RAISE EXCEPTION 'An account may already exist. Ask the team owner to review it.';
  END IF;
  cid := (result->>'id')::uuid;
  IF NOT EXISTS (SELECT 1 FROM public.clients cl WHERE cl.id=cid
    AND cl.assigned_coach_id=a.coach_id AND public.jf_roster_client_eligible(cl)) THEN
    RAISE EXCEPTION 'An account may already exist. Ask the team owner to review it.';
  END IF;
  RETURN jsonb_build_object('id',cid,'existing',coalesce((result->>'existing')::boolean,false));
END $$;
REVOKE ALL ON FUNCTION public.jf_roster_create_client(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.jf_roster_create_client(uuid,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.jf_roster_request(_actor uuid,_client uuid,_to uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE a record; cl public.clients%ROWTYPE; uid uuid; h public.coach_roster_handoffs%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public._jf_roster_actor(_actor,true);
  SELECT * INTO cl FROM public.clients WHERE id=_client FOR UPDATE;
  IF cl.id IS NULL OR NOT public.jf_roster_client_eligible(cl)
    OR (NOT a.is_admin AND cl.assigned_coach_id IS DISTINCT FROM a.coach_id) THEN
    RAISE EXCEPTION 'Client is not in your eligible roster' USING ERRCODE='42501';
  END IF;
  uid := public._jf_roster_target(_to);
  IF _to IS NOT DISTINCT FROM cl.assigned_coach_id THEN RAISE EXCEPTION 'Already assigned to that coach'; END IF;
  IF uid=_actor AND NOT a.is_admin THEN RAISE EXCEPTION 'Choose another coach for a handoff'; END IF;
  UPDATE public.coach_roster_handoffs h0 SET status='expired',decided_at=now()
    WHERE h0.client_id=_client AND h0.status='pending' AND (
      h0.created_at<=now()-interval '14 days' OR h0.from_coach_id IS DISTINCT FROM cl.assigned_coach_id
      OR NOT EXISTS (SELECT 1 FROM public.coaches c WHERE c.id=h0.to_coach_id
        AND c.user_id=h0.to_user_id AND NOT c.archived AND c.status='Active'));
  SELECT * INTO h FROM public.coach_roster_handoffs WHERE client_id=_client AND status='pending';
  IF h.id IS NOT NULL THEN
    IF h.to_coach_id=_to AND h.requested_by=_actor THEN RETURN jsonb_build_object('id',h.id,'status','pending'); END IF;
    RAISE EXCEPTION 'A handoff is already pending. Cancel it before sending another.';
  END IF;
  INSERT INTO public.coach_roster_handoffs(org_id,client_id,client_name,from_coach_id,to_coach_id,to_user_id,requested_by)
    VALUES(public.jf_org_id(),_client,cl.full_name,cl.assigned_coach_id,_to,uid,_actor) RETURNING * INTO h;
  INSERT INTO public.organization_audit_log(org_id,actor_user_id,action,target_type,target_id,summary,detail)
    VALUES(public.jf_org_id(),_actor,'client.handoff_requested','client',_client,'Client handoff requested',
      jsonb_build_object('request_id',h.id,'from_coach_id',cl.assigned_coach_id,'to_coach_id',_to));
  RETURN jsonb_build_object('id',h.id,'status','pending');
END $$;
REVOKE ALL ON FUNCTION public.jf_roster_request(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.jf_roster_request(uuid,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.jf_roster_decide(_actor uuid,_id uuid,_action text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE a record; h public.coach_roster_handoffs%ROWTYPE; cl public.clients%ROWTYPE; outcome text; cid uuid;
BEGIN
  IF _action NOT IN ('accept','decline','cancel') THEN RAISE EXCEPTION 'Unknown action'; END IF;
  SELECT * INTO a FROM public._jf_roster_actor(_actor,true);
  SELECT client_id INTO cid FROM public.coach_roster_handoffs WHERE id=_id AND org_id=public.jf_org_id();
  IF cid IS NULL THEN RAISE EXCEPTION 'Request unavailable' USING ERRCODE='42501'; END IF;
  -- Same client-first lock order as creation. Check actor, status and assignment after locking.
  SELECT * INTO cl FROM public.clients WHERE id=cid FOR UPDATE;
  SELECT * INTO h FROM public.coach_roster_handoffs WHERE id=_id AND org_id=public.jf_org_id() FOR UPDATE;
  IF h.id IS NULL OR (
    (_action='cancel' AND NOT (h.requested_by=_actor OR a.is_admin))
    OR (_action IN ('accept','decline') AND (h.to_user_id<>_actor OR h.to_coach_id IS DISTINCT FROM a.coach_id))
  ) THEN RAISE EXCEPTION 'Request unavailable' USING ERRCODE='42501'; END IF;
  IF h.status<>'pending' THEN RETURN jsonb_build_object('id',h.id,'status',h.status); END IF;
  IF h.created_at<=now()-interval '14 days' OR cl.id IS NULL OR NOT public.jf_roster_client_eligible(cl)
    OR cl.assigned_coach_id IS DISTINCT FROM h.from_coach_id THEN
    outcome := 'expired';
  ELSIF _action='accept' THEN
    IF public._jf_roster_target(h.to_coach_id) IS DISTINCT FROM _actor THEN RAISE EXCEPTION 'Coach access changed'; END IF;
    -- Only update the assignment. History, billing, plans, login, agreements remain untouched.
    -- Set the decision first so the client-assignment trigger doesn't expire it.
    -- Both updates are in the same transaction and roll back together.
    UPDATE public.coach_roster_handoffs SET status='accepted',decided_at=now(),decided_by=_actor WHERE id=h.id;
    UPDATE public.clients SET assigned_coach_id=h.to_coach_id WHERE id=cl.id;
    outcome := 'accepted';
  ELSIF _action='decline' THEN outcome := 'declined';
  ELSE outcome := 'cancelled';
  END IF;
  UPDATE public.coach_roster_handoffs SET status=outcome,decided_at=now(),decided_by=_actor WHERE id=h.id;
  INSERT INTO public.organization_audit_log(org_id,actor_user_id,action,target_type,target_id,summary,detail)
    VALUES(public.jf_org_id(),_actor,'client.handoff_'||outcome,'client',h.client_id,'Client handoff '||outcome,
      jsonb_build_object('request_id',h.id,'from_coach_id',h.from_coach_id,'to_coach_id',h.to_coach_id));
  RETURN jsonb_build_object('id',h.id,'status',outcome);
END $$;
REVOKE ALL ON FUNCTION public.jf_roster_decide(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.jf_roster_decide(uuid,uuid,text) TO service_role;

COMMIT;
