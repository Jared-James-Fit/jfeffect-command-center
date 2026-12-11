#!/usr/bin/env bash
# Restores a Lovable Cloud database export into the new Supabase project, all
# or nothing (one transaction: any error leaves the new project as it was),
# then checks every restored table's row count against the export itself.
# Prints names, counts and timings only, never row contents; errors are
# shortened to the statement that failed with quoted values blanked.
#
# Usage: restore.sh <dir holding the export>
# Env:   NEW_DB   connection string of the new project (postgres role)
#        PG_BIN   PostgreSQL 18 client binaries (pg_restore, psql)
#        QUEUES   queue names to re-create empty, space-separated
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
PGR="$PG_BIN/pg_restore"
PSQL=("$PG_BIN/psql" "$NEW_DB" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse)
cd "$1"
dump=$(for f in $(find . -type f); do if file -b "$f" | grep -q 'PostgreSQL custom database dump'; then echo "$f"; fi; done | head -1)
[ -n "$dump" ] || { echo "::error::no custom-format dump found"; exit 1; }
t0=$(date +%s); lap() { echo "  [timing] $1: $(( $(date +%s) - t0 ))s"; t0=$(date +%s); }

echo "== Target"
"${PSQL[@]}" -At -c "select json_build_object(
  'version', current_setting('server_version'),
  'version_num', current_setting('server_version_num')::int,
  'schemas', coalesce((select json_agg(nspname) from pg_namespace), '[]'),
  'tables', coalesce((select json_agg(n.nspname||'.'||c.relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace
              where c.relkind in ('r','p') and n.nspname not in ('pg_catalog','information_schema')), '[]'),
  'triggers', coalesce((select json_agg(n.nspname||'.'||c.relname||' '||t.tgname) from pg_trigger t
              join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where not t.tgisinternal), '[]'),
  'policies', coalesce((select json_agg(schemaname||'.'||tablename||' '||policyname) from pg_policies), '[]'),
  'publications', coalesce((select json_agg(pubname) from pg_publication), '[]'),
  'extensions', coalesce((select json_agg(extname||' '||extversion) from pg_extension), '[]'),
  'public_tables', (select count(*) from pg_tables where schemaname='public'),
  'auth_users', (select count(*) from auth.users),
  'cron_on', (select count(*) from pg_extension where extname='pg_cron'))" > target.json
python3 -I - target.json <<'PY'
import json, sys
t = json.load(open(sys.argv[1]))
print(f"  PostgreSQL {t['version']}; extensions: {', '.join(sorted(t['extensions']))}")
print(f"  public tables {t['public_tables']}, auth.users {t['auth_users']}, pg_cron installed: {bool(t['cron_on'])}")
if t["version_num"] // 10000 != 17:
    sys.exit(f"::error::the new project runs PostgreSQL {t['version']}, not 17; refusing to restore")
if t["public_tables"] or t["auth_users"]:
    sys.exit("::error::the new project is not empty; refusing to restore over it")
PY
lap 'target check'

echo "== Plan"
"$PGR" -l "$dump" > toc.txt
# Object names only (the TOC holds no row data), kept in the log so the
# filter can be re-checked offline.
grep -v '^;' toc.txt | sed 's/^/  TOC /'
python3 -I "$HERE/restore-filter.py" toc.txt target.json list.txt
"$PGR" --no-owner -L list.txt -f restore.sql "$dump"
echo "  restore script: $(wc -l < restore.sql) lines"
# Rows per table, counted from the export's own COPY blocks.
awk '/^COPY / { t=$2; n=0; inblk=1; next } inblk && /^\\\.$/ { print t, n; inblk=0; next } inblk { n++ }' restore.sql > expected.txt
echo "  $(wc -l < expected.txt) tables carry rows: $(awk '{s+=$2} END {print s+0}' expected.txt) rows in all"
{
  echo "SET statement_timeout = 0;"
  echo "SET lock_timeout = 0;"
  echo "SET client_min_messages = warning;"
  echo "SET session_replication_role = replica;"
  # Queues first (empty), so the app's triggers on queue tables can be made.
  echo "CREATE EXTENSION IF NOT EXISTS pgmq;"
  for q in ${QUEUES:-}; do echo "SELECT pgmq.create('$q');"; done
} > pre.sql
echo "RESET session_replication_role;" > post.sql
# Roles the export grants to but the new project lacks (Lovable's own, e.g.
# its sandbox role) are created inert: NOLOGIN, holding only those grants.
python3 -I "$HERE/roles-used.py" restore.sql > roles.txt
"${PSQL[@]}" -At -c "select rolname from pg_roles" > have-roles.txt
missing=$(grep -vxF -f have-roles.txt roles.txt || true)
echo "  roles named by grants/policies: $(wc -l < roles.txt); missing in the new project: ${missing:-none}" | tr '\n' ' '; echo
for r in $missing; do printf 'CREATE ROLE "%s" NOLOGIN;\n' "$r" >> pre.sql; done
lap 'plan (filter + script + counts)'

echo "== Restore (one transaction)"
if ! "${PSQL[@]}" -1 -f pre.sql -f restore.sql -f post.sql > /dev/null 2> err.txt; then
  echo "::error::restore failed and was rolled back; the new project is unchanged"
  grep -m5 'ERROR' err.txt | while IFS= read -r l; do
    ln=$(printf '%s' "$l" | sed -n 's/^psql:restore\.sql:\([0-9]*\):.*/\1/p')
    printf '  %s\n' "$(printf '%s' "$l" | sed -E "s/'[^']*'/'…'/g; s/\"[^\"]*\"/\"…\"/g" | cut -c1-240)"
    [ -n "$ln" ] && sed -n "${ln}p" restore.sql | grep -E '^(COPY|CREATE|ALTER|GRANT|REVOKE|COMMENT|SELECT|SET)' | cut -c1-240 | sed 's/^/    at: /'
  done
  exit 1
fi
lap 'restore (one transaction)'

echo "== Verify"
: > counts.sql
while read -r t n; do echo "SELECT '$t', count(*) FROM $t;" >> counts.sql; done < expected.txt
"${PSQL[@]}" -At -F ' ' -f counts.sql > actual.txt
bad=$(diff <(sort expected.txt) <(sort actual.txt) | grep '^[<>]' || true)
if [ -n "$bad" ]; then echo "::error::row counts differ:"; echo "$bad" | head -40; exit 1; fi
echo "  row counts: $(wc -l < expected.txt) of $(wc -l < expected.txt) tables match the export"
echo "-- restored rows per table (for the live comparison):"
sort actual.txt | sed 's/^/  ROWS /'
"${PSQL[@]}" -At -F ': ' -c "
select 'logins', count(*) from auth.users
union all select 'logins with a password hash', count(*) from auth.users where encrypted_password like '\$2%'
union all select 'sign-in identities', count(*) from auth.identities
union all select 'two-step factors', count(*) from auth.mfa_factors
union all select 'sessions', count(*) from auth.sessions
union all select 'file records', count(*) from storage.objects
union all select 'buckets', count(*) from storage.buckets
union all select 'public tables', count(*) from pg_tables where schemaname='public'
union all select 'public functions', count(*) from pg_proc where pronamespace='public'::regnamespace
union all select 'policies (all schemas)', count(*) from pg_policies
union all select 'app migrations recorded', count(*) from drizzle.__drizzle_migrations
union all select 'queues', count(*) from pgmq.meta
union all select 'scheduled jobs (must be 0)', count(*) from cron.job
union all select 'vault secrets (re-added at cutover)', count(*) from vault.secrets" | sed 's/^/  /'
lap 'verify'
