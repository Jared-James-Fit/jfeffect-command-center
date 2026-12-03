-- Minimal stand-ins for what 20271206100000_cleo_control_center.sql reads and
-- writes: the auth context, roles and the cleo_actions table it extends. An
-- admin and a coach.
\set ON_ERROR_STOP 1

create schema if not exists auth;
create table auth.users (id uuid primary key);
create table auth_ctx (uid uuid);
insert into auth_ctx values (null);
create function auth.uid() returns uuid language sql stable as $$ select uid from public.auth_ctx limit 1 $$;
create function t_as(_uid uuid) returns void language sql as $$ update public.auth_ctx set uid = _uid $$;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;
alter role service_role bypassrls;
grant usage on schema public, auth to authenticated, anon, service_role;
grant select, update on auth_ctx to authenticated, anon, service_role;
grant select on auth.users to service_role;

create type app_role as enum ('admin', 'client', 'coach', 'finance');
create table user_roles (user_id uuid, role app_role, unique (user_id, role));
create function has_role(_user_id uuid, _role app_role) returns boolean language sql stable security definer as $$
  select exists (select 1 from public.user_roles where user_id = _user_id and role = _role) $$;

create table cleo_actions (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid not null references auth.users (id) on delete cascade,
  kind text not null, params jsonb not null default '{}'::jsonb, summary text not null, permission text not null,
  status text not null default 'proposed', result text, error text, done_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
grant select on cleo_actions to authenticated;
grant all on cleo_actions to service_role;

insert into auth.users values ('00000000-0000-0000-0000-0000000000ad'), ('00000000-0000-0000-0000-00000000c0c1');
insert into user_roles values ('00000000-0000-0000-0000-0000000000ad', 'admin'), ('00000000-0000-0000-0000-00000000c0c1', 'coach');
