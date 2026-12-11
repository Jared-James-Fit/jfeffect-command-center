#!/usr/bin/env bash
# After restore.sh: re-creates the old project's scheduled jobs (pg_cron) and
# Vault secrets in the new project, which the restore deliberately leaves out.
#
#   MODE=rehearsal  jobs created INACTIVE, Vault left empty, and the copy's push
#                   subscriptions cleared, so nothing in the rehearsal copy can
#                   run a job, call the live app with a valid secret, or buzz a
#                   real client's phone if staging is pointed at it.
#   MODE=cutover    jobs active except those named in JOBS_OFF; Vault gets
#                   fresh random cron_hook_secret and payment_reminder_hook_secret
#                   (the app reads both from the database it points at, via RPC)
#                   and email_queue_service_role_key = the new project's service
#                   key (what the app's queue processor compares against).
#
# Why JOBS_OFF and not the export's flags: the cutover freeze switches every job
# off on the old project before its export, so the export's flags are all false.
# JOBS_OFF is the comma-separated list of jobs that were off before the freeze
# (read from the old project then), or "none". Every name must exist in the export.
#
# Jobs are created and set active/inactive in one transaction, so in a
# rehearsal no job is ever live, not even for a second. Prints names and
# counts only; no secret value is ever printed.
#
# Usage: jobs-and-vault.sh <dir holding the export>
# Env:   NEW_DB, PG_BIN, MODE; for cutover also SERVICE_KEY and JOBS_OFF.
set -euo pipefail
PGR="$PG_BIN/pg_restore"
PSQL=("$PG_BIN/psql" "$NEW_DB" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse)
case "${MODE:-}" in rehearsal|cutover) ;; *) echo "::error::MODE must be rehearsal or cutover"; exit 1;; esac
cd "$1"
# restore.sh leaves its working files here too: test each file, never let a non-match end the loop as an error.
dump=$(for f in $(find . -type f); do if file -b "$f" | grep -q 'PostgreSQL custom database dump'; then echo "$f"; fi; done | head -1)
[ -n "$dump" ] || { echo "::error::no custom-format dump found"; exit 1; }
t0=$(date +%s)

# The export's cron.job rows, loaded into a side table (same columns as pg_cron 1.6).
"$PGR" -a -n cron -t job -f jobs.sql "$dump"
grep -q '^COPY cron.job ' jobs.sql || { echo "::error::the export has no cron.job data"; exit 1; }
sed -i 's/^COPY cron\.job /COPY backend_move.cron_job /' jobs.sql
{
  echo "create schema if not exists backend_move;"
  echo "drop table if exists backend_move.cron_job;"
  echo "create table backend_move.cron_job (jobid bigint, schedule text, command text, nodename text, nodeport int,"
  echo "  database text, username text, active boolean, jobname text);"
  cat jobs.sql
} > load.sql
"${PSQL[@]}" -f load.sql >/dev/null
shred -u jobs.sql load.sql

existing=$("${PSQL[@]}" -At -c "select count(*) from cron.job")
[ "$existing" = 0 ] || { echo "::error::the new project already has $existing scheduled jobs; refusing"; exit 1; }

live=$([ "$MODE" = cutover ] && echo true || echo false)
off=""
if [ "$MODE" = cutover ]; then
  [ -n "${JOBS_OFF:-}" ] || { echo "::error::JOBS_OFF is required for cutover (job names, or none)"; exit 1; }
  [ "$JOBS_OFF" = none ] || off="$JOBS_OFF"
  [[ "$off" =~ ^[A-Za-z0-9_,-]*$ ]] || { echo "::error::JOBS_OFF may hold job names and commas only"; exit 1; }
  unknown=$("${PSQL[@]}" -At -c "select string_agg(n, ', ') from unnest(string_to_array('$off', ',')) n
    where n <> '' and n not in (select jobname from backend_move.cron_job where jobname is not null)")
  [ -z "$unknown" ] || { echo "::error::JOBS_OFF names jobs the export doesn't have: $unknown"; exit 1; }
fi
"${PSQL[@]}" -1 <<SQL
do \$\$
declare r record; id bigint;
begin
  for r in select * from backend_move.cron_job order by jobid loop
    if r.jobname is not null then
      id := cron.schedule(r.jobname, r.schedule, r.command);
    else
      id := cron.schedule(r.schedule, r.command);
    end if;
    perform cron.alter_job(id, active := ($live and coalesce(r.jobname, '') <> all (string_to_array('$off', ','))));
  end loop;
end \$\$;
SQL

if [ "$MODE" = rehearsal ]; then
  "${PSQL[@]}" -1 -c "delete from public.push_notification_queue; delete from public.push_subscriptions;"
  echo "  Rehearsal: push subscriptions and queued pushes cleared in the copy; Vault left empty"
else
  [ -n "${SERVICE_KEY:-}" ] || { echo "::error::SERVICE_KEY is required for cutover"; exit 1; }
  "${PSQL[@]}" -1 -o /dev/null <<'SQL'
\getenv svc SERVICE_KEY
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'cron_hook_secret')
  where not exists (select 1 from vault.secrets where name = 'cron_hook_secret');
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'payment_reminder_hook_secret')
  where not exists (select 1 from vault.secrets where name = 'payment_reminder_hook_secret');
select vault.create_secret(:'svc', 'email_queue_service_role_key')
  where not exists (select 1 from vault.secrets where name = 'email_queue_service_role_key');
SQL
fi

"${PSQL[@]}" -At -c "select '  jobs in export: '||(select count(*) from backend_move.cron_job)
  ||' (active there: '||(select count(*) from backend_move.cron_job where active)||')'
  ||'; created: '||(select count(*) from cron.job)
  ||'; active now: '||(select count(*) from cron.job where active)
  ||'; names match: '||(select count(*) = 0 from (select jobname, schedule, command from backend_move.cron_job
      except select jobname, schedule, command from cron.job) d)
  ||'; vault secrets: '||(select count(*) from vault.secrets)"
"${PSQL[@]}" -c "drop table backend_move.cron_job"
echo "  [timing] jobs and vault ($MODE): $(( $(date +%s) - t0 ))s"
