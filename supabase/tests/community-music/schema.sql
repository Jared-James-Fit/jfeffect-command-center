-- Focused contract harness. Platform roles/storage/auth come from the existing Crew stand-ins.
CREATE TABLE public.music_test_accounts (
  id uuid PRIMARY KEY REFERENCES auth.users(id),
  is_admin boolean NOT NULL DEFAULT false,
  crew boolean NOT NULL DEFAULT true
);
CREATE FUNCTION public.has_role(_user uuid, _role text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
  SELECT _role = 'admin' AND EXISTS (SELECT 1 FROM public.music_test_accounts WHERE id=_user AND is_admin)
$$;
CREATE FUNCTION public.can_view_community()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.music_test_accounts WHERE id=auth.uid() AND crew)
$$;
CREATE FUNCTION public.community_main_account(_user uuid)
RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT _user $$;
CREATE TABLE public.community_posts (
  id uuid PRIMARY KEY,
  author_user_id uuid NOT NULL REFERENCES auth.users(id),
  visibility text NOT NULL DEFAULT 'community'
);
CREATE FUNCTION public.community_saveable(_post_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.community_posts p WHERE p.id=_post_id
    AND (p.visibility='community' OR p.author_user_id=auth.uid()))
$$;
