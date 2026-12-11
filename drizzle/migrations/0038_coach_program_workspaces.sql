-- Coach program audiences: private masters, intentionally shared team editing,
-- and reusable read-only community templates. Published membership listings stay untouched.
ALTER TABLE public.pl_templates ALTER COLUMN visibility SET DEFAULT 'private';
--> statement-breakpoint
ALTER TABLE public.pl_templates DROP CONSTRAINT IF EXISTS pl_templates_visibility_check;
--> statement-breakpoint
ALTER TABLE public.pl_templates ADD CONSTRAINT pl_templates_visibility_check CHECK (visibility IN ('private','team','community'));
--> statement-breakpoint
-- Preserve intentional team sharing. Earlier versions silently used team for all new rows.
UPDATE public.pl_templates t SET visibility='private'
WHERE t.visibility='team' AND NOT EXISTS (
  SELECT 1 FROM public.pl_template_shares s WHERE s.template_id=t.id
  AND s.destination IN ('team','team_submission') AND s.status IN ('shared','approved')
);
--> statement-breakpoint
WITH sole_admin AS (SELECT user_id FROM public.user_roles WHERE role='admin' AND (SELECT count(*) FROM public.user_roles WHERE role='admin')=1)
UPDATE public.pl_templates t SET owner_user_id=COALESCE(t.created_by,a.user_id)
FROM sole_admin a WHERE t.owner_user_id IS NULL AND t.owner_role='admin';
--> statement-breakpoint
DROP POLICY IF EXISTS "Coach read team or shared pl_templates" ON public.pl_templates;
--> statement-breakpoint
CREATE POLICY "Coach read team or shared pl_templates" ON public.pl_templates
FOR SELECT TO authenticated USING (
  NOT archived AND public.is_active_coach((SELECT auth.uid()))
  AND (visibility IN ('team','community') OR public.coach_has_template_share(id,(SELECT auth.uid())))
);
--> statement-breakpoint
DROP POLICY IF EXISTS "Owner manage own pl_templates" ON public.pl_templates;
--> statement-breakpoint
CREATE POLICY "Owner manage own pl_templates" ON public.pl_templates
FOR ALL TO authenticated
USING (owner_user_id=(SELECT auth.uid()) AND public.is_active_coach((SELECT auth.uid())))
WITH CHECK (owner_user_id=(SELECT auth.uid()) AND public.is_active_coach((SELECT auth.uid())) AND visibility <> 'community');
--> statement-breakpoint
DROP POLICY IF EXISTS "Active coaches edit team templates" ON public.pl_templates;
--> statement-breakpoint
CREATE POLICY "Active coaches edit team templates" ON public.pl_templates
FOR UPDATE TO authenticated
USING (visibility='team' AND NOT archived AND public.is_active_coach((SELECT auth.uid())))
WITH CHECK (visibility='team' AND NOT archived AND public.is_active_coach((SELECT auth.uid())));
--> statement-breakpoint
-- Team collaborators may edit content, not change owners, audience or archive state.
-- Only the administrator can publish community masters. A client copy is independent.
CREATE OR REPLACE FUNCTION public.guard_program_workspace_access()
RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_catalog AS $$
BEGIN
  IF auth.uid() IS NULL OR public.has_role(auth.uid(),'admin'::public.app_role) THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.owner_user_id IS DISTINCT FROM auth.uid() OR NEW.visibility='community' THEN
      RAISE EXCEPTION 'Program ownership or audience not allowed' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id OR NEW.owner_role IS DISTINCT FROM OLD.owner_role OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Only an administrator may change program ownership' USING ERRCODE='42501';
  END IF;
  IF OLD.owner_user_id IS DISTINCT FROM auth.uid() AND
    (NEW.visibility IS DISTINCT FROM OLD.visibility OR NEW.archived IS DISTINCT FROM OLD.archived) THEN
    RAISE EXCEPTION 'Only the owner may change program access' USING ERRCODE='42501';
  END IF;
  IF NEW.visibility='community' THEN
    RAISE EXCEPTION 'Community publication is managed by the administrator' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS guard_program_workspace_access ON public.pl_templates;
--> statement-breakpoint
CREATE TRIGGER guard_program_workspace_access BEFORE INSERT OR UPDATE ON public.pl_templates
FOR EACH ROW EXECUTE FUNCTION public.guard_program_workspace_access();
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
