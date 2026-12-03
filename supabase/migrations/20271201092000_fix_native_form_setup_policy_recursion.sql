-- Break the RLS cycle introduced by the setup response mirror:
-- nf_submissions INSERT -> nf_forms SELECT -> nf_submissions SELECT.
-- The helper exposes only a boolean for the caller's own two system forms.
create or replace function public.nf_can_read_own_setup_form(p_form_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_form_id in (
    'a1e9fca0-6c31-4a00-9f00-000000000001'::uuid,
    'a1e9fca0-6c31-4a00-9f00-000000000002'::uuid
  ) and exists (
    select 1 from public.nf_submissions s
    join public.clients c on c.id = s.client_id
    where s.form_id = p_form_id and c.user_id = auth.uid()
  );
$$;
revoke all on function public.nf_can_read_own_setup_form(uuid) from public;
revoke all on function public.nf_can_read_own_setup_form(uuid) from anon;
grant execute on function public.nf_can_read_own_setup_form(uuid) to authenticated;

drop policy if exists "Client read own setup form" on public.nf_forms;
create policy "Client read own setup form" on public.nf_forms
for select to authenticated using (public.nf_can_read_own_setup_form(id));

drop policy if exists "Client read own setup questions" on public.nf_questions;
create policy "Client read own setup questions" on public.nf_questions
for select to authenticated using (public.nf_can_read_own_setup_form(form_id));

notify pgrst, 'reload schema';
