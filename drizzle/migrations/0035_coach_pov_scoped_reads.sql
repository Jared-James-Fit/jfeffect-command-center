-- Read-only PostgREST workspace transport. Ordinary requests are untouched.
-- The signed-in administrator stays the actor. Only the database transaction's
-- effective read identity changes after checking the live, expiring grant.
-- Never accept an arbitrary target ID or issue a target authentication token.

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
     OR headers ? 'x-jf-admin-view'
  THEN
    RAISE EXCEPTION 'Coach POV is read-only' USING ERRCODE='42501';
  END IF;
  s := public._coach_pov_require(grant_id::uuid);
  -- Internal transaction-local claims only, never a JWT or Auth session.
  -- The MFA decision is the verified administrator's delegated read grant.
  -- Do not copy the actor's session_id, email, user metadata or privileges.
  scoped_claims := jsonb_build_object(
    'sub',s.coach_user_id,'role','authenticated','aal','aal2',
    'jf_coach_pov',s.id,'jf_pov_actor',s.actor_user_id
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
REVOKE ALL ON FUNCTION public.coach_pov_scope_request() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.coach_pov_scope_request() TO anon, authenticated, service_role;
--> statement-breakpoint
-- A probe confirms the effective identity in the same scoped REST path
-- the coach workspace uses. The grant is not valid outside this transaction.
CREATE OR REPLACE FUNCTION public.coach_pov_read_identity()
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
 SELECT CASE WHEN current_setting('transaction_read_only')='on'
              AND auth.jwt() ? 'jf_coach_pov'
   THEN jsonb_build_object('coachUserId',auth.uid(),'sessionId',auth.jwt()->>'jf_coach_pov')
   ELSE NULL END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.coach_pov_read_identity() FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.coach_pov_read_identity() TO authenticated;
--> statement-breakpoint
-- Do not replace a pre-existing application-wide hook. The migration must
-- fail instead of silently changing another release's authentication behavior.
DO $$
BEGIN
 IF EXISTS (
  SELECT 1 FROM pg_db_role_setting cfg
  JOIN pg_roles r ON r.oid=cfg.setrole
  CROSS JOIN LATERAL unnest(cfg.setconfig) AS entry(value)
  WHERE r.rolname='authenticator'
    AND entry.value LIKE 'pgrst.db_pre_request=%'
    AND entry.value <> 'pgrst.db_pre_request=public.coach_pov_scope_request'
 ) THEN RAISE EXCEPTION 'Existing PostgREST pre-request hook: review before installing coach POV'; END IF;
END;
$$;
--> statement-breakpoint
ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.coach_pov_scope_request';
--> statement-breakpoint
NOTIFY pgrst, 'reload config';
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
