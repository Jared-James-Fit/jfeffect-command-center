#!/usr/bin/env bash
# Removes a rehearsal restore from the new Supabase project, in one
# transaction, so it is empty again for the real cutover: every object in the
# app's schemas (public keeps its own grants and default privileges), the
# app's triggers and policies on auth / storage, every login row, file record
# and bucket, and the email queues. Extensions stay installed (they hold no
# data). Prints counts only.
#
# Usage: wipe.sh      Env: NEW_DB, PG_BIN (as restore.sh)
set -euo pipefail
PSQL=("$PG_BIN/psql" "$NEW_DB" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse)
t0=$(date +%s)
"${PSQL[@]}" -1 <<'SQL'
SET statement_timeout = 0;
SET client_min_messages = warning;
DO $$
DECLARE r record;
BEGIN
  -- App schemas created by the restore.
  DROP SCHEMA IF EXISTS drizzle CASCADE;
  DROP SCHEMA IF EXISTS supabase_migrations CASCADE;
  -- public: drop its contents, keep the schema (and Supabase's grants on it).
  FOR r IN SELECT format('%I.%I', schemaname, matviewname) n FROM pg_matviews WHERE schemaname = 'public' LOOP
    EXECUTE 'DROP MATERIALIZED VIEW IF EXISTS ' || r.n || ' CASCADE'; END LOOP;
  FOR r IN SELECT format('%I.%I', schemaname, viewname) n FROM pg_views WHERE schemaname = 'public' LOOP
    EXECUTE 'DROP VIEW IF EXISTS ' || r.n || ' CASCADE'; END LOOP;
  FOR r IN SELECT format('%I.%I', schemaname, tablename) n FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE 'DROP TABLE IF EXISTS ' || r.n || ' CASCADE'; END LOOP;
  FOR r IN SELECT format('%I.%I', sequence_schema, sequence_name) n FROM information_schema.sequences WHERE sequence_schema = 'public' LOOP
    EXECUTE 'DROP SEQUENCE IF EXISTS ' || r.n || ' CASCADE'; END LOOP;
  FOR r IN SELECT p.oid::regprocedure::text n, p.prokind k FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') LOOP
    EXECUTE (CASE r.k WHEN 'p' THEN 'DROP PROCEDURE IF EXISTS ' WHEN 'a' THEN 'DROP AGGREGATE IF EXISTS ' ELSE 'DROP FUNCTION IF EXISTS ' END) || r.n || ' CASCADE'; END LOOP;
  FOR r IN SELECT format('%I.%I', n.nspname, t.typname) n FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
           WHERE n.nspname = 'public' AND t.typtype IN ('e', 'c', 'd', 'r') AND t.typrelid = 0
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = t.oid AND d.deptype = 'e') LOOP
    EXECUTE 'DROP TYPE IF EXISTS ' || r.n || ' CASCADE'; END LOOP;
  -- The app's triggers on auth / storage tables (Supabase's own are internal
  -- to those schemas' functions and stay).
  FOR r IN SELECT t.tgname, format('%I.%I', n.nspname, c.relname) tbl FROM pg_trigger t
           JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_proc f ON f.oid = t.tgfoid
           WHERE NOT t.tgisinternal AND n.nspname IN ('auth', 'storage')
             AND f.pronamespace NOT IN ('auth'::regnamespace, 'storage'::regnamespace) LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %s', r.tgname, r.tbl); END LOOP;
  -- Every policy on storage / auth tables came from the app (a new project has none).
  FOR r IN SELECT policyname, format('%I.%I', schemaname, tablename) tbl FROM pg_policies
           WHERE schemaname IN ('auth', 'storage') LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %s', r.policyname, r.tbl); END LOOP;
  -- Queues.
  IF to_regclass('pgmq.meta') IS NOT NULL THEN
    FOR r IN SELECT queue_name FROM pgmq.meta LOOP PERFORM pgmq.drop_queue(r.queue_name); END LOOP;
  END IF;
END $$;
-- Logins, file records, buckets.
SET LOCAL storage.allow_delete_query = 'true';
DELETE FROM storage.objects;
DELETE FROM storage.buckets;
DELETE FROM auth.users;              -- cascades to identities, sessions, factors, tokens
DELETE FROM auth.audit_log_entries;
DELETE FROM auth.flow_state;
DELETE FROM auth.sso_providers;      -- cascades to sso_domains, saml_*
SQL
"${PSQL[@]}" -At -F ': ' -c "
select 'public tables', count(*) from pg_tables where schemaname='public'
union all select 'public functions', count(*) from pg_proc where pronamespace='public'::regnamespace
union all select 'logins', count(*) from auth.users
union all select 'sessions', count(*) from auth.sessions
union all select 'refresh tokens', count(*) from auth.refresh_tokens
union all select 'file records', count(*) from storage.objects
union all select 'buckets', count(*) from storage.buckets
union all select 'policies on auth/storage', count(*) from pg_policies where schemaname in ('auth','storage')
union all select 'drizzle schema', count(*) from pg_namespace where nspname='drizzle'" | sed 's/^/  /'
echo "  [timing] wipe: $(( $(date +%s) - t0 ))s"
