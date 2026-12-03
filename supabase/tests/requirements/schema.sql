-- Minimal stand-ins for what 20271206090000_unified_requirements.sql uses: auth.uid(),
-- roles, auth.users, user_roles + has_role, is_admin_viewer, coaches + coached_client_ids,
-- organizations + jf_org_id, organization_members, clients, profiles, documents, the legal
-- tables, enums and acceptance triggers as production has them, nf_forms / nf_questions.
\set ON_ERROR_STOP 1

create schema if not exists auth;
create table auth_ctx (uid uuid, role text);
insert into auth_ctx values (null, null);
create function auth.uid() returns uuid language sql stable as $$ select uid from public.auth_ctx limit 1 $$;
create function t_as(_uid uuid) returns void language sql as $$ update public.auth_ctx set uid = _uid, role = 'authenticated' $$;
create function t_as_service() returns void language sql as $$ update public.auth_ctx set uid = null, role = 'service_role' $$;
create function auth.role() returns text language sql stable as $$ select role from public.auth_ctx limit 1 $$;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
grant usage on schema public, auth to authenticated, anon, service_role;
grant select, update on auth_ctx to authenticated, anon, service_role;

create table auth.users (id uuid primary key, email text);
grant select on auth.users to service_role;

create type app_role as enum ('admin', 'client', 'coach', 'finance');
create table user_roles (user_id uuid references auth.users(id) on delete cascade, role app_role, unique (user_id, role));
create function has_role(_user_id uuid, _role app_role) returns boolean language sql stable security definer as $$
  select exists (select 1 from user_roles where user_id = _user_id and role = _role) $$;
create table admin_viewers (user_id uuid primary key);
create function is_admin_viewer() returns boolean language sql stable security definer as $$
  select exists (select 1 from admin_viewers where user_id = auth.uid()) $$;

create table organizations (id uuid primary key, kind text, name text);
insert into organizations values ('00000000-0000-0000-0000-00000000000f', 'jf', 'JF Effect');
create function jf_org_id() returns uuid language sql stable as $$ select '00000000-0000-0000-0000-00000000000f'::uuid $$;
create table organization_members (org_id uuid, user_id uuid, role text check (role in ('owner','admin','coach','finance','specialist')),
  status text check (status in ('active','revoked')), primary key (org_id, user_id));

create table coaches (id uuid primary key default gen_random_uuid(), user_id uuid unique, status text not null default 'Active', archived boolean not null default false);
create table profiles (id uuid primary key references auth.users(id) on delete cascade, full_name text, email text);
create table clients (id uuid primary key default gen_random_uuid(), user_id uuid, full_name text, email text,
  service_tier text not null default 'coaching', assigned_coach_id uuid references coaches(id));
create function coached_client_ids() returns setof uuid language sql stable security definer as $$
  select c.id from clients c join coaches co on co.id = c.assigned_coach_id
   where co.user_id = auth.uid() and co.archived = false and co.status = 'Active' $$;

create table documents (id uuid primary key default gen_random_uuid(), owner_user_id uuid, client_id uuid, title text, category text not null);

create type legal_doc_type as enum ('terms','privacy','coaching_disclaimer','medical_disclaimer','nutrition_disclaimer','ai_disclosure','waiver','par_q','upload_consent','media_release','communication_consent','cancellation_policy','custom');
create type legal_version_status as enum ('draft','published','archived');
create type legal_signature_method as enum ('checkbox','typed_name','signature','link_only');
create type legal_audience as enum ('everyone','all_clients','new_clients','selected_users','selected_products','selected_forms','staff');
create table legal_documents (id uuid primary key default gen_random_uuid(), doc_type legal_doc_type not null, slug text not null unique,
  title text not null, audience legal_audience not null default 'all_clients', is_required boolean not null default false,
  is_optional_consent boolean not null default false, archived boolean not null default false, current_version_id uuid,
  public_read_allowed boolean not null default false, created_at timestamptz default now(), updated_at timestamptz default now());
create table legal_document_versions (id uuid primary key default gen_random_uuid(), document_id uuid not null references legal_documents(id),
  version_number int not null, status legal_version_status not null default 'draft', title text not null, summary text, body text not null,
  signature_method legal_signature_method not null default 'checkbox', requires_reacceptance boolean not null default true,
  reacceptance_audience legal_audience not null default 'all_clients', needs_legal_review boolean not null default true, legal_review_note text,
  published_at timestamptz, unique (document_id, version_number));
create type legal_acceptance_context as enum ('onboarding','account_centre','form_submission','agreement','upload','reaccept_prompt','public_form','signup','custom');
create table legal_acceptances (id uuid primary key default gen_random_uuid(),
  user_id uuid not null constraint legal_acceptances_user_id_fkey references auth.users(id) on delete cascade,
  client_id uuid references clients(id) on delete set null,
  document_id uuid not null references legal_documents(id), version_id uuid not null references legal_document_versions(id),
  context legal_acceptance_context not null default 'agreement', context_ref text, signature_method legal_signature_method not null default 'checkbox',
  checkbox_checked boolean not null default false, typed_name text, acknowledgement_text text not null default 'I agree',
  rendered_snapshot text, ip_address inet, user_agent text, accepted_at timestamptz not null default now(),
  revoked_at timestamptz, revoked_reason text, superseded_by uuid references legal_acceptances(id), created_at timestamptz not null default now());
