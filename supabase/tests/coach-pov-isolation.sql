\set ON_ERROR_STOP on
-- These are synthetic users and sessions in a disposable CI database only.
-- Run the production migration, then exercise the actual grants as authenticated.
\ir coach-pov-fixture.sql
\ir ../../drizzle/migrations/0034_coach_pov_session_grants.sql
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000001","aal":"aal2"}',true);
DO $$
DECLARE a jsonb; b jsonb; roster jsonb; old_id uuid; new_id uuid;
BEGIN
  a := public.coach_pov_start('40000000-0000-0000-0000-000000000001');
  old_id := (a->>'id')::uuid;
  IF a->>'coachUserId' <> '20000000-0000-0000-0000-000000000001' OR a->>'mode' <> 'view'
    THEN RAISE EXCEPTION 'wrong effective identity'; END IF;
  roster := public.coach_pov_roster(old_id);
  IF jsonb_array_length(roster) <> 2 OR NOT roster @> '[{"full_name":"A athlete"},{"full_name":"Handled athlete"}]'
    THEN RAISE EXCEPTION 'coach A roster isolation failed'; END IF;
  IF public.coach_pov_check(old_id)->>'id' <> old_id::text THEN RAISE EXCEPTION 'check failed'; END IF;
  BEGIN PERFORM 1 FROM public.coach_pov_sessions; RAISE EXCEPTION 'ledger exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.coach_pov_start('40000000-0000-0000-0000-000000000003'); RAISE EXCEPTION 'draft allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000002","aal":"aal2"}',true);
  BEGIN PERFORM public.coach_pov_check(old_id); RAISE EXCEPTION 'different device accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000002","session_id":"30000000-0000-0000-0000-000000000003","aal":"aal2"}',true);
  BEGIN PERFORM public.coach_pov_roster(old_id); RAISE EXCEPTION 'different actor accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF public.coach_pov_end(old_id) THEN RAISE EXCEPTION 'different actor closed grant'; END IF;
  PERFORM set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000004","aal":"aal2"}',true);
  BEGIN PERFORM public.coach_pov_start('40000000-0000-0000-0000-000000000002'); RAISE EXCEPTION 'coach can impersonate'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000001","aal":"aal1"}',true);
  BEGIN PERFORM public.coach_pov_check(old_id); RAISE EXCEPTION 'unverified MFA accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000001","aal":"aal2"}',true);
  b := public.coach_pov_start('40000000-0000-0000-0000-000000000002');
  new_id := (b->>'id')::uuid;
  roster := public.coach_pov_roster(new_id);
  IF jsonb_array_length(roster)<>1 OR NOT roster @> '[{"full_name":"B athlete"}]'
    THEN RAISE EXCEPTION 'coach B roster isolation failed'; END IF;
  BEGIN PERFORM public.coach_pov_check(old_id); RAISE EXCEPTION 'replaced grant accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF NOT public.coach_pov_end(new_id) THEN RAISE EXCEPTION 'exit did not revoke'; END IF;
  BEGIN PERFORM public.coach_pov_check(new_id); RAISE EXCEPTION 'ended grant accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM public.coach_pov_start('40000000-0000-0000-0000-000000000001');
