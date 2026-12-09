-- Apply only via an authorized migration runner after the Calls & Meetings schema migration.
-- Do not retrieve or expose the protected credential. Keep the release guard disabled until both migrations are verified.

-- 9. Suggestions and form reminders: an hourly sweep (:23, off the busy minutes) --
DO $$
BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'meeting-suggestions-tick';
  PERFORM cron.schedule(
    'meeting-suggestions-tick',
    '23 * * * *',
    $cmd$
    SELECT net.http_post(
      url := 'https://project--5f1f340c-5afa-4262-90c8-1f9406568c6c.lovable.app/api/public/hooks/meeting-suggestions-tick',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_hook_secret')),
      body := '{}'::jsonb,
      timeout_milliseconds := 120000
    ) WHERE EXISTS (SELECT 1 FROM public.clients WHERE service_tier = 'coaching' AND coalesce(archived, false) = false);
    $cmd$
  );
END $$;

