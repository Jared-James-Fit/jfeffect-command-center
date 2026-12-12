-- Stand-ins for the tables and helpers that drizzle/migrations/0059_coach_exercises.sql
-- and 0061_member_exercises.sql build on, with the exercises policies and duplicate
-- guard as production had them before 0059, so both migrations replace real rules. Name helpers are simplified (lowercase,
-- alphanumerics only); the rules under test don't depend on their detail.
\set ON_ERROR_STOP 1

create extension if not exists pgcrypto;
create schema if not exists auth;
create table auth_ctx (uid uuid, role text);
insert into auth_ctx values (null, null);
create function auth.uid() returns uuid language sql stable as $$ select uid from public.auth_ctx limit 1 $$;
create function t_as(_uid uuid) returns void language sql as $$ update public.auth_ctx set uid = _uid, role = 'authenticated' $$;
create function t_as_service() returns void language sql as $$ update public.auth_ctx set uid = null, role = 'service_role' $$;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role bypassrls; end if;
end $$;
grant usage on schema public, auth to authenticated, anon, service_role;
grant select, update on auth_ctx to authenticated, anon, service_role;

create type app_role as enum ('admin', 'client', 'coach');
create table user_roles (user_id uuid, role app_role, unique (user_id, role));
create function has_role(_user_id uuid, _role app_role) returns boolean language sql stable security definer as $$
  select exists (select 1 from user_roles where user_id = _user_id and role = _role) $$;

create table coaches (id uuid primary key default gen_random_uuid(), user_id uuid unique,
  status text not null default 'Active', archived boolean not null default false);
create table clients (id uuid primary key default gen_random_uuid(), user_id uuid,
  assigned_coach_id uuid references coaches(id), service_tier text not null default 'coaching');

create function is_active_coach(_user uuid) returns boolean language sql stable security definer as $$
  select exists (select 1 from coaches where user_id = _user and status = 'Active' and not archived) $$;
grant execute on function is_active_coach(uuid) to authenticated;

create function pl_norm_exercise_name(_name text) returns text language sql immutable as $$
  select regexp_replace(lower(btrim(coalesce(_name, ''))), '[^a-z0-9]+', '', 'g') $$;
create function exercise_identity_name(value text) returns text language sql immutable as $$
  select pl_norm_exercise_name(value) $$;
create function exercise_dup_key(value text) returns text language sql immutable as $$
  select array_to_string(array(select w from regexp_split_to_table(lower(coalesce(value, '')), '[^a-z0-9]+') w where w <> '' order by w), ' ') $$;

-- exercises, as 20260603185009 left it
create table exercises (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  muscle_group text, equipment text, video_url text,
  archived boolean not null default false, archived_at timestamptz, archived_by uuid,
  created_at timestamptz not null default now()
);
alter table exercises enable row level security;
grant select, insert, update, delete on exercises to authenticated;
grant all on exercises to service_role;
create policy "All auth read exercises" on exercises for select to authenticated using (true);
create policy "Admin manage exercises" on exercises for all to authenticated
  using (public.has_role(auth.uid(), 'admin')) with check (public.has_role(auth.uid(), 'admin'));

create table exercise_aliases (alias_key text primary key, alias_name text, exercise_id uuid references exercises(id) on delete cascade, source text default 'manual');
alter table exercise_aliases enable row level security;
grant select, insert, update, delete on exercise_aliases to authenticated;
grant all on exercise_aliases to service_role;
create policy "read aliases" on exercise_aliases for select to authenticated using (true);
create policy "Staff manage exercise aliases" on exercise_aliases for all to authenticated
  using (has_role(auth.uid(), 'admin') or has_role(auth.uid(), 'coach'))
  with check (has_role(auth.uid(), 'admin') or has_role(auth.uid(), 'coach'));

-- 20261005230000 duplicate guard v3 (invoker), alias guard, resolver
create function prevent_duplicate_exercise_identity() returns trigger language plpgsql as $$
declare existing_id uuid;
begin
  if coalesce(new.archived, false) then return new; end if;
  select id into existing_id from exercises where id is distinct from new.id and coalesce(archived, false) = false
     and exercise_identity_name(name) = exercise_identity_name(new.name) limit 1;
  if existing_id is not null then
    raise exception 'Exercise already exists as canonical id %; reuse the existing exercise instead of creating a duplicate.', existing_id using errcode = '23505';
  end if;
  return new;
