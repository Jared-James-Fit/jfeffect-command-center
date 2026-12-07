\set ON_ERROR_STOP on
CREATE ROLE authenticator NOLOGIN;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,banned_until timestamptz,deleted_at timestamptz);
CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL,not_after timestamptz);
CREATE TABLE public.user_roles(user_id uuid NOT NULL,role text NOT NULL);
CREATE TABLE public.business_owners(user_id uuid PRIMARY KEY);
CREATE TABLE public.coaches(id uuid PRIMARY KEY,user_id uuid,full_name text NOT NULL,status text NOT NULL,archived boolean NOT NULL,phone text);
CREATE TABLE public.profiles(id uuid PRIMARY KEY,full_name text,phone text);
CREATE TYPE public.task_status AS ENUM ('open','done');
CREATE TABLE public.tasks(id uuid PRIMARY KEY,status public.task_status NOT NULL DEFAULT 'open',owner_user_id uuid,scope text NOT NULL DEFAULT 'admin',assigned_to uuid,assignees uuid[] NOT NULL DEFAULT '{}',completed_by uuid,completed_at timestamptz);
CREATE TABLE public.clients(id uuid PRIMARY KEY,full_name text,status text NOT NULL,archived boolean NOT NULL,service_tier text,assigned_coach_id uuid);
CREATE TABLE public.competition_handling(client_id uuid,handler_user_id uuid,status text,access_starts_on date,access_ends_on date);
CREATE TABLE public.fixture_mfa(user_id uuid,session_id uuid);
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT nullif(current_setting('request.jwt.claims',true),'')::jsonb
$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT (auth.jwt()->>'sub')::uuid
$$;
CREATE FUNCTION public.jwt_session_id() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT (auth.jwt()->>'session_id')::uuid
$$;
CREATE FUNCTION public.two_step_session_live(_uid uuid,_session uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER AS $$
 SELECT EXISTS (SELECT 1 FROM public.fixture_mfa m JOIN auth.sessions s
  ON s.id=m.session_id AND s.user_id=m.user_id
  WHERE m.user_id=_uid AND m.session_id=_session AND (s.not_after IS NULL OR s.not_after>now()))
$$;
REVOKE ALL ON FUNCTION public.two_step_session_live(uuid,uuid) FROM PUBLIC,authenticated,anon;
GRANT USAGE ON SCHEMA auth TO authenticated,anon;

INSERT INTO auth.users(id) VALUES
 ('10000000-0000-0000-0000-000000000001'),('10000000-0000-0000-0000-000000000002'),
 ('20000000-0000-0000-0000-000000000001'),('20000000-0000-0000-0000-000000000002');
INSERT INTO auth.sessions(id,user_id) VALUES
 ('30000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001'),
 ('30000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001'),
 ('30000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000002'),
 ('30000000-0000-0000-0000-000000000004','20000000-0000-0000-0000-000000000001');
INSERT INTO public.user_roles VALUES
 ('10000000-0000-0000-0000-000000000001','admin'),('10000000-0000-0000-0000-000000000002','admin'),
 ('20000000-0000-0000-0000-000000000001','coach'),('20000000-0000-0000-0000-000000000002','coach');
INSERT INTO public.business_owners VALUES ('10000000-0000-0000-0000-000000000001');
INSERT INTO public.coaches(id,user_id,full_name,status,archived) VALUES
 ('40000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','Coach A','Active',false),
 ('40000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002','Coach B','Active',false),
 ('40000000-0000-0000-0000-000000000003',null,'Draft','Active',false);
INSERT INTO public.clients VALUES
 ('50000000-0000-0000-0000-000000000001','A athlete','Active',false,'coaching','40000000-0000-0000-0000-000000000001'),
 ('50000000-0000-0000-0000-000000000002','B athlete','Active',false,'coaching','40000000-0000-0000-0000-000000000002'),
 ('50000000-0000-0000-0000-000000000003','Handled athlete','Active',false,'coaching',null),
 ('50000000-0000-0000-0000-000000000004','Cancelled athlete','Active',false,'coaching',null);
INSERT INTO public.competition_handling VALUES
 ('50000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-000000000001','active',null,null),
 ('50000000-0000-0000-0000-000000000004','20000000-0000-0000-0000-000000000001','cancelled',null,null);

ALTER TABLE public.clients ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.clients TO authenticated;
CREATE POLICY fixture_coach_clients ON public.clients FOR SELECT TO authenticated USING (
 assigned_coach_id=(SELECT c.id FROM public.coaches c WHERE c.user_id=auth.uid() AND c.status='Active')
 OR EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id=auth.uid() AND r.role='admin')
);
GRANT SELECT ON public.coaches, public.user_roles TO authenticated;

INSERT INTO public.profiles(id,full_name,phone) VALUES
 ('20000000-0000-0000-0000-000000000001','Coach A','+12045550101'),
 ('20000000-0000-0000-0000-000000000002','Coach B','+12045550102');
UPDATE auth.users SET email='coach-a@example.test' WHERE id='20000000-0000-0000-0000-000000000001';
INSERT INTO public.tasks(id,owner_user_id,assigned_to,assignees) VALUES
 ('60000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',null,'{}'),
 ('60000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002',null,'{}'),
 ('60000000-0000-0000-0000-000000000003',null,'20000000-0000-0000-0000-000000000001',ARRAY['20000000-0000-0000-0000-000000000001'::uuid]),
 ('60000000-0000-0000-0000-000000000004',null,'20000000-0000-0000-0000-000000000002',ARRAY['20000000-0000-0000-0000-000000000002'::uuid]);
