-- Retire the Google Drive archive (Lovable's Drive connector). Files and backups
-- are now copied nightly to the jfeffect-backups R2 bucket (storage-backup
-- workflow), checked by MD5; the 22 Drive-only clips are copied there too.
-- Only the two Drive archive schedules go: no table, row or file changes.
DO $$
BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job
   WHERE jobname IN ('lift-archive-tick-2m', 'media-archive-nightly');
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname IN ('lift-archive-tick-2m', 'media-archive-nightly')) THEN
    RAISE EXCEPTION 'drive archive jobs still scheduled';
  END IF;
END $$;
