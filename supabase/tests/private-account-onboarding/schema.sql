CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE TABLE auth.users (
  id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz,
  banned_until timestamptz, raw_app_meta_data jsonb
);
CREATE TABLE public.profiles (id uuid PRIMARY KEY, phone text);
CREATE TABLE public.user_roles (user_id uuid, role text, PRIMARY KEY (user_id, role));
CREATE TABLE public.account_deletions (user_id uuid, status text);
CREATE TABLE public.app_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), full_name text, email text NOT NULL, phone text,
  user_id uuid UNIQUE, status text, account_type text, subscription_status text,
  stripe_subscription_id text, setup_token text, setup_token_expires_at timestamptz,
  manual_access_disabled boolean
);
CREATE UNIQUE INDEX members_email ON public.app_members (lower(email));
CREATE TABLE public.clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), full_name text, first_name text, last_name text,
  email text, phone text, coaching_type text, assigned_coach_id uuid,
  call_access_enabled boolean, user_id uuid UNIQUE, status text, account_status text,
  account_created_at timestamptz, service_tier text, source text, preferred_weight_unit text,
  archived boolean DEFAULT false, portal_access_disabled boolean
);
CREATE TABLE public.coaches (
  id uuid PRIMARY KEY, full_name text, first_name text, last_name text, email text NOT NULL,
  phone text, user_id uuid UNIQUE, status text, archived boolean DEFAULT false
);
CREATE TABLE public.staff_invites (
  id uuid PRIMARY KEY, first_name text, last_name text, email text, phone text, role text, status text,
  created_by uuid, redeemed_user_id uuid, redeemed_at timestamptz, setup_token text,
  setup_token_expires_at timestamptz
);
CREATE TABLE public.member_access (
  member_id uuid, access_level_key text, source text, active boolean DEFAULT true,
  PRIMARY KEY (member_id, access_level_key)
);
CREATE TABLE public.training_assignments (client_id uuid REFERENCES public.clients(id), title text);
CREATE FUNCTION public.apply_default_member_access(member uuid) RETURNS void LANGUAGE sql
AS $$INSERT INTO public.member_access (member_id, access_level_key, source) VALUES (member, 'default', 'default')$$;
CREATE FUNCTION public.fixture_auth_create() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.email_confirmed_at IS NOT NULL THEN
    UPDATE public.clients SET user_id = NEW.id WHERE email = NEW.email AND user_id IS NULL;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER fixture_auth_create AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.fixture_auth_create();