END;
$$;
RESET ROLE;
-- Revoke a live target, then ensure the session is invalid even without an exit.
UPDATE public.coaches SET archived=true WHERE id='40000000-0000-0000-0000-000000000001';
SELECT set_config('fixture.grant_id',(SELECT id::text FROM public.coach_pov_sessions WHERE ended_at IS NULL),true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM public.coach_pov_check(current_setting('fixture.grant_id')::uuid); RAISE EXCEPTION 'archived target accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE public.coaches SET archived=false WHERE id='40000000-0000-0000-0000-000000000001';
UPDATE public.coach_pov_sessions SET started_at=now()-interval '25 minutes',expires_at=now()-interval '5 minutes' WHERE ended_at IS NULL;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM public.coach_pov_roster(current_setting('fixture.grant_id')::uuid); RAISE EXCEPTION 'expired grant accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
-- A server-confirmed second factor, not a target session, also works.
INSERT INTO public.fixture_mfa VALUES('10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000001","aal":"aal1"}',true);
DO $$ BEGIN
 IF public.coach_pov_start('40000000-0000-0000-0000-000000000001')->>'mode'<>'view' THEN RAISE EXCEPTION 'server-confirmed MFA failed'; END IF;
END $$;
ROLLBACK;

-- Real transaction-local effective identity and proof, with RLS under the
-- authenticated role. The grant is created in one transaction, read in another.
\ir ../../drizzle/migrations/0035_coach_pov_scoped_reads.sql
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000001","aal":"aal2","role":"authenticated"}',false);
SELECT set_config('fixture.scope_grant',(public.coach_pov_start('40000000-0000-0000-0000-000000000001')->>'id'),false);
RESET ROLE;
BEGIN READ ONLY;
SET LOCAL ROLE authenticated;
SELECT set_config('request.headers',jsonb_build_object('x-jf-coach-pov',current_setting('fixture.scope_grant'))::text,true);
SELECT public.coach_pov_scope_request();
DO $$ BEGIN
 IF auth.uid()<>'20000000-0000-0000-0000-000000000001'::uuid THEN RAISE EXCEPTION 'effective identity failed'; END IF;
 IF public.coach_pov_read_identity()->>'sessionId'<>current_setting('fixture.scope_grant') THEN RAISE EXCEPTION 'identity probe failed'; END IF;
 IF (SELECT count(*) FROM public.clients)<>1 OR NOT EXISTS(SELECT 1 FROM public.clients WHERE full_name='A athlete') THEN RAISE EXCEPTION 'RLS parity failed'; END IF;
 IF current_setting('response.headers',true) NOT LIKE '%'||current_setting('fixture.scope_grant')||'%' THEN RAISE EXCEPTION 'scope proof missing'; END IF;
 IF auth.jwt() ? 'session_id' THEN RAISE EXCEPTION 'actor session leaked'; END IF;
END $$;
COMMIT;
-- The transaction-local identity must not affect the next regular request.
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.headers','{}',true);
SELECT public.coach_pov_scope_request();
DO $$ BEGIN
 IF auth.uid()<>'10000000-0000-0000-0000-000000000001'::uuid OR (SELECT count(*) FROM public.clients)<>4 THEN RAISE EXCEPTION 'ordinary request changed'; END IF;
END $$;
ROLLBACK;
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.headers',jsonb_build_object('x-jf-coach-pov',current_setting('fixture.scope_grant'))::text,true);
DO $$ BEGIN
 BEGIN PERFORM public.coach_pov_scope_request(); RAISE EXCEPTION 'write transaction accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;

-- Explicit edit actions on the target's own profile and assigned tasks.
\ir ../../drizzle/migrations/0036_coach_pov_reviewed_edits.sql
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.headers','{}',true);
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000001","aal":"aal2","role":"authenticated"}',true);
SELECT set_config('fixture.edit_grant',public.coach_pov_start('40000000-0000-0000-0000-000000000001')->>'id',true);
DO $$
DECLARE g uuid := current_setting('fixture.edit_grant')::uuid;
BEGIN
 IF public.coach_pov_check(g)->>'email'<>'coach-a@example.test' THEN RAISE EXCEPTION 'target email not resolved'; END IF;
 BEGIN PERFORM public.coach_pov_edit_profile(g,'full_name','Wrong'); RAISE EXCEPTION 'view only edit accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF public.coach_pov_set_mode(g,'edit')->>'mode'<>'edit' THEN RAISE EXCEPTION 'edit mode missing'; END IF;
 BEGIN PERFORM public.coach_pov_edit_profile(g,'email','wrong@example.test'); RAISE EXCEPTION 'credential edit accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN PERFORM public.coach_pov_edit_profile(g,'phone','bad'); RAISE EXCEPTION 'invalid phone accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 PERFORM public.coach_pov_edit_profile(g,'full_name','Coach A updated');
 PERFORM public.coach_pov_edit_profile(g,'phone','+12045550111');
 BEGIN PERFORM public.coach_pov_task_status(g,ARRAY['60000000-0000-0000-0000-000000000001','60000000-0000-0000-0000-000000000002']::uuid[],true); RAISE EXCEPTION 'other coach private task accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF public.coach_pov_task_status(g,ARRAY['60000000-0000-0000-0000-000000000001','60000000-0000-0000-0000-000000000003']::uuid[],true)<>2 THEN RAISE EXCEPTION 'batch not applied atomically'; END IF;
 BEGIN PERFORM public.coach_pov_task_status(g,ARRAY['60000000-0000-0000-0000-000000000004']::uuid[],true); RAISE EXCEPTION 'other assignment accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM public.coach_pov_set_mode(g,'view');
 BEGIN PERFORM public.coach_pov_task_status(g,ARRAY['60000000-0000-0000-0000-000000000001']::uuid[],false); RAISE EXCEPTION 'view task write accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM 1 FROM public.coach_pov_events; RAISE EXCEPTION 'audit table exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM public.coach_pov_set_mode(g,'edit');
END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT full_name FROM public.profiles WHERE id='20000000-0000-0000-0000-000000000001')<>'Coach A updated'
  OR (SELECT full_name FROM public.coaches WHERE id='40000000-0000-0000-0000-000000000001')<>'Coach A updated'
  OR (SELECT phone FROM public.profiles WHERE id='20000000-0000-0000-0000-000000000001')<>'+12045550111'
  OR (SELECT phone FROM public.coaches WHERE id='40000000-0000-0000-0000-000000000001')<>'+12045550111' THEN RAISE EXCEPTION 'profile sync failed'; END IF;
 IF (SELECT full_name FROM public.profiles WHERE id='20000000-0000-0000-0000-000000000002')<>'Coach B' THEN RAISE EXCEPTION 'other profile changed'; END IF;
 IF (SELECT count(*) FROM public.tasks WHERE status='done' AND completed_by='40000000-0000-0000-0000-000000000001')<>2 THEN RAISE EXCEPTION 'task identity mismatch'; END IF;
 IF EXISTS(SELECT 1 FROM public.tasks WHERE id IN ('60000000-0000-0000-0000-000000000002','60000000-0000-0000-0000-000000000004') AND status<>'open') THEN RAISE EXCEPTION 'unrelated tasks changed'; END IF;
 IF (SELECT count(*) FROM public.coach_pov_events WHERE session_id=current_setting('fixture.edit_grant')::uuid AND kind IN ('profile','task_status') AND actor_user_id='10000000-0000-0000-0000-000000000001' AND coach_user_id='20000000-0000-0000-0000-000000000001')<>4 THEN RAISE EXCEPTION 'write audit missing'; END IF;
