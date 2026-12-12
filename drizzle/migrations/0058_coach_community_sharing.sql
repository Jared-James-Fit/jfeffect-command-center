-- One "Manage sharing" for programs: an owner (coach or admin) chooses who else
-- sees their library program: only them, every coach to preview and copy
-- (community), or every coach to edit too (team). Coaches may now share to
-- community themselves and keep editing their own community programs.
-- Unchanged: only the owner changes access or archives; team editors edit content only;
-- ownership is admin-only; client copies stay independent (unsharing touches none of them).
DROP POLICY IF EXISTS "Owner manage own pl_templates" ON public.pl_templates;
--> statement-breakpoint
CREATE POLICY "Owner manage own pl_templates" ON public.pl_templates
FOR ALL TO authenticated
USING (owner_user_id=(SELECT auth.uid()) AND public.is_active_coach((SELECT auth.uid())))
WITH CHECK (owner_user_id=(SELECT auth.uid()) AND public.is_active_coach((SELECT auth.uid())));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.guard_program_workspace_access()
RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_catalog AS $$
BEGIN
  IF auth.uid() IS NULL OR public.has_role(auth.uid(),'admin'::public.app_role) THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.owner_user_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Program ownership not allowed' USING ERRCODE='42501';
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
  RETURN NEW;
END;
$$;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
