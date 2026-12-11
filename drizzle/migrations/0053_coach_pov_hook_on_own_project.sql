-- Coach POV ("View as" a coach) needs PostgREST to run
-- public.coach_pov_scope_request() before every request (0035). That switch is
-- a setting on the authenticator role, and role settings are global: a
-- database dump doesn't carry them, so the restore into the own Supabase
-- project (Dec 11 2026) left it off. Every scoped read then came back without
-- the proof header and the app refused it ("POV-SCOPE_PROOF-200").
-- Same guard as 0035: never replace another release's pre-request hook.
DO $$
BEGIN
 IF to_regprocedure('public.coach_pov_scope_request()') IS NULL THEN
  RAISE EXCEPTION 'public.coach_pov_scope_request() is missing';
 END IF;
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
