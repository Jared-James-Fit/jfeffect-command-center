-- Access apart from billing (Dec 2, 2026).
--
-- * client_access_overrides: the admin's say over a client's access, apart from
--   whatever they pay: 'complimentary' (coaching stays on with nothing billed)
--   or 'keep_access' (never moved to the free app on its own, e.g. while a
--   renewal is being sorted out). One live row per client; ended rows are kept.
-- * client_access_events: every access decision (an override set or ended, an
--   automatic move to Free scheduled, kept or applied). Append-only.
-- * app_settings 'access_auto_free': the automatic move to Free once paid access
--   ends with nothing else covering coaching. 'since' is today, so nobody is
--   moved for anything that ended before this shipped.
--
-- Both tables are read by the admin and a client's own coach; only the server
-- writes them (no write policies). Nothing here changes a sale, a charge or a
-- subscription, and no existing client's access changes.
SET lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.client_access_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  mode text NOT NULL CHECK (mode IN ('complimentary', 'keep_access')),
  reason text CHECK (reason IS NULL OR char_length(reason) <= 500),
  ends_on date,
  set_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS client_access_overrides_one_live
  ON public.client_access_overrides (client_id) WHERE revoked_at IS NULL;
ALTER TABLE public.client_access_overrides ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Staff read access overrides" ON public.client_access_overrides;
CREATE POLICY "Staff read access overrides" ON public.client_access_overrides
  FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::app_role)) OR client_id IN (SELECT public.coached_client_ids()));
REVOKE INSERT, UPDATE, DELETE ON public.client_access_overrides FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.client_access_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('override_set', 'override_ended', 'auto_free_scheduled', 'auto_free_kept', 'auto_free_applied', 'moved_to_free')),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_access_events_client_idx ON public.client_access_events (client_id, created_at DESC);
ALTER TABLE public.client_access_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Staff read access events" ON public.client_access_events;
CREATE POLICY "Staff read access events" ON public.client_access_events
  FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::app_role)) OR client_id IN (SELECT public.coached_client_ids()));
REVOKE INSERT, UPDATE, DELETE ON public.client_access_events FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.tg_client_access_events_keep()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  -- the record is never rewritten; it goes only with the client (account purge)
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM public.clients WHERE id = OLD.client_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'client_access_events is append-only' USING ERRCODE = '42501';
END $$;
DROP TRIGGER IF EXISTS client_access_events_keep ON public.client_access_events;
CREATE TRIGGER client_access_events_keep BEFORE UPDATE ON public.client_access_events
  FOR EACH ROW EXECUTE FUNCTION public.tg_client_access_events_keep();

INSERT INTO public.app_settings (key, value)
SELECT 'access_auto_free', json_build_object('enabled', true, 'grace_days', 3,
  'since', to_char((now() AT TIME ZONE 'America/Winnipeg')::date, 'YYYY-MM-DD'))::text
WHERE NOT EXISTS (SELECT 1 FROM public.app_settings WHERE key = 'access_auto_free');

SELECT public.rls_evaluate_once('client_access_overrides');
SELECT public.rls_evaluate_once('client_access_events');

-- The daily look for paid access that ran out with nothing else covering
-- coaching: schedules the move to Free (after the grace days); the plan tick
-- applies it on its day, reading everything again first. 8:23 AM Winnipeg.
DO $$
BEGIN
  PERFORM cron.unschedule('access-expiry-scan') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'access-expiry-scan');
  PERFORM cron.schedule('access-expiry-scan', '23 14 * * *', $cmd$
    SELECT net.http_post(
      url := 'https://project--5f1f340c-5afa-4262-90c8-1f9406568c6c.lovable.app/api/public/hooks/plan-changes-tick',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-hook-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_hook_secret' LIMIT 1)),
      body := '{"scan":"access"}'::jsonb,
      timeout_milliseconds := 120000);
  $cmd$);
END $$;
