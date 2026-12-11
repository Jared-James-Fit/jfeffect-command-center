-- Backend parity check for the Phase 2 database move (read-only).
--
-- Run the same file against the old project (Lovable Cloud) and the new one
-- (own Supabase, ca-central-1); every row must be identical. Output is counts
-- and md5 fingerprints only: no personal data leaves the database.
--
-- Fingerprints are order-independent (md5 of the sorted per-row md5s), so a
-- restore that changes physical row order still matches. Run both sides with
-- the same session time zone (UTC) so timestamptz renders identically.
--
--   PGTZ=UTC psql "$OLD_DB_URL" -At -F $'\t' -v ON_ERROR_STOP=1 -f docs/migration/backend-parity.sql > old.tsv
--   PGTZ=UTC psql "$NEW_DB_URL" -At -F $'\t' -v ON_ERROR_STOP=1 -f docs/migration/backend-parity.sql > new.tsv
--   diff old.tsv new.tsv && echo PARITY
--
-- Output files hold hashes and counts only, but keep them out of Git anyway.
-- Tested read-only against production 2026-12-10: 659 checks, 620 public
-- tables, no nulls. Expected differences on the new project: none, except
-- 'cron jobs' active= (kept 0 until cutover) and 'drizzle migrations' if a
-- migration lands in between.
--
-- Freeze writes before the final comparison: on a live database counts move.

with
public_tables as (
  select n.nspname as s, c.relname as t
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p') and n.nspname = 'public'
),
table_rows as (
  select 'table ' || t as check_name,
    (xpath('/row/c/text()', query_to_xml(format(
      'select count(*)::text || '' '' || coalesce(md5(string_agg(h, '''' order by h)), ''-'') as c
         from (select md5(x::text) h from %I.%I x) y', s, t), false, true, '')))[1]::text as value
  from public_tables
),
auth_checks as (
  select 'auth.users' as check_name,
    count(*)::text || ' with_password=' || count(*) filter (where encrypted_password is not null and encrypted_password <> '')
      || ' confirmed=' || count(*) filter (where email_confirmed_at is not null)
      || ' ids=' || md5(string_agg(id::text, ',' order by id))
      || ' hashes=' || md5(string_agg(coalesce(encrypted_password, ''), ',' order by id)) as value
  from auth.users
  union all
  select 'auth.identities', count(*)::text || ' ' || coalesce(md5(string_agg(provider || ':' || user_id::text, ',' order by provider, user_id)), '-')
  from auth.identities
  union all
  select 'auth.mfa_factors', count(*)::text || ' ' || coalesce(md5(string_agg(factor_type::text || ':' || status::text || ':' || user_id::text, ',' order by user_id, factor_type::text, status::text)), '-')
  from auth.mfa_factors
),
storage_checks as (
  select 'storage.bucket ' || b.id as check_name,
    count(o.id)::text || ' bytes=' || coalesce(sum((o.metadata->>'size')::bigint), 0)::text
      || ' names=' || coalesce(md5(string_agg(o.name, ',' order by o.name)), '-') as value
  from storage.buckets b left join storage.objects o on o.bucket_id = b.id
  group by b.id
),
schema_checks as (
  select 'functions public' as check_name,
    count(*)::text || ' ' || md5(string_agg(p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)), ',' order by p.oid::regprocedure::text)) as value
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind in ('f', 'p')
  union all
  select 'rls policies', count(*)::text || ' ' || md5(string_agg(schemaname || '.' || tablename || '.' || policyname || ':' || cmd || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), ',' order by schemaname, tablename, policyname))
  from pg_policies where schemaname in ('public', 'storage')
  union all
  select 'rls enabled tables', count(*)::text || ' ' || md5(string_agg(c.relname, ',' order by c.relname))
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity
  union all
  select 'triggers public', count(*)::text || ' ' || md5(string_agg(c.relname || '.' || t.tgname || ':' || md5(pg_get_triggerdef(t.oid)), ',' order by c.relname, t.tgname))
  from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and not t.tgisinternal
  union all
  select 'cron jobs', count(*)::text || ' active=' || count(*) filter (where active)
      || ' ' || md5(string_agg(coalesce(jobname, '') || '|' || schedule || '|' || md5(command), ',' order by jobname, schedule))
  from cron.job
  union all
  select 'extensions', string_agg(extname, ',' order by extname) from pg_extension
  union all
  select 'realtime publication', count(*)::text || ' ' || coalesce(md5(string_agg(schemaname || '.' || tablename, ',' order by schemaname, tablename)), '-')
  from pg_publication_tables where pubname = 'supabase_realtime'
  union all
  select 'drizzle migrations', count(*)::text || ' last=' || max(created_at)::text from drizzle.__drizzle_migrations
)
select check_name, value from schema_checks
union all select check_name, value from auth_checks
union all select check_name, value from storage_checks
union all select check_name, value from table_rows
order by 1;