end $$;
create trigger exercises_prevent_duplicate_identity before insert or update of name, archived on exercises
for each row execute function prevent_duplicate_exercise_identity();
create function exercise_aliases_guard() returns trigger language plpgsql as $$
begin new.alias_key := pl_norm_exercise_name(new.alias_name); return new; end $$;
create trigger exercise_aliases_guard_trg before insert or update on exercise_aliases for each row execute function exercise_aliases_guard();
create function resolve_exercise_id(_name text) returns uuid language plpgsql stable as $$
declare hit uuid; begin
  select min(id::text)::uuid into hit from exercises where not archived and pl_norm_exercise_name(name) = pl_norm_exercise_name(_name);
  return hit; end $$;

-- programs
create table pl_blocks (id uuid primary key default gen_random_uuid(), client_id uuid references clients(id), created_by uuid);
create table pl_weeks (id uuid primary key default gen_random_uuid(), block_id uuid references pl_blocks(id));
create table pl_days (id uuid primary key default gen_random_uuid(), week_id uuid references pl_weeks(id));
create table pl_exercise_rows (id uuid primary key default gen_random_uuid(), day_id uuid references pl_days(id),
  exercise_id uuid references exercises(id) on delete set null, exercise_name_override text, sets int);
grant all on pl_blocks, pl_weeks, pl_days, pl_exercise_rows to authenticated, service_role;
-- 20261003190000 autolink: a typed name links to the library
create function pl_exercise_rows_autolink() returns trigger language plpgsql as $$
begin
  if new.exercise_id is null and btrim(coalesce(new.exercise_name_override, '')) <> '' then
    new.exercise_id := resolve_exercise_id(new.exercise_name_override);
  end if;
  return new;
end $$;
create trigger trg_pl_exercise_rows_autolink before insert or update of exercise_id, exercise_name_override on pl_exercise_rows
for each row execute function pl_exercise_rows_autolink();

create table athlete_programs (id uuid primary key default gen_random_uuid(), owner_id uuid, title text,
  visibility text not null default 'private', days jsonb not null default '[]', plan jsonb);
grant all on athlete_programs to authenticated, service_role;

-- what history references
create table member_set_logs (id uuid primary key default gen_random_uuid(), exercise_id uuid references exercises(id) on delete set null);
create table pl_client_maxes (id uuid primary key default gen_random_uuid(), exercise_id uuid, source_exercise_id uuid);
create table pl_exercise_notes (id uuid primary key default gen_random_uuid(), exercise_id uuid);
create table member_exercise_notes (id uuid primary key default gen_random_uuid(), exercise_id uuid);
create table member_exercise_swaps (id uuid primary key default gen_random_uuid(), exercise_id uuid);
create table warmup_assignments (id uuid primary key default gen_random_uuid(), exercise_id uuid);
create table athlete_exercise_setups (id uuid primary key default gen_random_uuid(), exercise_id uuid);
grant all on member_set_logs to authenticated, service_role;

-- The team: admin Jo; coach Ana coaching Marc; coach Ben coaching Nico;
-- Fay, a free member (self-serve, no coach).
insert into user_roles values
  ('00000000-0000-0000-0000-00000000000a', 'admin'),
  ('00000000-0000-0000-0000-0000000000a1', 'coach'),
  ('00000000-0000-0000-0000-0000000000b1', 'coach');
insert into coaches (id, user_id) values
  ('10000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a1'),
  ('10000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b1');
insert into clients (id, user_id, assigned_coach_id, service_tier) values
  ('20000000-0000-0000-0000-00000000000c', '00000000-0000-0000-0000-00000000000c', '10000000-0000-0000-0000-0000000000a1', 'coaching'),
  ('20000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-00000000000d', '10000000-0000-0000-0000-0000000000b1', 'coaching'),
  ('20000000-0000-0000-0000-00000000000f', '00000000-0000-0000-0000-00000000000f', null, 'self_serve');
insert into exercises (id, name) values
  ('30000000-0000-0000-0000-000000000001', 'Back Squat'),
  ('30000000-0000-0000-0000-000000000002', 'Bench Press');
insert into exercise_aliases (alias_name, exercise_id) values ('Squat', '30000000-0000-0000-0000-000000000001');
-- Marc's and Nico's programs
insert into pl_blocks (id, client_id) values
  ('40000000-0000-0000-0000-00000000000c', '20000000-0000-0000-0000-00000000000c'),
  ('40000000-0000-0000-0000-00000000000d', '20000000-0000-0000-0000-00000000000d');
insert into pl_weeks (id, block_id) values
  ('50000000-0000-0000-0000-00000000000c', '40000000-0000-0000-0000-00000000000c'),
  ('50000000-0000-0000-0000-00000000000d', '40000000-0000-0000-0000-00000000000d');
insert into pl_days (id, week_id) values
  ('60000000-0000-0000-0000-00000000000c', '50000000-0000-0000-0000-00000000000c'),
  ('60000000-0000-0000-0000-00000000000d', '50000000-0000-0000-0000-00000000000d');
