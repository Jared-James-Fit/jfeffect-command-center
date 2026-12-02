-- Minimal stand-ins for what 20271206090000_cleo_tasks_activity.sql reads and
-- changes: the auth context, roles, clients and their coaches, profiles, and
-- the history tables activity_feed() reads (columns as in production). A coach
-- (Ana) with one client (Sam), a second coach (Ben) with another (Lee), and an admin.
\set ON_ERROR_STOP 1

create schema if not exists auth;
create table auth.users (id uuid primary key);
create table auth_ctx (uid uuid, role text);
insert into auth_ctx values (null, null);
create function auth.uid() returns uuid language sql stable as $$ select uid from public.auth_ctx limit 1 $$;
create function t_as(_uid uuid) returns void language sql as $$ update public.auth_ctx set uid = _uid, role = 'authenticated' $$;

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
create table coaches (id uuid primary key default gen_random_uuid(), user_id uuid unique);
create table clients (id uuid primary key default gen_random_uuid(), user_id uuid, full_name text, preferred_name text, assigned_coach_id uuid references coaches(id));
create function coached_client_ids() returns setof uuid language sql stable security definer as $$
  select c.id from public.clients c join public.coaches k on k.id = c.assigned_coach_id where k.user_id = auth.uid() $$;
create table profiles (id uuid primary key, full_name text);
create table summer_messages (id uuid primary key default gen_random_uuid());

-- as created by 20261101090000_cleo_actions.sql and 20270507093000
create table public.cleo_actions (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid not null references auth.users (id) on delete cascade,
  message_id uuid references public.summer_messages (id) on delete set null,
  kind text not null,
  params jsonb not null default '{}'::jsonb,
  summary text not null,
  permission text not null,
  status text not null default 'proposed'
    check (status in ('proposed', 'cancelled', 'awaiting_approval', 'declined', 'running', 'done', 'failed')),
  result text, error text,
  decided_by uuid, decided_at timestamptz, done_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  executed_as uuid
);
create table pl_program_versions (id uuid primary key default gen_random_uuid(), client_id uuid, block_id uuid, kind text not null, summary text not null,
  payload jsonb not null default '{}', source text not null default 'cleo', cleo_action_id uuid references cleo_actions(id), created_by uuid,
  created_at timestamptz not null default now(), restored_at timestamptz, restored_by uuid, restore_note text, template_id uuid, edit_id uuid);
create table cardio_plan_versions (id uuid primary key default gen_random_uuid(), client_id uuid not null, version_no int not null, sessions jsonb not null default '[]',
  effective_date date not null default current_date, state text not null default 'live', weekly_minutes int, weekly_sessions int, change_lines text[] not null default '{}',
  note text, source text not null default 'coach', published_by uuid, published_at timestamptz not null default now(), closes jsonb not null default '[]',
  created_ids text[] not null default '{}', message_id uuid, quality jsonb, restored_from uuid);
create table nutrition_plan_revisions (id uuid primary key default gen_random_uuid(), client_id uuid not null, plan_id uuid not null, captured_at timestamptz not null default now(),
  prior_updated_at timestamptz, actor_id uuid, source text not null check (source in ('coach','cleo','undo')), snapshot jsonb not null default '{}');
create table nutrition_plan_edits (id uuid primary key default gen_random_uuid(), client_id uuid not null, target_id uuid not null, instructions text not null,
  status text not null default 'ready', applied_at timestamptz, applied_by uuid, created_at timestamptz not null default now(),
  before_meal_plan_text text not null default '', before_targets_text text not null default '', created_by uuid, error text, meal_plan_text text, model text,
  progress jsonb, restore jsonb, targets_text text, updated_at timestamptz not null default now());
create table client_context_history (id bigserial primary key, client_id uuid not null, field text not null, old_value text, new_value text, source text not null,
  changed_by uuid, changed_at timestamptz not null default now());
create table client_goal_events (id bigserial primary key, client_id uuid not null, goal_id uuid, actor text not null, actor_id uuid, action text not null,
  detail jsonb not null default '{}', at timestamptz not null default now());
create table account_lifecycle_events (id uuid primary key default gen_random_uuid(), client_id uuid, user_id uuid, event text not null, actor_user_id uuid,
  actor_role text not null, details jsonb not null default '{}', created_at timestamptz not null default now());
create table pl_schedule_audit (id uuid primary key default gen_random_uuid(), batch_id uuid not null, day_id uuid not null, client_id uuid not null,
  previous_date date, new_date date, previous_source text, new_source text, scope text not null, changed_by uuid not null, changed_by_role text not null,
  note text, created_at timestamptz not null default now());
create table client_file_notes (id uuid primary key default gen_random_uuid(), client_id uuid not null, author_id uuid not null, title text not null, body text not null,
  source text not null default 'client_file', topic text, pinned boolean not null default false, archived_at timestamptz, archived_by uuid, archive_reason text,
  quick_note_id uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), updated_by uuid);
create table autopilot_decisions (id uuid primary key default gen_random_uuid(), client_id uuid not null, headline text not null, decided_by uuid,
  published_at timestamptz, created_at timestamptz not null default now());
grant select, insert, update, delete on all tables in schema public to authenticated, service_role;

-- the team and the clients
insert into auth.users values ('00000000-0000-0000-0000-00000000a0a1'), ('00000000-0000-0000-0000-00000000b0b1'), ('00000000-0000-0000-0000-0000000000ad');
insert into profiles values ('00000000-0000-0000-0000-00000000a0a1', 'Ana Coach'), ('00000000-0000-0000-0000-0000000000ad', 'Jared Admin');
insert into coaches (id, user_id) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000a0a1'),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000b0b1');
insert into user_roles values
  ('00000000-0000-0000-0000-00000000a0a1', 'coach'), ('00000000-0000-0000-0000-00000000b0b1', 'coach'), ('00000000-0000-0000-0000-0000000000ad', 'admin');
insert into clients (id, full_name, preferred_name, assigned_coach_id) values
  ('00000000-0000-0000-0000-0000000000c1', 'Sam Lifter', null, '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000000000c2', 'Lee Other', null, '00000000-0000-0000-0000-0000000000b1');
