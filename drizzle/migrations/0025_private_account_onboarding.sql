-- Private account lifecycle: the app writes the JSON progress only through the server.
alter table public.clients add column if not exists onboarding jsonb;
alter table public.coaches add column if not exists onboarding jsonb;
alter table public.app_members add column if not exists onboarding jsonb;
alter table public.staff_invites add column if not exists expires_at timestamptz;

create or replace function public.invite_is_live(_expires timestamptz, _accepted timestamptz)
returns boolean language sql stable as $$ select _accepted is null and (_expires is null or _expires > now()) $$;
revoke all on function public.invite_is_live(timestamptz,timestamptz) from public, anon, authenticated;

-- Find the athlete account an email belongs to without changing it. Staff use
-- their own session; the setup link passes its token as proof instead.
create or replace function public.prepare_account(_email text, _invitation jsonb default null, _expected_user uuid default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  normalized text := lower(trim(_email));
  account public.clients;
  member record;
  coach record;
  uid uuid;
  invitation_ok boolean := _invitation ? 'token' and _invitation ? 'account_id';
begin
  if normalized !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Enter a valid email address';
  end if;
  select c.* into account from public.clients c where c.normalized_email = normalized limit 1;
  uid := account.user_id;
  if uid is null then
    select u.id into uid from auth.users u where lower(u.email) = normalized limit 1;
  end if;
  if _expected_user is not null and uid is distinct from _expected_user then
    raise exception 'This invitation is for a different account';
  end if;
  if auth.uid() is not null then
    if uid is null then
      select m.* into member from public.app_members m
        join auth.users u on u.id = m.user_id and lower(u.email) = normalized
      where coalesce(m.account_type,'') = 'jf_member' limit 1;
      if member.user_id is not null then uid := member.user_id; end if;
    end if;
    if auth.uid() <> uid and not public.has_role(auth.uid(),'admin') then
      select c.* into coach from public.coaches c
        join auth.users u on u.id = c.user_id and lower(u.email) = normalized
      where coalesce(c.status,'Active') = 'Active' limit 1;
      if coach.user_id is not null then uid := coach.user_id; end if;
    end if;
    if auth.uid() <> uid and not public.has_role(auth.uid(),'admin') then
      raise exception 'Not allowed';
    end if;
  elsif not invitation_ok then
    raise exception 'A valid invitation is required';
  end if;
  return jsonb_build_object(
    'email', normalized,
    'user_id', uid,
    'client_id', account.id,
    'has_login', uid is not null,
    'needs_password', uid is not null,
    'invitation_ok', invitation_ok
  );
end
$$;
revoke all on function public.prepare_account(text,jsonb,uuid) from public, anon;
grant execute on function public.prepare_account(text,jsonb,uuid) to authenticated, service_role;

-- A fresh password is set through Supabase's authenticated updateUser, never
-- through this function. These functions only mark and read the progress.
create or replace function public.account_onboarding(_user uuid default auth.uid())
returns jsonb language sql stable security definer set search_path = public as $$
  with me as (select _user uid)
  select jsonb_build_object(
    'client', (select c.onboarding from public.clients c join me on c.user_id = me.uid order by c.id limit 1),
    'member', (select m.onboarding from public.app_members m join me on m.user_id = me.uid order by m.id limit 1),
    'coach', (select c.onboarding from public.coaches c join me on c.user_id = me.uid order by c.id limit 1)
  )
$$;
revoke all on function public.account_onboarding(uuid) from public, anon;
grant execute on function public.account_onboarding(uuid) to authenticated;

create or replace function public.complete_account_onboarding(_step text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  step text := lower(trim(_step));
begin
  if uid is null then raise exception 'Not signed in'; end if;
  if step not in ('account_created','password_set','profile_started','agreement_accepted','first_workout') then
    raise exception 'Unknown onboarding step';
  end if;
  update public.clients set onboarding = jsonb_set(coalesce(onboarding,'{}'::jsonb), array[step], to_jsonb(now()), true)
    where user_id = uid;
  update public.app_members set onboarding = jsonb_set(coalesce(onboarding,'{}'::jsonb), array[step], to_jsonb(now()), true)
    where user_id = uid;
  update public.coaches set onboarding = jsonb_set(coalesce(onboarding,'{}'::jsonb), array[step], to_jsonb(now()), true)
    where user_id = uid;
  return true;
end
$$;
revoke all on function public.complete_account_onboarding(text) from public, anon;
grant execute on function public.complete_account_onboarding(text) to authenticated;

-- Keep the columns private to the account and staff. No public exposure.
revoke select (onboarding) on public.clients from anon;
revoke select (onboarding) on public.app_members from anon;
revoke select (onboarding) on public.coaches from anon;
