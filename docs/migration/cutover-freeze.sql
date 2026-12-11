-- Backend move: write freeze on the OLD (Lovable Cloud) database, and its undo.
-- Run each block as plain SQL through the no-credit query tool, only inside the
-- Gate 3-approved cutover window. Checked read-only on 2026-12-11: the tool runs
-- as `postgres`, which owns the database and has ADMIN on `authenticator`.

-- 0. BEFORE: record what must come back (paste the result into the ledger).
select string_agg(jobname, ',' order by jobname) filter (where not active) as jobs_off,
       count(*) filter (where active) as jobs_on,
       (select rolcanlogin from pg_roles where rolname = 'authenticator') as authenticator_login
from cron.job;
-- Expected today: jobs_off = forms-scheduled-send-worker, jobs_on = 68, authenticator_login = true.

-- 1. FREEZE (after the Worker is in maintenance mode).
select count(cron.alter_job(jobid, active := false)) as jobs_switched_off from cron.job where active;
alter role authenticator nologin;
select count(pg_terminate_backend(pid)) as api_connections_closed
from pg_stat_activity where usename = 'authenticator' and pid <> pg_backend_pid();

-- 2. CHECK the freeze held (run again a minute later: both must stay 0 / false).
select (select count(*) from cron.job where active) as jobs_active,
       (select rolcanlogin from pg_roles where rolname = 'authenticator') as authenticator_login,
       (select count(*) from pg_stat_activity where usename = 'authenticator') as api_connections;

-- 3. UNDO (rollback only: puts the old project back exactly as in step 0).
--    FIRST run backend-move step `jobs-off` (new database's jobs off), so the
--    two backends never run scheduled jobs at the same time.
alter role authenticator login;
select count(cron.alter_job(jobid, active := true)) as jobs_switched_on
from cron.job where not active and jobname <> all (string_to_array('forms-scheduled-send-worker', ','));

-- 4. AFTER the switch: files uploaded to the old project during the window
--    (Storage isn't locked by step 1). Anything listed is copied across by hand.
-- select bucket_id, name, created_at from storage.objects where created_at > '<export time>' order by created_at;

-- 5. RECONCILE files (run the same query on the OLD database here and on the
--    NEW one with psql; every row must match). Size and MD5 come from each
--    object's metadata; copy-files already checked each file's bytes.
-- select bucket_id, count(*) files, sum((metadata->>'size')::bigint) bytes,
--        md5(string_agg(name || ':' || coalesce(metadata->>'eTag',''), ',' order by name)) fingerprint
-- from storage.objects group by bucket_id order by bucket_id;
