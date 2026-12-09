-- Program library: who made each program, who may edit it, and edit requests.
--
-- A program is edited by its creator and the admin. Any other coach can open
-- and use it, and asks the admin for edit access (pl_template_edit_requests);
-- an approval is a grant (pl_template_editors), never a copy or a transfer.
-- Also lets 'community' be a stored visibility: the library's Share with
-- community only ever existed in the app, the check below refused it.

-- 1. community is a real visibility --------------------------------------
ALTER TABLE public.pl_templates DROP CONSTRAINT IF EXISTS pl_templates_visibility_check;
ALTER TABLE public.pl_templates
  ADD CONSTRAINT pl_templates_visibility_check CHECK (visibility IN ('private', 'team', 'community'));

DROP POLICY IF EXISTS "Coach read team or shared pl_templates" ON public.pl_templates;
CREATE POLICY "Coach read team or shared pl_templates" ON public.pl_templates
  FOR SELECT TO authenticated
  USING (
    archived = false
    AND public.is_active_coach((SELECT auth.uid()))
    AND (
      visibility IN ('team', 'community')
      OR public.coach_has_template_share(id, (SELECT auth.uid()))
    )
  );

-- 2. grants and requests --------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pl_template_editors (
  template_id uuid NOT NULL REFERENCES public.pl_templates(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  granted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (template_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.pl_template_edit_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES public.pl_templates(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  message text CHECK (message IS NULL OR char_length(message) <= 1000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'cancelled')),
  decided_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR char_length(decision_note) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS pl_template_edit_requests_one_pending
  ON public.pl_template_edit_requests (template_id, requested_by) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS pl_template_edit_requests_pending_idx
  ON public.pl_template_edit_requests (created_at DESC) WHERE status = 'pending';

GRANT SELECT ON public.pl_template_editors TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.pl_template_edit_requests TO authenticated;
GRANT ALL ON public.pl_template_editors, public.pl_template_edit_requests TO service_role;
ALTER TABLE public.pl_template_editors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pl_template_edit_requests ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admin all on pl_template_editors" ON public.pl_template_editors
  FOR ALL TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::app_role)))
  WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin'::app_role)));
CREATE POLICY "Read own or own-template editors" ON public.pl_template_editors
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR public.is_pl_template_owner(template_id, (SELECT auth.uid())));

CREATE POLICY "Admin all on pl_template_edit_requests" ON public.pl_template_edit_requests
  FOR ALL TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::app_role)))
  WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin'::app_role)));
CREATE POLICY "Read own or own-template requests" ON public.pl_template_edit_requests
  FOR SELECT TO authenticated
  USING (requested_by = (SELECT auth.uid()) OR public.is_pl_template_owner(template_id, (SELECT auth.uid())));
-- ask for a program you can see (the subquery runs under pl_templates' own RLS)
CREATE POLICY "Coach asks to edit a visible program" ON public.pl_template_edit_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    requested_by = (SELECT auth.uid())
    AND status = 'pending'
    AND decided_by IS NULL
    AND public.is_active_coach((SELECT auth.uid()))
    AND EXISTS (SELECT 1 FROM public.pl_templates t WHERE t.id = template_id)
    AND NOT public.is_pl_template_owner(template_id, (SELECT auth.uid()))
  );
CREATE POLICY "Requester withdraws own pending request" ON public.pl_template_edit_requests
  FOR UPDATE TO authenticated
  USING (requested_by = (SELECT auth.uid()) AND status = 'pending')
  WITH CHECK (requested_by = (SELECT auth.uid()) AND status = 'cancelled' AND decided_by IS NULL);

-- 3. a granted editor may change the program's content, never who owns it ----
CREATE POLICY "Granted editor update pl_templates" ON public.pl_templates
  FOR UPDATE TO authenticated
  USING (
    archived = false
    AND EXISTS (SELECT 1 FROM public.pl_template_editors e
                 WHERE e.template_id = pl_templates.id AND e.user_id = (SELECT auth.uid()))
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.pl_template_editors e
             WHERE e.template_id = pl_templates.id AND e.user_id = (SELECT auth.uid()))
  );
CREATE POLICY "Granted editor read pl_templates" ON public.pl_templates
  FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.pl_template_editors e
             WHERE e.template_id = pl_templates.id AND e.user_id = (SELECT auth.uid()))
  );

CREATE OR REPLACE FUNCTION public.pl_templates_guard_granted_editor()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
BEGIN
  -- the server, the admin and the creator change anything; a granted editor only the content
  IF uid IS NULL OR OLD.owner_user_id = uid OR public.has_role(uid, 'admin'::app_role) THEN
    RETURN NEW;
  END IF;
  IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
     OR NEW.owner_role IS DISTINCT FROM OLD.owner_role
     OR NEW.visibility IS DISTINCT FROM OLD.visibility
     OR NEW.archived IS DISTINCT FROM OLD.archived THEN
    RAISE EXCEPTION 'Only the creator or an admin can change who owns, shares or archives a program';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS pl_templates_guard_granted_editor ON public.pl_templates;
CREATE TRIGGER pl_templates_guard_granted_editor
  BEFORE UPDATE ON public.pl_templates
  FOR EACH ROW EXECUTE FUNCTION public.pl_templates_guard_granted_editor();

-- 4. the admin's answer ----------------------------------------------------
CREATE OR REPLACE FUNCTION public.pl_template_edit_request_decide(_request_id uuid, _approve boolean, _note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  r public.pl_template_edit_requests%ROWTYPE;
BEGIN
  IF uid IS NULL OR NOT public.has_role(uid, 'admin'::app_role) THEN
    RAISE EXCEPTION 'Only an admin can answer an edit request';
  END IF;
  SELECT * INTO r FROM public.pl_template_edit_requests WHERE id = _request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That request is gone'; END IF;
  IF r.status <> 'pending' THEN RETURN jsonb_build_object('status', r.status, 'already', true); END IF;
  UPDATE public.pl_template_edit_requests
     SET status = CASE WHEN _approve THEN 'approved' ELSE 'declined' END,
         decided_by = uid, decided_at = now(), decision_note = nullif(btrim(coalesce(_note, '')), '')
   WHERE id = r.id;
  IF _approve THEN
    INSERT INTO public.pl_template_editors (template_id, user_id, granted_by)
    VALUES (r.template_id, r.requested_by, uid)
    ON CONFLICT (template_id, user_id) DO NOTHING;
  END IF;
  RETURN jsonb_build_object('status', CASE WHEN _approve THEN 'approved' ELSE 'declined' END, 'already', false);
END;
$$;
REVOKE ALL ON FUNCTION public.pl_template_edit_request_decide(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pl_template_edit_request_decide(uuid, boolean, text) TO authenticated;

-- 5. who made a program -----------------------------------------------------
-- Names for the library's cards: staff only, one row per creator asked about.
CREATE OR REPLACE FUNCTION public.program_creator_names(_user_ids uuid[])
RETURNS TABLE (user_id uuid, name text, is_admin boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id,
         coalesce(nullif(btrim(c.full_name), ''), nullif(btrim(p.full_name), ''), 'JF Effect coach'),
         public.has_role(u.id, 'admin'::app_role)
    FROM unnest(_user_ids) AS u(id)
    LEFT JOIN public.coaches c ON c.user_id = u.id
    LEFT JOIN public.profiles p ON p.id = u.id
   WHERE public.is_active_coach((SELECT auth.uid()))
      OR public.has_role((SELECT auth.uid()), 'admin'::app_role)
$$;
REVOKE ALL ON FUNCTION public.program_creator_names(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.program_creator_names(uuid[]) TO authenticated;