END $$;
UPDATE public.coach_pov_sessions SET edit_until=now()-interval '1 second' WHERE id=current_setting('fixture.edit_grant')::uuid;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM public.coach_pov_edit_profile(current_setting('fixture.edit_grant')::uuid,'full_name','Expired'); RAISE EXCEPTION 'expired edit accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;

-- Actual finance account grants and ordinary group privacy (disposable fixture).
\ir coach-pov-finance-fixture.sql
\ir ../../drizzle/migrations/0040_finance_pov_group_privacy.sql

BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000002","session_id":"30000000-0000-0000-0000-000000000003","aal":"aal2","role":"authenticated"}',true);
DO $$ BEGIN
 BEGIN PERFORM public.finance_pov_start('70000000-0000-0000-0000-000000000001'); RAISE EXCEPTION 'non-owner finance POV accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000001","aal":"aal2","role":"authenticated"}',true);
DO $$ BEGIN
 BEGIN PERFORM public.finance_pov_start('20000000-0000-0000-0000-000000000001'); RAISE EXCEPTION 'non-finance target accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.finance_pov_start('10000000-0000-0000-0000-000000000001'); RAISE EXCEPTION 'owner target accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('fixture.finance_grant',public.finance_pov_start('70000000-0000-0000-0000-000000000001')->>'id',false);
