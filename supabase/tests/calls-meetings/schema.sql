-- Minimal stand-ins for what 20271208090000_calls_and_meetings.sql reads and
-- writes: the auth context, roles, coaches, clients, bookings, forms,
-- submissions, check-ins, meetings, and the cron / net / vault pieces the
-- schedule calls. Coach Ana (one client, Sam), coach Ben (client Lee), an admin.
\set ON_ERROR_STOP 1

create schema if not exists auth;
create table auth_ctx (uid uuid, role text);
insert into auth_ctx values (null, null);
create function auth.uid() returns uuid language sql stable as $$ select uid from public.auth_ctx limit 1 $$;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;
grant usage on schema public, auth to authenticated, anon, service_role;
grant select, update on auth_ctx to authenticated, anon, service_role;

create type app_role as enum ('admin', 'client', 'coach', 'finance');
create table user_roles (user_id uuid, role app_role, unique (user_id, role));
create function has_role(_user_id uuid, _role app_role) returns boolean language sql stable security definer as $$
  select exists (select 1 from public.user_roles where user_id = _user_id and role = _role) $$;
create table coaches (id uuid primary key default gen_random_uuid(), user_id uuid unique, full_name text, phone text);
create function current_coach_id() returns uuid language sql stable security definer as $$
  select id from public.coaches where user_id = auth.uid() $$;
create table clients (
  id uuid primary key default gen_random_uuid(), user_id uuid, first_name text, archived boolean not null default false,
  service_tier text not null default 'coaching', assigned_coach_id uuid references coaches(id));
create function coached_client_ids() returns setof uuid language sql stable security definer as $$
  select c.id from public.clients c join public.coaches k on k.id = c.assigned_coach_id where k.user_id = auth.uid() $$;
create table pt_sessions (
  id uuid primary key default gen_random_uuid(), client_id uuid references clients(id) on delete cascade,
  starts_at timestamptz, status text not null default 'Scheduled', wants_meet boolean not null default false,
  meet_link text, updated_at timestamptz not null default now());
create table nf_forms (id uuid primary key default gen_random_uuid(), title text);
create table nf_submissions (
  id uuid primary key default gen_random_uuid(), form_id uuid references nf_forms(id), client_id uuid references clients(id),
  status text not null default 'in_progress', submitted_at timestamptz, answers_updated_at timestamptz,
  updated_at timestamptz not null default now());
create table messenger_checkins (id uuid primary key default gen_random_uuid(), client_id uuid);
create table coaching_sessions (
  id uuid primary key default gen_random_uuid(), client_id uuid not null references clients(id) on delete cascade,
  coach_user_id uuid, pt_session_id uuid references pt_sessions(id) on delete set null,
  format text not null default 'call', status text not null default 'ready', scheduled_at timestamptz,
  prep_refreshed_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create function tg_coaching_sessions_touch() returns trigger language plpgsql as $$
begin NEW.updated_at := now(); return NEW; end $$;
create trigger coaching_sessions_touch before update on coaching_sessions for each row execute function tg_coaching_sessions_touch();
alter table coaching_sessions enable row level security;
create policy "Staff read their clients" on coaching_sessions for select to authenticated
  using ((select has_role((select auth.uid()), 'admin')) or client_id in (select coached_client_ids()));
grant select on coaching_sessions to authenticated;
grant all on all tables in schema public to service_role;
grant select, insert, update on pt_sessions, nf_submissions to authenticated;

-- what the schedule touches
create schema if not exists cron;
create table cron.job (jobid serial primary key, jobname text, schedule text, command text);
create function cron.schedule(_name text, _sched text, _cmd text) returns int language sql as $$
  insert into cron.job (jobname, schedule, command) values (_name, _sched, _cmd) returning jobid $$;
create function cron.unschedule(_id int) returns boolean language sql as $$ delete from cron.job where jobid = _id returning true $$;
create schema if not exists vault;
create table vault.decrypted_secrets (name text, decrypted_secret text);

-- the team and the clients
insert into coaches (id, user_id, full_name) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000a0a1', 'Ana'),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000b0b1', 'Ben');
insert into user_roles values
  ('00000000-0000-0000-0000-00000000a0a1', 'coach'), ('00000000-0000-0000-0000-00000000b0b1', 'coach'),
  ('00000000-0000-0000-0000-0000000000ad', 'admin'), ('00000000-0000-0000-0000-00000000c0c1', 'client');
insert into clients (id, user_id, first_name, assigned_coach_id) values
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000c0c1', 'Sam', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000000000c2', null, 'Lee', '00000000-0000-0000-0000-0000000000b1');
insert into nf_forms (id, title) values ('00000000-0000-0000-0000-00000000f001', 'Before our call');
select 'ok: schema' as result;