-- production's triggers as they were before this migration (it replaces both functions)
create function tg_legal_acceptance_stamp() returns trigger language plpgsql security definer set search_path = public as $$
declare v legal_document_versions%rowtype;
begin
  select * into v from legal_document_versions where id = new.version_id;
  if not found or v.document_id is distinct from new.document_id then raise exception 'version' using errcode = 'check_violation'; end if;
  if v.status is distinct from 'published' then raise exception 'unpublished' using errcode = 'check_violation'; end if;
  new.rendered_snapshot := v.body; new.created_at := now(); return new;
end $$;
create function tg_legal_acceptance_keep() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from auth.users u where u.id = old.user_id) then return old; end if;
    raise exception 'kept' using errcode = 'check_violation';
  end if;
  if new.user_id is distinct from old.user_id or new.version_id is distinct from old.version_id then raise exception 'kept' using errcode = 'check_violation'; end if;
  return new;
end $$;
create trigger trg_legal_acceptance_stamp before insert on legal_acceptances for each row execute function tg_legal_acceptance_stamp();
create trigger trg_legal_acceptance_keep before delete or update on legal_acceptances for each row execute function tg_legal_acceptance_keep();
create table legal_consent_preferences (id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade, client_id uuid references clients(id) on delete set null,
  consent_key text not null, granted boolean not null, source_acceptance_id uuid references legal_acceptances(id),
  updated_at timestamptz not null default now(), created_at timestamptz not null default now(), unique (user_id, consent_key));

create table nf_forms (id uuid primary key default gen_random_uuid(), title text, description text, form_type text, recurrence text, active boolean,
  archived boolean, kind text, visibility text, button_label text, requires_client_identity boolean, category text, is_template boolean,
  allow_updates boolean, settings jsonb);
create table nf_questions (id uuid primary key, form_id uuid references nf_forms(id) on delete cascade, order_index int, question_type text, label text,
  help_text text, required boolean, options jsonb, validation jsonb, conditional_logic jsonb);

create function t_assert(_ok boolean, _msg text) returns void language plpgsql as $$
begin if not coalesce(_ok, false) then raise exception 'ASSERT FAILED: %', _msg; end if; raise notice 'ok: %', _msg; end $$;

-- Production's documents, as they stood on Dec 2 2026 (slugs, what's published, who accepted).
insert into auth.users values
  ('00000000-0000-0000-0000-0000000000a1', 'owner@example.test'),
  ('00000000-0000-0000-0000-0000000000c1', 'coach@example.test'),
  ('00000000-0000-0000-0000-0000000000f1', 'finance@example.test'),
  ('00000000-0000-0000-0000-0000000000d1', 'marc@example.test'),
  ('00000000-0000-0000-0000-0000000000d2', 'nico@example.test');
insert into user_roles values
  ('00000000-0000-0000-0000-0000000000a1', 'admin'),
  ('00000000-0000-0000-0000-0000000000c1', 'coach'),
  ('00000000-0000-0000-0000-0000000000f1', 'finance'),
  ('00000000-0000-0000-0000-0000000000d1', 'client'),
  ('00000000-0000-0000-0000-0000000000d2', 'client');
insert into admin_viewers values ('00000000-0000-0000-0000-0000000000f1');
insert into coaches (id, user_id) values ('00000000-0000-0000-0000-0000000000cc', '00000000-0000-0000-0000-0000000000c1');
insert into clients (id, user_id, full_name, assigned_coach_id) values
  ('00000000-0000-0000-0000-0000000001d1', '00000000-0000-0000-0000-0000000000d1', 'Marc', '00000000-0000-0000-0000-0000000000cc'),
  ('00000000-0000-0000-0000-0000000001d2', '00000000-0000-0000-0000-0000000000d2', 'Nico', null);

do $$
declare s text; d uuid; v uuid;
begin
  foreach s in array array['terms-of-service','privacy-policy','membership-agreement','recurring-billing-disclosure','cancellation-and-refund-policy'] loop
    insert into legal_documents (doc_type, slug, title, audience, is_required, public_read_allowed) values ('custom', s, s, 'everyone', true, true) returning id into d;
    insert into legal_document_versions (document_id, version_number, status, title, body, needs_legal_review, published_at)
      values (d, 1, 'published', s, 'body', false, now()) returning id into v;
    update legal_documents set current_version_id = v where id = d;
  end loop;
  foreach s in array array['coaching-disclaimer','medical-injury-disclaimer','nutrition-disclaimer','ai-assisted-coaching-disclosure','upload-and-progress-photo-consent','media-and-testimonial-release','communication-consent'] loop
    insert into legal_documents (doc_type, slug, title) values ('custom', s, s) returning id into d;
    insert into legal_document_versions (document_id, version_number, status, title, body) values (d, 1, 'draft', s, 'draft');
  end loop;
end $$;
insert into legal_acceptances (user_id, document_id, version_id)
  select '00000000-0000-0000-0000-0000000000d1', d.id, d.current_version_id from legal_documents d where d.slug = 'terms-of-service';
insert into legal_consent_preferences (user_id, client_id, consent_key, granted) values
  ('00000000-0000-0000-0000-0000000000d1', null, 'marketing_email', true);
insert into profiles (id, full_name, email) values ('00000000-0000-0000-0000-0000000000d2', 'Nico Profile', 'nico@example.test');
update clients set email = 'marc@coaching.test' where full_name = 'Marc';
