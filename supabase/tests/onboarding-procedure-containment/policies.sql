\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE FUNCTION public.prepare_account(text, jsonb, uuid) RETURNS jsonb
  LANGUAGE sql SECURITY DEFINER AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION public.account_onboarding(uuid) RETURNS jsonb
  LANGUAGE sql SECURITY DEFINER AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION public.complete_account_onboarding(text) RETURNS jsonb
  LANGUAGE sql SECURITY DEFINER AS $$ SELECT '{}'::jsonb $$;
GRANT EXECUTE ON FUNCTION public.prepare_account(text, jsonb, uuid),
  public.account_onboarding(uuid), public.complete_account_onboarding(text)
  TO authenticated, service_role;

\ir ../../migrations/20271214090900_contain_unreviewed_account_rpc.sql
\ir ../../migrations/20271214090900_contain_unreviewed_account_rpc.sql

DO $$
DECLARE
  routine regprocedure;
BEGIN
  FOREACH routine IN ARRAY ARRAY[
    'public.prepare_account(text,jsonb,uuid)'::regprocedure,
    'public.account_onboarding(uuid)'::regprocedure,
    'public.complete_account_onboarding(text)'::regprocedure
  ] LOOP
    IF has_function_privilege('anon', routine, 'EXECUTE')
      OR has_function_privilege('authenticated', routine, 'EXECUTE')
      OR NOT has_function_privilege('service_role', routine, 'EXECUTE')
      OR (SELECT prosrc FROM pg_proc WHERE oid = routine) <> ' SELECT ''{}''::jsonb ' THEN
      RAISE EXCEPTION 'Unexpected grants or function-body changes for %', routine;
    END IF;
  END LOOP;
END $$;
ROLLBACK;
