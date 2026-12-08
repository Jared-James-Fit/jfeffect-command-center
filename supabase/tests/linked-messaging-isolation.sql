\set ON_ERROR_STOP on
-- Disposable CI database only. No production identities or data.
\ir coach-pov-fixture.sql
ALTER TABLE auth.users ADD COLUMN confirmed_at timestamptz DEFAULT now(), ADD COLUMN is_anonymous boolean DEFAULT false;
ALTER TABLE public.clients ADD COLUMN user_id uuid, ADD COLUMN portal_access_disabled boolean DEFAULT false;
CREATE TYPE public.app_role AS ENUM ('admin','coach','client','finance');
CREATE TABLE public.community_profiles(user_id uuid PRIMARY KEY,same_person_as uuid);
CREATE TABLE public.account_deletions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,client_id uuid,status text);
CREATE FUNCTION public.has_role(u uuid,r public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=u AND role=r::text) $$;
CREATE FUNCTION public.community_is_staff(u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=u AND role IN ('admin','coach')) $$;
CREATE FUNCTION public.is_coach_or_admin(u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT public.community_is_staff(u) $$;
CREATE FUNCTION public.user_is_active(u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM auth.users WHERE id=u AND deleted_at IS NULL AND confirmed_at IS NOT NULL) $$;
CREATE FUNCTION public.caller_mfa_ok(u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT u=auth.uid() AND auth.jwt()->>'aal'='aal2' $$;
CREATE TABLE public.chat_groups(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),kind text,name text,created_by uuid,permission_mode text,direct_status text DEFAULT 'active');
CREATE TABLE public.chat_group_members(group_id uuid,user_id uuid,role text,status text,invited_by uuid,invited_at timestamptz,added_by uuid,joined_at timestamptz,last_read_at timestamptz,PRIMARY KEY(group_id,user_id));
CREATE TABLE public.chat_direct_closed(group_id uuid,user_id uuid,reason text,created_at timestamptz,PRIMARY KEY(group_id,user_id));
CREATE TABLE public.group_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),group_id uuid,sender_id uuid,sender_role text,body text,attachments jsonb);
CREATE TABLE public.chat_request_reads(group_id uuid,user_id uuid);
CREATE FUNCTION public.community_main_account(u uuid) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT coalesce((SELECT same_person_as FROM public.community_profiles WHERE user_id=u),u) $$;
CREATE FUNCTION public.community_author(u uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object('name','Member','is_coach',public.community_is_staff(u) OR EXISTS(SELECT 1 FROM public.community_profiles p WHERE p.same_person_as=u AND public.community_is_staff(p.user_id))) $$;
CREATE FUNCTION public.chat_community_ok(u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT 1 FROM public.clients WHERE user_id=u AND NOT archived AND NOT portal_access_disabled) $$;
CREATE FUNCTION public.chat_crew_invite_days() RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 7 $$;
CREATE FUNCTION public.chat_crew_cap() RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 30 $$;
CREATE FUNCTION public.chat_has_blocked(u uuid,v uuid) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT false $$;
CREATE FUNCTION public.can_view_community() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT public.chat_community_ok(auth.uid()) $$;
CREATE FUNCTION public.chat_direct_open(u uuid,v uuid) RETURNS public.chat_groups LANGUAGE plpgsql AS $$ DECLARE g public.chat_groups; BEGIN INSERT INTO public.chat_groups(kind,name,created_by) VALUES('direct','DM',u) RETURNING * INTO g; RETURN g; END $$;
CREATE FUNCTION public.chat_crew_status(g uuid,u uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT status FROM public.chat_group_members WHERE group_id=g AND user_id=u $$;
CREATE TABLE public.fixture_blocks(actor uuid,other uuid);
CREATE FUNCTION public.chat_set_person_block(u uuid,v uuid,b boolean) RETURNS void LANGUAGE sql AS $$ INSERT INTO public.fixture_blocks VALUES(u,v) $$;
CREATE FUNCTION public.chat_crew_drop_member(g uuid,u uuid) RETURNS void LANGUAGE sql AS $$ DELETE FROM public.chat_group_members WHERE group_id=g AND user_id=u $$;
CREATE FUNCTION public.chat_file_report(g uuid,u uuid,v uuid,r text,t text) RETURNS uuid LANGUAGE sql AS $$ SELECT gen_random_uuid() $$;

INSERT INTO auth.users(id) VALUES ('71000000-0000-0000-0000-000000000001'),('71000000-0000-0000-0000-000000000002'),('71000000-0000-0000-0000-000000000003');
INSERT INTO public.user_roles VALUES ('71000000-0000-0000-0000-000000000001','client'),('71000000-0000-0000-0000-000000000002','client'),('71000000-0000-0000-0000-000000000003','client');
UPDATE public.clients SET user_id='71000000-0000-0000-0000-000000000001' WHERE id='50000000-0000-0000-0000-000000000001';
UPDATE public.clients SET user_id='71000000-0000-0000-0000-000000000002' WHERE id='50000000-0000-0000-0000-000000000002';
UPDATE public.clients SET user_id='71000000-0000-0000-0000-000000000003' WHERE id='50000000-0000-0000-0000-000000000003';
INSERT INTO public.community_profiles VALUES ('20000000-0000-0000-0000-000000000001','71000000-0000-0000-0000-000000000001'),('20000000-0000-0000-0000-000000000002','71000000-0000-0000-0000-000000000002');
\ir ../../drizzle/migrations/0042_reusable_linked_messaging.sql
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"71000000-0000-0000-0000-000000000001","aal":"aal2"}',true);
DO $$ DECLARE g uuid; BEGIN
 IF public.linked_messaging_preference_peer() IS DISTINCT FROM '20000000-0000-0000-0000-000000000001'::uuid THEN RAISE EXCEPTION 'missing verified link'; END IF;
 BEGIN PERFORM public.linked_messaging_peer_for('71000000-0000-0000-0000-000000000002'); RAISE EXCEPTION 'arbitrary lookup permitted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.linked_coaching_work_clients('71000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001'); RAISE EXCEPTION 'service capability exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 g := (public.crew_create('Personal chat',ARRAY['71000000-0000-0000-0000-000000000003'::uuid])->>'group_id')::uuid;
 IF g IS NULL THEN RAISE EXCEPTION 'linked personal account cannot create Crew chat'; END IF;
 PERFORM public.chat_direct_start('71000000-0000-0000-0000-000000000002','hello');
 PERFORM set_config('request.jwt.claims','{"sub":"71000000-0000-0000-0000-000000000003","aal":"aal2"}',true);
 IF public.linked_messaging_preference_peer() IS NOT NULL THEN RAISE EXCEPTION 'unlinked account granted a peer'; END IF;
 PERFORM public.crew_respond(g,'block');
 PERFORM set_config('request.jwt.claims','{"sub":"20000000-0000-0000-0000-000000000001","aal":"aal2"}',true);
 IF public.linked_messaging_preference_peer() IS DISTINCT FROM '71000000-0000-0000-0000-000000000001'::uuid THEN RAISE EXCEPTION 'reverse lookup failed'; END IF;
 PERFORM set_config('request.jwt.claims','{"sub":"71000000-0000-0000-0000-000000000001","aal":"aal1"}',true);
 IF public.linked_messaging_preference_peer() IS NOT NULL THEN RAISE EXCEPTION 'MFA bypass'; END IF;
END $$;
RESET ROLE;
DO $$ DECLARE n int; BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.fixture_blocks WHERE actor='71000000-0000-0000-0000-000000000003' AND other='71000000-0000-0000-0000-000000000001') THEN RAISE EXCEPTION 'linked badge prevents personal block'; END IF;
 SELECT count(*) INTO n FROM public.linked_coaching_work_clients('71000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001');
 IF n<>1 OR NOT EXISTS(SELECT 1 FROM public.linked_coaching_work_clients('71000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001') AS x(id) WHERE x.id='50000000-0000-0000-0000-000000000003') THEN RAISE EXCEPTION 'wrong roster or own conversation exposed'; END IF;
 IF EXISTS(SELECT 1 FROM public.linked_coaching_work_clients('71000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000002')) THEN RAISE EXCEPTION 'cross-coach roster exposed'; END IF;
 UPDATE public.coaches SET archived=true WHERE user_id='20000000-0000-0000-0000-000000000001';
 IF public.linked_messaging_peer_for('71000000-0000-0000-0000-000000000001') IS NOT NULL THEN RAISE EXCEPTION 'inactive coach still linked'; END IF;
 UPDATE public.coaches SET archived=false WHERE user_id='20000000-0000-0000-0000-000000000001';
 UPDATE public.community_profiles SET same_person_as=NULL WHERE user_id='20000000-0000-0000-0000-000000000001';
 IF public.linked_messaging_peer_for('71000000-0000-0000-0000-000000000001') IS NOT NULL THEN RAISE EXCEPTION 'unlinked account still authorized'; END IF;
END $$;
ROLLBACK;
