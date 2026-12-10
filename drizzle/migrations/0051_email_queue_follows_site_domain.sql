-- The email queue calls the site's own domain again, not Lovable's project host.
-- 0048 moved every hook call to https://jfeffect.com/, but on 2026-12-10 Lovable's email
-- setup re-created email_queue_dispatch() and email_queue_wake() byte-identical to their
-- pre-0048 definitions, so queued email was processed by the old Lovable-hosted build
-- (Lovable Emails) instead of the Cloudflare Worker (Resend). Same change as 0048, limited
-- to what still names the old host: only the host text changes; owners, grants,
-- SECURITY DEFINER and SET clauses are kept. 0048's backup rows already hold the old
-- definitions (ON CONFLICT DO NOTHING keeps them). Idempotent: a second run finds nothing.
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
    RAISE EXCEPTION 'email queue host repoint incomplete';
  END IF;
END
$repoint$;
