# Backup and restore (Phase 2: Lovable Cloud → your own Supabase)

Measured 2026-12-09 (read-only queries): PostgreSQL **17.6**; database 1.44 GB, of which **1.23 GB is `cron.job_run_details`** (old cron logs, safe to exclude) and ~210 MB is real data; **52 logins** (all email + password, 1 MFA factor); **12.4 GB of files** in 1,481 objects across 28 buckets (largest: `message-attachments` 6.1 GB, `lift-videos` 4.0 GB, `progress-media` 1.1 GB; biggest single file 369 MB); 70 cron jobs; extensions `pg_cron, pg_net, pgmq, supabase_vault, pgcrypto, uuid-ossp, citext, pg_trgm, unaccent, fuzzystrmatch, pg_stat_statements`; Vault secrets `cron_hook_secret`, `payment_reminder_hook_secret`, `email_queue_service_role_key`. Only **9 stored absolute backend URLs** (`messages.attachments` 7, `chat_sounds.media_url` 2).

## What Lovable's export does and doesn't include

Lovable's export (`.backup`, PostgreSQL custom format, zstd; restore with `pg_restore` 16+ built with zstd) holds schema, data, `auth.users` with password hashes. It does **not** include Storage files, Edge Function code (`supabase/functions/sync-discount-code-to-stripe` is in Git), secrets, or Auth settings (redirect URLs, SMTP, the auth email hook). Everyone must sign in again after the switch (password unchanged).

## Rehearsal (isolated staging project; never with cron or webhooks on)

1. Create Supabase project `jfeffect-staging`, region `ca-central-1` (Canada; current data is 96% Canadian users), Postgres 17.
2. Right after restoring (step 4), on staging only: `UPDATE cron.job SET active = false;` so no job ever calls production hooks. Do it in the same session as the restore.
3. Download the Lovable export (Lovable → Cloud → Database → Export; one per 24 h). Store it encrypted (`age` or an encrypted volume), never in Git or the repo folder.
4. `pg_restore --no-owner --no-privileges --exclude-table-data=cron.job_run_details -d "$STAGING_DB_URL" export.backup` and time it.
5. Storage: copy every bucket with the S3-compatible API (source keys from Lovable if available; otherwise a service-role script listing and streaming objects). Verify per bucket: object count and total bytes equal the numbers above (`SELECT bucket_id, count(*), sum((metadata->>'size')::bigint) FROM storage.objects GROUP BY 1`).
6. Checks: row counts per table equal; `auth.users` = 52; sign in with a test login; RLS denial cases (`supabase/tests`); cron jobs present but inactive; 9 stored URLs rewritten by `UPDATE … replace(old_host, new_host)`.
7. Record every duration in docs/migration-ledger.md. That sum is the maintenance window.
8. Delete the staging project's data (or the whole project) once verified.

## Cutover (single writer, maintenance mode)

1. Announce a window. Put the app in maintenance (writes off).
2. Old backend: `UPDATE cron.job SET active = false;` (pg_cron) and stop the email queue. From here the old backend makes no writes.
3. Final export → restore → storage delta sync → checks from the rehearsal.
4. New backend: point Vault secrets, enable cron jobs.
5. Swap the Worker's `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY` and the `.env` `VITE_SUPABASE_*` values; deploy.
6. Smoke test, then lift maintenance.
7. Keep an encrypted offline copy of the final export for 30 days; turn on daily backups (included in Pro) and decide on PITR.

Rollback before step 6: re-enable cron on the old backend and redeploy the old Worker version (`wrangler rollback`). After writes resume on the new backend, rolling back loses those writes, so decide within the smoke test.
