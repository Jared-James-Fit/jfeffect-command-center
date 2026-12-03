-- Athlete Intelligence: the background read never sits stuck (Dec 2 2026).
--
--  * A source put back in the queue (Read again, Edit file details, the athlete
--    allowing AI, a restore) is touched as it's queued, so the worker (which
--    only takes sources touched in the last week) always takes it. The app sets
--    updated_at itself too; this is the guard for any other writer.
--  * The due check the pg_cron job asks first (athlete_intel_due) matches the
--    worker (src/lib/athlete-intel/source-status.ts): a queued source within
--    the same week the worker looks at (it was 3 days against the worker's 7);
--    a source waiting for AI permission is checked again every 10 minutes for
--    60 days after it was added (the worker reads nothing and calls no model
--    for a check that's still refused); an upload nobody finished is settled
--    after 6 hours; and a read nothing got to for a week is stopped with Read
--    again instead of "Reading…" for good.
--
-- No data changes. Rollback: drop the trigger and function below, and put
-- athlete_intel_due back as 20270604090000_athlete_intelligence.sql has it.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.tg_athlete_intel_source_requeue_touch()
RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF NEW.status = 'queued' AND OLD.status IS DISTINCT FROM 'queued' THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.tg_athlete_intel_source_requeue_touch() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS athlete_intel_source_requeue_touch ON public.athlete_intel_sources;
CREATE TRIGGER athlete_intel_source_requeue_touch
  BEFORE UPDATE OF status ON public.athlete_intel_sources
  FOR EACH ROW EXECUTE FUNCTION public.tg_athlete_intel_source_requeue_touch();

-- the due check's statuses, so it stays an index lookup
CREATE INDEX IF NOT EXISTS athlete_intel_sources_due_idx ON public.athlete_intel_sources (status, updated_at)
  WHERE status IN ('uploading', 'queued', 'reading', 'waiting_ai', 'waiting_consent');

CREATE OR REPLACE FUNCTION public.athlete_intel_due()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM public.athlete_intel_sources
                  WHERE (status = 'queued' AND updated_at > now() - interval '7 days')
                     OR (status = 'reading' AND updated_at < now() - interval '4 minutes' AND updated_at > now() - interval '7 days')
                     OR (status = 'waiting_ai' AND coalesce(retry_at, updated_at) <= now() AND updated_at > now() - interval '7 days')
                     -- a read nothing got to for a week: stopped with Read again
                     OR (status IN ('queued', 'reading', 'waiting_ai') AND updated_at <= now() - interval '7 days')
                     -- waiting for AI permission: checked again every 10 minutes
                     OR (status = 'waiting_consent' AND coalesce(retry_at, updated_at + interval '10 minutes') <= now()
                         AND created_at > now() - interval '60 days')
                     -- an upload nobody finished
                     OR (status = 'uploading' AND created_at < now() - interval '6 hours')
                     OR (status = 'deleted' AND deleted_at < now() - interval '30 days'))
      OR EXISTS (SELECT 1 FROM public.athlete_intel_file_tombstones);
$$;
REVOKE ALL ON FUNCTION public.athlete_intel_due() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.athlete_intel_due() TO service_role, postgres;
