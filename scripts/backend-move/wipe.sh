#!/usr/bin/env bash
# Removes a rehearsal restore from the new Supabase project so it is empty again for the real cutover: every object in the
# app's schemas (public keeps its own grants and default privileges), the
# app's triggers and policies on auth / storage, every login row, file record
# and bucket, and the email queues. Extensions stay installed (they hold no
# data). Prints counts only.
#
# Usage: wipe.sh      Env: NEW_DB, PG_BIN (as restore.sh)
set -euo pipefail
PSQL=("$PG_BIN/psql" "$NEW_DB" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse)
t0=$(date +%s)
# Objects are dropped one statement at a time (one big transaction runs out
# of lock slots on ~600 tables); every step is idempotent, so a re-run
# finishes a partial wipe.
"${PSQL[@]}" <<'SQL'
SET statement_timeout = 0;
SET client_min_messages = warning;
DROP SCHEMA IF EXISTS drizzle CASCADE;
DROP SCHEMA IF EXISTS supabase_migrations CASCADE;
DROP SCHEMA IF EXISTS backend_move CASCADE;
SELECT 'SELECT count(cron.unschedule(jobid)) FROM cron.job' WHERE to_regclass('cron.job') IS NOT NULL \gexec
DELETE FROM vault.secrets;
SELECT format('DROP MATERIALIZED VIEW IF EXISTS %I.%I CASCADE', schemaname, matviewname) FROM pg_matviews WHERE schemaname = 'public' \gexec
SELECT format('DROP VIEW IF EXISTS %I.%I CASCADE', schemaname, viewname) FROM pg_views WHERE schemaname = 'public' \gexec
SELECT format('DROP TABLE IF EXISTS %I.%I CASCADE', schemaname, tablename) FROM pg_tables WHERE schemaname = 'public' \gexec
SELECT format('DROP SEQUENCE IF EXISTS %I.%I CASCADE', sequence_schema, sequence_name) FROM information_schema.sequences WHERE sequence_schema = 'public' \gexec
SELECT (CASE p.prokind WHEN 'p' THEN 'DROP PROCEDURE IF EXISTS ' WHEN 'a' THEN 'DROP AGGREGATE IF EXISTS ' ELSE 'DROP FUNCTION IF EXISTS ' END) || p.oid::regprocedure::text || ' CASCADE'
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') \gexec
SELECT format('DROP TYPE IF EXISTS %I.%I CASCADE', n.nspname, t.typname) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
 WHERE n.nspname = 'public' AND t.typtype IN ('e', 'c', 'd', 'r') AND t.typrelid = 0
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = t.oid AND d.deptype = 'e') \gexec
-- The app's triggers on auth / storage tables (their functions live outside
-- those schemas; Supabase's own stay).
SELECT format('DROP TRIGGER IF EXISTS %I ON %I.%I', t.tgname, n.nspname, c.relname) FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_proc f ON f.oid = t.tgfoid
 WHERE NOT t.tgisinternal AND n.nspname IN ('auth', 'storage')
   AND f.pronamespace NOT IN ('auth'::regnamespace, 'storage'::regnamespace) \gexec
-- Every policy on auth / storage / realtime tables came from the app (a new project has none).
SELECT format('DROP POLICY IF EXISTS %I ON %I.%I', policyname, schemaname, tablename) FROM pg_policies
 WHERE schemaname IN ('auth', 'storage', 'realtime') \gexec
SELECT format('SELECT pgmq.drop_queue(%L)', queue_name) FROM pgmq.meta WHERE to_regclass('pgmq.meta') IS NOT NULL \gexec
-- Logins, file records, buckets: one transaction.
BEGIN;
SET LOCAL storage.allow_delete_query = 'true';
DELETE FROM storage.objects;
DELETE FROM storage.buckets;
DELETE FROM auth.users;              -- cascades to identities, sessions, factors, tokens
DELETE FROM auth.audit_log_entries;
DELETE FROM auth.flow_state;
DELETE FROM auth.sso_providers;      -- cascades to sso_domains, saml_*
COMMIT;
SQL
"${PSQL[@]}" -At -F ': ' -c "
select 'public tables', count(*) from pg_tables where schemaname='public'
union all select 'public functions', count(*) from pg_proc where pronamespace='public'::regnamespace
union all select 'logins', count(*) from auth.users
union all select 'sessions', count(*) from auth.sessions
union all select 'refresh tokens', count(*) from auth.refresh_tokens
union all select 'file records', count(*) from storage.objects
union all select 'buckets', count(*) from storage.buckets
union all select 'policies on auth/storage/realtime', count(*) from pg_policies where schemaname in ('auth','storage','realtime')
union all select 'drizzle schema', count(*) from pg_namespace where nspname='drizzle'" | sed 's/^/  /'
echo "  [timing] wipe: $(( $(date +%s) - t0 ))s"
