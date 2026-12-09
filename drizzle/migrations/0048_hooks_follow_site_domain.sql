-- Database -> app hook calls follow the site's own domain, not Lovable's project host.
-- Before: 40 pg_cron jobs and 14 public functions POST to
--   https://project--5f1f340c-5afa-4262-90c8-1f9406568c6c.lovable.app/api/public/hooks/...
-- After: the same paths on https://jfeffect.com/, which serves the same app today and keeps
-- serving it after hosting moves off Lovable (docs/migration-ledger.md, section 6).
-- Only the host text changes. Schedules, headers (x-hook-secret from Vault), bodies, owners,
-- grants, SECURITY DEFINER and SET clauses are kept. Every replaced definition is kept in
-- public.hook_host_repoint_backup first, for rollback. Idempotent: a second run finds nothing.
CREATE TABLE IF NOT EXISTS public.hook_host_repoint_backup (
  kind text NOT NULL CHECK (kind IN ('cron', 'function')),
  name text NOT NULL,
  old_definition text NOT NULL,
  repointed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, name)
);
--> statement-breakpoint
ALTER TABLE public.hook_host_repoint_backup ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.hook_host_repoint_backup FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
DO $repoint$
DECLARE
  old_host constant text := 'https://project--5f1f340c-5afa-4262-90c8-1f9406568c6c.lovable.app/';
  new_host constant text := 'https://jfeffect.com/';
  r record;
  def text;
BEGIN
  FOR r IN
    SELECT jobid, coalesce(jobname, jobid::text) AS name, command
    FROM cron.job
    WHERE strpos(command, old_host) > 0
  LOOP
    INSERT INTO public.hook_host_repoint_backup (kind, name, old_definition)
    VALUES ('cron', r.name, r.command)
    ON CONFLICT (kind, name) DO NOTHING;
    PERFORM cron.alter_job(r.jobid, command := replace(r.command, old_host, new_host));
  END LOOP;

  FOR r IN
    SELECT p.oid
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
      AND strpos(p.prosrc, old_host) > 0
  LOOP
    def := pg_get_functiondef(r.oid);
    INSERT INTO public.hook_host_repoint_backup (kind, name, old_definition)
    VALUES ('function', r.oid::regprocedure::text, def)
    ON CONFLICT (kind, name) DO NOTHING;
    EXECUTE replace(def, old_host, new_host);
  END LOOP;

  IF EXISTS (SELECT 1 FROM cron.job WHERE strpos(command, old_host) > 0)
     OR EXISTS (
       SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND strpos(p.prosrc, old_host) > 0
     ) THEN
    RAISE EXCEPTION 'hook host repoint incomplete';
  END IF;
END
$repoint$;
