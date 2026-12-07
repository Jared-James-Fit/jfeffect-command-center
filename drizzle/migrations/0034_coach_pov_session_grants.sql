-- Dedicated coach POV grants. No global PostgREST hooks, no role changes,
-- no user credentials and no change to the existing client POV ledger.
-- Deploy only via the reviewed, recorded migration path.

CREATE TABLE IF NOT EXISTS public.coach_pov_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL,
  actor_session_id uuid NOT NULL,
  coach_id uuid NOT NULL,
  coach_user_id uuid NOT NULL,
  coach_name text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  end_reason text,
  CONSTRAINT coach_pov_distinct_identity CHECK (actor_user_id <> coach_user_id),
  CONSTRAINT coach_pov_lifetime CHECK (expires_at > started_at AND expires_at <= started_at + interval '30 minutes'),
  CONSTRAINT coach_pov_end_state CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
--> statement-breakpoint
ALTER TABLE public.coach_pov_sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON TABLE public.coach_pov_sessions FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON TABLE public.coach_pov_sessions TO service_role;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS coach_pov_one_open_per_login
  ON public.coach_pov_sessions (actor_session_id) WHERE ended_at IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS coach_pov_actor_history
  ON public.coach_pov_sessions (actor_user_id, started_at DESC);
--> statement-breakpoint

-- A verified, live administrator session. A cached role or client-supplied
-- target identity is not sufficient. The owner's actual MFA is checked;
-- the target's own MFA state is never changed or fabricated.
CREATE OR REPLACE FUNCTION public._coach_pov_actor_ok()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
 SELECT auth.uid() IS NOT NULL
   AND public.jwt_session_id() IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM auth.sessions s JOIN auth.users u ON u.id = s.user_id
     WHERE s.id = public.jwt_session_id() AND s.user_id = auth.uid()
       AND (s.not_after IS NULL OR s.not_after > now())
       AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now())
   )
   AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = auth.uid() AND r.role = 'admin')
   AND (
      coalesce(auth.jwt()->>'aal','') = 'aal2'
      OR public.two_step_session_live(auth.uid(), public.jwt_session_id())
   );
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public._coach_pov_actor_ok() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint

-- Re-evaluate this mapping on each use, not just when opening the view.
CREATE OR REPLACE FUNCTION public._coach_pov_target_ok(_coach uuid, _target uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
 SELECT _target IS NOT NULL AND _target <> auth.uid()
   AND EXISTS (
     SELECT 1 FROM public.coaches c JOIN auth.users u ON u.id = c.user_id
     WHERE c.id = _coach AND c.user_id = _target
       AND c.status = 'Active' AND NOT c.archived
       AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now())
   )
   AND (SELECT count(*) FROM public.coaches c
        WHERE c.user_id = _target AND NOT c.archived AND c.status = 'Active') = 1
   AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = _target AND r.role = 'coach')
   AND NOT EXISTS (
     SELECT 1 FROM public.user_roles r WHERE r.user_id = _target
       AND r.role::text NOT IN ('coach','client')
   )
   AND NOT EXISTS (SELECT 1 FROM public.business_owners b WHERE b.user_id = _target);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public._coach_pov_target_ok(uuid,uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public._coach_pov_state(_row public.coach_pov_sessions)
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
 SELECT jsonb_build_object('id', _row.id, 'coachId', _row.coach_id,
   'coachUserId', _row.coach_user_id, 'name', _row.coach_name,
   'expiresAt', _row.expires_at, 'mode', 'view');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public._coach_pov_state(public.coach_pov_sessions) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.coach_pov_start(_coach uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  actor uuid := auth.uid();
  actor_session uuid := public.jwt_session_id();
  target uuid;
  target_name text;
  result public.coach_pov_sessions;
BEGIN
  IF NOT coalesce(public._coach_pov_actor_ok(),false) THEN
    RAISE EXCEPTION 'Coach POV unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT c.user_id,c.full_name INTO target,target_name FROM public.coaches c WHERE c.id = _coach;
  IF NOT coalesce(public._coach_pov_target_ok(_coach,target),false) THEN
    RAISE EXCEPTION 'Coach POV unavailable' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(actor_session::text, 43791));
  -- Retain previous records rather than deleting the audit history.
  UPDATE public.coach_pov_sessions SET ended_at=now(),end_reason='replaced'
    WHERE actor_session_id=actor_session AND actor_user_id=actor AND ended_at IS NULL;
  INSERT INTO public.coach_pov_sessions
    (actor_user_id,actor_session_id,coach_id,coach_user_id,coach_name,expires_at)
    VALUES(actor,actor_session,_coach,target,target_name,now()+interval '20 minutes')
    RETURNING * INTO result;
  RETURN public._coach_pov_state(result);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.coach_pov_start(uuid) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.coach_pov_start(uuid) TO authenticated;
--> statement-breakpoint

-- All scoped reads must go through this check. No fallback to the caller's
-- unscoped admin data on any failed, revoked, or expired session.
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
  IF NOT FOUND OR NOT coalesce(public._coach_pov_target_ok(s.coach_id,s.coach_user_id),false) THEN
    RAISE EXCEPTION 'Coach POV unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN s;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public._coach_pov_require(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.coach_pov_check(_session uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
 SELECT public._coach_pov_state(public._coach_pov_require(_session));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.coach_pov_check(uuid) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.coach_pov_check(uuid) TO authenticated;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.coach_pov_end(_session uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  -- Closing your own grant is allowed even if your staff role has changed.
  -- It cannot close someone else's grant or reveal its existence.
  UPDATE public.coach_pov_sessions SET ended_at=now(),end_reason='exit'
    WHERE id=_session AND actor_user_id=auth.uid()
      AND actor_session_id=public.jwt_session_id() AND ended_at IS NULL;
  RETURN FOUND;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.coach_pov_end(uuid) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.coach_pov_end(uuid) TO authenticated;
--> statement-breakpoint

-- First data read: the same active-coach assignment/handling scope as the
-- existing coached_client_ids function, but explicitly parameterized by the
-- verified target. No other coach's client, personal login, or admin fallback.
-- Keep the projection minimal; other screens require their own parity tests.
CREATE OR REPLACE FUNCTION public.coach_pov_roster(_session uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  s public.coach_pov_sessions := public._coach_pov_require(_session);
  result jsonb;
BEGIN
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
REVOKE ALL ON FUNCTION public.coach_pov_roster(uuid) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.coach_pov_roster(uuid) TO authenticated;