DO $$ DECLARE g uuid:=current_setting('fixture.finance_grant')::uuid; BEGIN
 IF public.coach_pov_check(g)->>'targetRole'<>'finance' THEN RAISE EXCEPTION 'finance grant role missing'; END IF;
 IF public.coach_pov_check(g)->>'coachUserId'<>'70000000-0000-0000-0000-000000000001' THEN RAISE EXCEPTION 'finance target identity wrong'; END IF;
 BEGIN PERFORM public.coach_pov_set_mode(g,'edit'); RAISE EXCEPTION 'finance edit enabled'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.coach_pov_roster(g); RAISE EXCEPTION 'finance treated as a coach roster'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
COMMIT;
BEGIN READ ONLY;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000001","aal":"aal2","role":"authenticated"}',true);
SELECT set_config('request.headers',jsonb_build_object('x-jf-coach-pov',current_setting('fixture.finance_grant'),'x-jf-admin-view','1')::text,true);
SELECT public.coach_pov_scope_request();
DO $$ BEGIN
 IF auth.uid()<>'70000000-0000-0000-0000-000000000001'::uuid OR public.coach_pov_read_identity()->>'targetRole'<>'finance' THEN RAISE EXCEPTION 'not the finance login'; END IF;
 IF NOT public.has_permission(auth.uid(),'finance.read') THEN RAISE EXCEPTION 'finance permission lost'; END IF;
 IF (SELECT count(*) FROM public.chat_groups)<>1 OR NOT EXISTS(SELECT 1 FROM public.chat_groups WHERE name='Finance group') THEN RAISE EXCEPTION 'finance inherited unjoined groups'; END IF;
END $$;
ROLLBACK;

BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000001","aal":"aal2","role":"authenticated"}',true);
SELECT set_config('fixture.coach_group_grant',public.coach_pov_start('40000000-0000-0000-0000-000000000001')->>'id',false);
COMMIT;
BEGIN READ ONLY;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000001","aal":"aal2","role":"authenticated"}',true);
SELECT set_config('request.headers',jsonb_build_object('x-jf-coach-pov',current_setting('fixture.coach_group_grant'),'x-jf-admin-view','1')::text,true);
DO $$ BEGIN
 BEGIN PERFORM public.coach_pov_scope_request(); RAISE EXCEPTION 'coach used finance view capability'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.headers',jsonb_build_object('x-jf-coach-pov',current_setting('fixture.coach_group_grant'))::text,true);
SELECT public.coach_pov_scope_request();
DO $$ BEGIN
 IF (SELECT count(*) FROM public.chat_groups)<>2 OR EXISTS(SELECT 1 FROM public.chat_groups WHERE name='Other group') THEN RAISE EXCEPTION 'coach POV group leakage'; END IF;
 IF (SELECT count(*) FROM public.group_messages)<>1 THEN RAISE EXCEPTION 'coach POV message leakage'; END IF;
END $$;
ROLLBACK;

BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000004","aal":"aal2","role":"authenticated"}',true);
SELECT set_config('request.headers','{}',true);
DO $$ BEGIN
 IF (SELECT count(*) FROM public.chat_groups)<>2 THEN RAISE EXCEPTION 'normal coach groups differ from POV'; END IF;
 IF public.chat_can_post('80000000-0000-0000-0000-000000000002',auth.uid()) OR public.can_manage_group('80000000-0000-0000-0000-000000000002',auth.uid()) THEN RAISE EXCEPTION 'coach can act on unjoined group'; END IF;
 IF NOT public.chat_can_post('80000000-0000-0000-0000-000000000001',auth.uid()) OR NOT public.can_manage_group('80000000-0000-0000-0000-000000000001',auth.uid()) THEN RAISE EXCEPTION 'own group access lost'; END IF;
 IF NOT public.can_manage_group('80000000-0000-0000-0000-000000000004',auth.uid()) THEN RAISE EXCEPTION 'new group creation broken'; END IF;
END $$;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000001","aal":"aal2","role":"authenticated"}',true);
DO $$ BEGIN
 IF (SELECT count(*) FROM public.chat_groups)<>4 OR (SELECT count(*) FROM public.group_messages)<>3 THEN RAISE EXCEPTION 'owner oversight lost'; END IF;
