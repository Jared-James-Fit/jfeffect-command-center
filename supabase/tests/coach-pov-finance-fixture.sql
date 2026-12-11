-- Synthetic finance login and group tables; never used on production.
INSERT INTO auth.users(id,email) VALUES ('70000000-0000-0000-0000-000000000001','finance@example.test');
INSERT INTO public.profiles(id,full_name) VALUES ('70000000-0000-0000-0000-000000000001','Finance test');
INSERT INTO public.user_roles VALUES ('70000000-0000-0000-0000-000000000001','finance');
CREATE FUNCTION public.caller_mfa_ok(_uid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT _uid IS DISTINCT FROM auth.uid() OR auth.jwt()->>'aal'='aal2' OR public.two_step_session_live(_uid,public.jwt_session_id())
$$;
CREATE FUNCTION public.has_permission(_uid uuid,_permission text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
 SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=_uid AND role='finance') AND _permission IN ('finance.read','admin.view') AND public.caller_mfa_ok(_uid)
$$;
CREATE TABLE public.chat_groups(id uuid PRIMARY KEY,kind text,name text,created_by uuid,archived boolean DEFAULT false,permission_mode text DEFAULT 'everyone',direct_status text DEFAULT 'active',requested_by uuid);
CREATE TABLE public.chat_group_members(group_id uuid,user_id uuid,role text);
CREATE TABLE public.chat_direct_closed(group_id uuid,user_id uuid);
CREATE TABLE public.group_messages(id uuid PRIMARY KEY,group_id uuid,sender_id uuid);
CREATE FUNCTION public.is_group_member(g uuid,u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM public.chat_group_members WHERE group_id=g AND user_id=u) $$;
CREATE FUNCTION public.is_group_admin(g uuid,u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM public.chat_group_members WHERE group_id=g AND user_id=u AND role='admin') $$;
CREATE FUNCTION public.is_coach_or_admin(u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
 SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=u AND role IN ('coach','admin')) OR
  (u=auth.uid() AND public.has_permission(u,'admin.view') AND current_setting('transaction_read_only')='on' AND coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb ? 'x-jf-admin-view')
$$;
CREATE FUNCTION public.user_is_active(u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM auth.users WHERE id=u AND deleted_at IS NULL) $$;
CREATE FUNCTION public.chat_community_ok(u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT public.user_is_active(u) $$;
CREATE FUNCTION public.chat_crew_status(g uuid,u uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT CASE WHEN public.is_group_member(g,u) THEN 'joined' ELSE NULL END $$;
CREATE FUNCTION public.chat_request_cap() RETURNS int LANGUAGE sql IMMUTABLE AS $$ SELECT 3 $$;
-- The policies call the same function as production; 0040 replaces it.
CREATE FUNCTION public.chat_can_see(_group_id uuid,_uid uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT false $$;
ALTER TABLE public.chat_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_messages ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.chat_groups,public.group_messages TO authenticated;
CREATE POLICY groups_read ON public.chat_groups FOR SELECT TO authenticated USING(public.chat_can_see(id,auth.uid()));
CREATE POLICY group_messages_read ON public.group_messages FOR SELECT TO authenticated USING(public.chat_can_see(group_id,auth.uid()));
INSERT INTO public.chat_groups(id,kind,name,created_by,archived) VALUES
 ('80000000-0000-0000-0000-000000000001','group','Coach A group','20000000-0000-0000-0000-000000000001',false),
 ('80000000-0000-0000-0000-000000000002','group','Other group','20000000-0000-0000-0000-000000000002',false),
 ('80000000-0000-0000-0000-000000000003','group','Finance group','10000000-0000-0000-0000-000000000001',false),
 ('80000000-0000-0000-0000-000000000004','group','','20000000-0000-0000-0000-000000000001',true);
INSERT INTO public.chat_group_members VALUES
 ('80000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','admin'),
 ('80000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002','admin'),
 ('80000000-0000-0000-0000-000000000003','70000000-0000-0000-0000-000000000001','member');
INSERT INTO public.group_messages VALUES
 ('90000000-0000-0000-0000-000000000001','80000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001'),
 ('90000000-0000-0000-0000-000000000002','80000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002'),
 ('90000000-0000-0000-0000-000000000003','80000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001');
