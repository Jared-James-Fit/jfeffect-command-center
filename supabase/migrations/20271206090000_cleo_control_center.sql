-- Cleo's Control Center (Admin → Settings → Cleo, Dec 2 2026).
--
--   cleo_config           one row ('main'): the admin's settings for every Cleo
--                         (style, behaviour, knowledge, capabilities switched off,
--                         low-risk actions that run without a tap, proactive
--                         suggestions, model and effort). Shape: src/lib/cleo-config.ts.
--   cleo_config_versions  every saved version, never changed or deleted: who saved
--                         it (the admin, Cleo on a confirmed card, a reset or a
--                         restore), what changed in words, the whole config.
--   cleo_memories         the business's long-term memory: decisions, preferences,
--                         rules and facts the admin confirmed, read into every admin
--                         Cleo conversation. Archived, never deleted by the app.
--   cleo_actions          + execution and verification: when it started, whether the
--                         database read back what it should (`verified`), before and
--                         after in words (`changes`), the rows it made (`ref`), a
--                         direct undo, whether it ran without a tap, the plan it ran in.
--
-- Everything is written by the server after it checks the caller is an admin
-- (cleo-config.server.ts, cleo-actions.server.ts). Admins read; nobody else.
-- Safety rules (who has Cleo, confirmations for messages, money, programs and
-- Cleo's own settings) live in code and cleo_allowed(), never in this config.

create table if not exists public.cleo_config (
  id text primary key default 'main' check (id = 'main'),
  config jsonb not null default '{}'::jsonb,
  version integer not null default 0 check (version >= 0),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.cleo_config_versions (
  id uuid primary key default gen_random_uuid(),
  version integer not null unique check (version > 0),
  config jsonb not null,
  changes text[] not null default '{}',
  note text check (note is null or char_length(note) <= 300),
  source text not null check (source in ('admin', 'cleo', 'reset', 'restore')),
  changed_by uuid references auth.users (id) on delete set null,
  cleo_action_id uuid references public.cleo_actions (id) on delete set null,
  restored_from integer,
  created_at timestamptz not null default now()
);
create index if not exists cleo_config_versions_created_idx on public.cleo_config_versions (created_at desc);

-- A version is a record: only the links to people and cards may clear (their rows going).
create or replace function public.tg_cleo_config_versions_keep()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('jf.allow_history_delete', true), '') = 'on' then
      return old;
    end if;
    raise exception 'Cleo settings versions are kept for good.' using errcode = 'check_violation';
  end if;
  if new.version is distinct from old.version or new.config is distinct from old.config
     or new.changes is distinct from old.changes or new.note is distinct from old.note
     or new.source is distinct from old.source or new.created_at is distinct from old.created_at
     or new.restored_from is distinct from old.restored_from
     or (new.changed_by is distinct from old.changed_by and new.changed_by is not null)
     or (new.cleo_action_id is distinct from old.cleo_action_id and new.cleo_action_id is not null) then
    raise exception 'Cleo settings versions are kept as saved.' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists cleo_config_versions_keep on public.cleo_config_versions;
create trigger cleo_config_versions_keep
  before update or delete on public.cleo_config_versions
  for each row execute function public.tg_cleo_config_versions_keep();

create table if not exists public.cleo_memories (
  id uuid primary key default gen_random_uuid(),
  body text not null check (char_length(btrim(body)) between 3 and 600),
  kind text not null default 'preference' check (kind in ('decision', 'preference', 'rule', 'fact')),
  status text not null default 'active' check (status in ('active', 'archived')),
  source text not null default 'admin' check (source in ('admin', 'cleo')),
  created_by uuid references auth.users (id) on delete set null,
  cleo_action_id uuid references public.cleo_actions (id) on delete set null,
  archived_at timestamptz,
  archived_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'archived') = (archived_at is not null))
);
create index if not exists cleo_memories_active_idx on public.cleo_memories (created_at desc) where status = 'active';

-- Execution, verification and undo on the existing cards.
alter table public.cleo_actions
  add column if not exists started_at timestamptz,
  add column if not exists verified boolean,
  add column if not exists verification text,
  add column if not exists changes jsonb,
  add column if not exists ref jsonb,
  add column if not exists undone_at timestamptz,
  add column if not exists undone_by uuid references auth.users (id) on delete set null,
  add column if not exists undo_result text,
  add column if not exists auto_run boolean not null default false,
  add column if not exists workflow_id uuid;

create index if not exists cleo_actions_activity_idx on public.cleo_actions (updated_at desc);
create index if not exists cleo_actions_kind_done_idx on public.cleo_actions (kind, done_at desc) where status = 'done';

-- One save: the version bumps, the version row and the current row change together.
-- `_expected` is the version the admin's screen read: another save in between refuses
-- this one instead of silently overwriting it (null: Cleo's card, which re-reads first).
create or replace function public.cleo_config_save(
  _config jsonb,
  _changes text[],
  _note text,
  _source text,
  _by uuid,
  _action uuid default null,
  _restored_from integer default null,
  _expected integer default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  cur integer;
  next_version integer;
begin
  insert into public.cleo_config (id, config, version) values ('main', '{}'::jsonb, 0) on conflict (id) do nothing;
  select version into cur from public.cleo_config where id = 'main' for update;
  if _expected is not null and _expected <> cur then
    raise exception 'stale: these settings changed since you opened them (now version %).', cur using errcode = 'serialization_failure';
  end if;
  next_version := cur + 1;
  insert into public.cleo_config_versions (version, config, changes, note, source, changed_by, cleo_action_id, restored_from)
  values (next_version, _config, coalesce(_changes, '{}'), nullif(btrim(coalesce(_note, '')), ''), _source, _by, _action, _restored_from);
  update public.cleo_config set config = _config, version = next_version, updated_by = _by, updated_at = now() where id = 'main';
  return next_version;
end;
$$;

revoke all on function public.cleo_config_save(jsonb, text[], text, text, uuid, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.cleo_config_save(jsonb, text[], text, text, uuid, uuid, integer, integer) to service_role;

alter table public.cleo_config enable row level security;
alter table public.cleo_config_versions enable row level security;
alter table public.cleo_memories enable row level security;

grant select on public.cleo_config, public.cleo_config_versions, public.cleo_memories to authenticated;
grant all on public.cleo_config, public.cleo_config_versions, public.cleo_memories to service_role;

drop policy if exists "Admins read Cleo config" on public.cleo_config;
create policy "Admins read Cleo config" on public.cleo_config
  for select to authenticated
  using ((select public.has_role((select auth.uid()), 'admin')));

drop policy if exists "Admins read Cleo config versions" on public.cleo_config_versions;
create policy "Admins read Cleo config versions" on public.cleo_config_versions
  for select to authenticated
  using ((select public.has_role((select auth.uid()), 'admin')));

drop policy if exists "Admins read Cleo memories" on public.cleo_memories;
create policy "Admins read Cleo memories" on public.cleo_memories
  for select to authenticated
  using ((select public.has_role((select auth.uid()), 'admin')));

-- An account's final purge: the person's own rows go, the business's settings stay.
-- (account_deletions' purge lists tables by name; cleo_memories / versions keep the
-- business's records with the person cleared, by the foreign keys above.)
