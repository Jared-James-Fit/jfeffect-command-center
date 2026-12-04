\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE FUNCTION public.prepare_account(text, jsonb, uuid) RETURNS jsonb
  LANGUAGE sql SECURITY DEFINER AS $$ SELECT '{}'::jsonb $$;
REVOKE EXECUTE ON FUNCTION public.prepare_account(text, jsonb, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prepare_account(text, jsonb, uuid) TO authenticated, service_role;

\ir ../../migrations/20271214093000_contain_onboarding_procedure.sql
\ir ../../migrations/20271214093000_contain_onboarding_procedure.sql

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.prepare_account(text,jsonb,uuid)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.prepare_account(text,jsonb,uuid)', 'EXECUTE')
    OR NOT has_function_privilege('service_role', 'public.prepare_account(text,jsonb,uuid)', 'EXECUTE')
    OR md5((SELECT prosrc FROM pg_proc WHERE oid = 'public.prepare_account(text,jsonb,uuid)'::regprocedure))
      <> md5(' SELECT ''{}''::jsonb ') THEN
    RAISE EXCEPTION 'Unexpected grants or function-body changes';
  END IF;
END $$;
ROLLBACK;
