-- Run on a fresh PostgreSQL database as the test database owner.
\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE authenticated;
CREATE ROLE anon;
CREATE SCHEMA auth;
CREATE SCHEMA storage;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT string_to_array(name, '/')
$$;
CREATE TYPE public.app_role AS ENUM ('admin');
CREATE FUNCTION public.has_role(actor uuid, role public.app_role) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT actor = '00000000-0000-0000-0000-000000000007'::uuid
$$;
CREATE FUNCTION public.is_admin_viewer() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT auth.uid() = '00000000-0000-0000-0000-000000000009'::uuid
$$;
CREATE FUNCTION public.coached_client_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  SELECT '10000000-0000-0000-0000-000000000001'::uuid
  WHERE auth.uid() = '00000000-0000-0000-0000-000000000008'::uuid
$$;
-- Existing group helpers distinguish signed-in participants, an outgoing
-- pending request, and members who can write to the group.
CREATE FUNCTION public.chat_can_see(group_id uuid, actor uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT group_id IN ('20000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002')
     AND actor IN ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002')
$$;
CREATE FUNCTION public.chat_can_post(group_id uuid, actor uuid, attachments jsonb) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT public.chat_can_see(group_id, actor) AND (right(group_id::text, 1) = '1' OR jsonb_array_length(attachments) = 0)
$$;
CREATE TABLE public.clients (id uuid PRIMARY KEY, user_id uuid, service_tier text);
CREATE TABLE public.messages (
  id bigint GENERATED ALWAYS AS IDENTITY,
  client_id uuid REFERENCES public.clients,
  sender_id uuid,
  sender_role text,
  is_internal_note boolean DEFAULT false,
  priority text,
  deleted_at timestamptz,
  delivery_status text DEFAULT 'sent',
  attachments jsonb NOT NULL DEFAULT '[]'
);
CREATE TABLE storage.objects (bucket_id text NOT NULL, name text NOT NULL);
GRANT USAGE ON SCHEMA auth, storage TO authenticated;
GRANT SELECT ON public.clients TO authenticated;
GRANT INSERT, SELECT ON public.messages, storage.objects TO authenticated;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Client send own messages" ON public.messages FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid() AND c.service_tier = 'coaching'));
CREATE POLICY client_read_and_staff ON public.messages FOR SELECT TO authenticated USING (
  NOT is_internal_note AND EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.user_id = auth.uid())
);
CREATE POLICY "Admin manage message-attachments" ON storage.objects FOR ALL TO authenticated
  USING (bucket_id = 'message-attachments' AND public.has_role(auth.uid(), 'admin'));
CREATE POLICY "view-only logins read admin buckets" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'message-attachments' AND public.is_admin_viewer());

INSERT INTO public.clients VALUES
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001', 'self_serve'),
  ('10000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000002', 'self_serve'),
  ('10000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000003', 'self_serve'),
  ('10000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-000000000004', 'coaching'),
  ('10000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-000000000005', 'self_serve');
INSERT INTO public.messages (client_id, sender_role, is_internal_note, deleted_at, delivery_status) VALUES
  ('10000000-0000-0000-0000-000000000001', 'admin', false, NULL, 'sent'),
  ('10000000-0000-0000-0000-000000000002', 'admin', false, NULL, 'sent'),
  ('10000000-0000-0000-0000-000000000003', 'admin', true, NULL, 'sent'),
  ('10000000-0000-0000-0000-000000000005', 'admin', false, now(), 'sent'),
  ('10000000-0000-0000-0000-000000000005', 'admin', false, NULL, 'scheduled');

\ir ../../migrations/20271214090000_messenger_attachment_access.sql

CREATE FUNCTION expect_rls(query text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE query;
  RAISE EXCEPTION 'RLS allowed an unauthorized write';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END
$$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001', true);
INSERT INTO public.messages (client_id, sender_id, sender_role, attachments) VALUES
  ('10000000-0000-0000-0000-000000000001', auth.uid(), 'client',
   '[{"type":"pdf","size":48761,"mime":"application/pdf","storage_path":"10000000-0000-0000-0000-000000000001/file.pdf"}]');
SELECT expect_rls($$INSERT INTO public.messages (client_id, sender_id, sender_role) VALUES
  ('10000000-0000-0000-0000-000000000002', auth.uid(), 'client')$$);
SELECT expect_rls($$INSERT INTO public.messages (client_id, sender_id, sender_role) VALUES
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002', 'client')$$);
SELECT expect_rls($$INSERT INTO public.messages (client_id, sender_id, sender_role, is_internal_note) VALUES
  ('10000000-0000-0000-0000-000000000001', auth.uid(), 'client', true)$$);
SELECT expect_rls($$INSERT INTO public.messages (client_id, sender_id, sender_role, priority) VALUES
  ('10000000-0000-0000-0000-000000000001', auth.uid(), 'client', 'Important')$$);
INSERT INTO storage.objects VALUES ('message-attachments', 'group/20000000-0000-0000-0000-000000000001/file.pdf');
SELECT expect_rls($$INSERT INTO storage.objects VALUES ('message-attachments', 'group/20000000-0000-0000-0000-000000000002/request.pdf')$$);
SELECT expect_rls($$INSERT INTO storage.objects VALUES ('message-attachments', 'group/invalid/stray.pdf')$$);

SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002', true);
INSERT INTO public.messages (client_id, sender_id, sender_role) VALUES
  ('10000000-0000-0000-0000-000000000002', auth.uid(), 'client');
DO $$ BEGIN
  IF (SELECT count(*) FROM storage.objects) <> 1 THEN RAISE EXCEPTION 'Group recipient cannot open file'; END IF;
END $$;

SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000003', true);
SELECT expect_rls($$INSERT INTO public.messages (client_id, sender_id, sender_role) VALUES
  ('10000000-0000-0000-0000-000000000003', auth.uid(), 'client')$$);
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM storage.objects) THEN RAISE EXCEPTION 'Unrelated member can open private group file'; END IF;
END $$;

SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000004', true);
INSERT INTO public.messages (client_id, sender_id, sender_role) VALUES
  ('10000000-0000-0000-0000-000000000004', auth.uid(), 'client');

SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000005', true);
SELECT expect_rls($$INSERT INTO public.messages (client_id, sender_id, sender_role) VALUES
  ('10000000-0000-0000-0000-000000000005', auth.uid(), 'client')$$);

SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000007', true);
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM storage.objects) THEN RAISE EXCEPTION 'Admin can open unrelated private group file'; END IF;
END $$;
INSERT INTO storage.objects VALUES ('message-attachments', '10000000-0000-0000-0000-000000000001/coach.pdf');

SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000008', true);
DO $$ BEGIN
  IF (SELECT count(*) FROM storage.objects) <> 1 THEN RAISE EXCEPTION 'Assigned coach cannot open a client file'; END IF;
END $$;
INSERT INTO storage.objects VALUES ('message-attachments', '10000000-0000-0000-0000-000000000001/assigned.pdf');
SELECT expect_rls($$INSERT INTO storage.objects VALUES ('message-attachments', '10000000-0000-0000-0000-000000000002/unassigned.pdf')$$);

SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000009', true);
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM storage.objects WHERE name LIKE 'group/%') THEN RAISE EXCEPTION 'Viewer can open private group file'; END IF;
END $$;
ROLLBACK;