END $$;
ROLLBACK;


-- Test the actual new edit RPC against the real session/grant and ledger.
-- The disposable fixture substitutes only canonical prepare_account because its
-- complete production onboarding schema is not installed in this minimal DB.
ALTER TABLE public.clients ADD COLUMN prepared_member_id uuid;
CREATE FUNCTION public.prepare_account(_kind text,_fields jsonb,_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_id uuid:=(_fields->>'id')::uuid;
BEGIN
 IF _kind<>'client' OR _actor IS DISTINCT FROM auth.uid() OR
    _fields->>'callAccess'<>'false' OR _fields ? 'handling' THEN
   RAISE EXCEPTION 'Unexpected delegated preparation fields';
 END IF;
 IF EXISTS(SELECT 1 FROM public.clients WHERE id=v_id) THEN
   RETURN jsonb_build_object('kind','client','id',v_id,'existing',true);
 END IF;
 INSERT INTO public.clients(id,full_name,status,archived,service_tier,assigned_coach_id)
 VALUES(v_id,_fields->>'name','Active',false,'coaching',(_fields->>'coachId')::uuid);
 RETURN jsonb_build_object('kind','client','id',v_id,'existing',false);
END $$;
REVOKE ALL ON FUNCTION public.prepare_account(text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
\ir ../../drizzle/migrations/0042_coach_pov_add_client.sql
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.headers','{}',true);
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","session_id":"30000000-0000-0000-0000-000000000001","aal":"aal2","role":"authenticated"}',true);
SELECT set_config('fixture.client_grant',public.coach_pov_start('40000000-0000-0000-0000-000000000001')->>'id',true);
DO $$
DECLARE g uuid:=current_setting('fixture.client_grant')::uuid;
 f jsonb:='{"id":"50000000-0000-0000-0000-000000000009","name":"New athlete","coachingType":"Online Coaching","coachId":"40000000-0000-0000-0000-000000000002","callAccess":true,"handling":true}';
BEGIN
 BEGIN PERFORM public.coach_pov_prepare_client(g,f); RAISE EXCEPTION 'view mode created client'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM public.coach_pov_set_mode(g,'edit');
 IF public.coach_pov_prepare_client(g,f)->>'existing'<>'false' THEN RAISE EXCEPTION 'new client not created'; END IF;
 IF public.coach_pov_prepare_client(g,f)->>'existing'<>'true' THEN RAISE EXCEPTION 'retry not idempotent'; END IF;
 BEGIN PERFORM public.coach_pov_prepare_client(g,f||'{"id":"50000000-0000-0000-0000-000000000002"}'); RAISE EXCEPTION 'other roster duplicate exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM public.coach_pov_set_mode(g,'view');
 BEGIN PERFORM public.coach_pov_prepare_client(g,f); RAISE EXCEPTION 'view mode retry allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM public.coach_pov_set_mode(g,'edit');
END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT assigned_coach_id FROM public.clients WHERE id='50000000-0000-0000-0000-000000000009') IS DISTINCT FROM '40000000-0000-0000-0000-000000000001'::uuid THEN RAISE EXCEPTION 'wrong coach assignment'; END IF;
 IF (SELECT count(*) FROM public.coach_pov_events WHERE session_id=current_setting('fixture.client_grant')::uuid AND kind='client_create' AND actor_user_id='10000000-0000-0000-0000-000000000001' AND coach_user_id='20000000-0000-0000-0000-000000000001' AND target_id='50000000-0000-0000-0000-000000000009')<>1 THEN RAISE EXCEPTION 'client audit missing or duplicated'; END IF;
END $$;
UPDATE public.coach_pov_sessions SET edit_until=now()-interval '1 second' WHERE id=current_setting('fixture.client_grant')::uuid;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM public.coach_pov_prepare_client(current_setting('fixture.client_grant')::uuid,'{"id":"50000000-0000-0000-0000-000000000010","name":"Expired edit","coachingType":"Online Coaching"}'); RAISE EXCEPTION 'expired edit accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;
