-- Two-step sign-in off for every login (founder's call, Dec 11 2026: the
-- confirm screen and its codes kept locking the founder out after the
-- backend move). A password alone signs in again, as it did before 0024.
--
-- Only the checks change; nothing is dropped. two_step_methods,
-- two_step_codes, the trusted devices and auth.mfa_factors stay as they are,
-- so turning it back on is putting the earlier definitions back
-- (supabase/migrations/20270512090000_two_step_sms_passkeys.sql, 0034).
-- Same signatures, so every policy and function that calls these keeps its
-- grants and just stops refusing.

-- No login counts as having two-step.
CREATE OR REPLACE FUNCTION public.two_step_login_has(_uid uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT false;
$function$;
--> statement-breakpoint

-- Every caller's session is good enough for its role (inbox, finance, role checks).
CREATE OR REPLACE FUNCTION public.caller_mfa_ok(_uid uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT true;
$function$;
--> statement-breakpoint

-- The server's guard (mfa-guard.server.ts) reads this list: empty, it refuses no one.
CREATE OR REPLACE FUNCTION public.mfa_enforced_logins()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT NULL::uuid WHERE false;
$function$;
--> statement-breakpoint

-- "View as" a coach: a signed-in admin with a live session, no confirmed-session step.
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
   AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = auth.uid() AND r.role = 'admin');
$$;
