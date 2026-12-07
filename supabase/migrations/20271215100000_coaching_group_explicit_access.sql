-- Coaching groups are explicit memberships, not a side effect of becoming a coach.
-- Preserve the direct/crew branches from the current live functions.
-- Production: apply via the managed migration runner; publishing web code alone does not install this.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.can_manage_group(_group_id uuid, _user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT _user_id IS NOT NULL AND public.caller_mfa_ok(_user_id)
    AND EXISTS (
      SELECT 1 FROM public.chat_groups g WHERE g.id=_group_id AND g.kind='group'
        AND public.user_is_active(_user_id)
        AND (
          public.has_role(_user_id,'admin'::public.app_role)
          OR public.is_group_admin(g.id,_user_id)
          OR (g.created_by=_user_id AND public.has_role(_user_id,'coach'::public.app_role)
              AND EXISTS (SELECT 1 FROM public.coaches c WHERE c.user_id=_user_id AND NOT c.archived AND c.status='Active'))
        )
    )
$$;

CREATE OR REPLACE FUNCTION public.chat_can_see(_group_id uuid, _uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT _uid IS NOT NULL AND coalesce((
    SELECT CASE g.kind
      WHEN 'direct' THEN public.is_group_member(g.id,_uid)
        AND (public.chat_community_ok(_uid) OR public.is_coach_or_admin(_uid))
        AND NOT EXISTS (SELECT 1 FROM public.chat_direct_closed x WHERE x.group_id=g.id AND x.user_id=_uid)
      WHEN 'crew' THEN public.chat_community_ok(_uid) AND public.chat_crew_status(g.id,_uid) IS NOT NULL
      ELSE public.user_is_active(_uid) AND public.caller_mfa_ok(_uid)
        AND (public.is_group_member(g.id,_uid) OR public.can_manage_group(g.id,_uid))
      END FROM public.chat_groups g WHERE g.id=_group_id
  ),false)
$$;

CREATE OR REPLACE FUNCTION public.chat_can_post(_group_id uuid, _uid uuid, _attachments jsonb DEFAULT '[]'::jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE g public.chat_groups;
BEGIN
  IF _uid IS NULL THEN RETURN false; END IF;
  SELECT * INTO g FROM public.chat_groups WHERE id=_group_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF g.kind='group' THEN
    RETURN NOT g.archived AND public.chat_can_see(g.id,_uid)
      AND (g.permission_mode='everyone' OR (g.permission_mode='admins_only' AND public.can_manage_group(g.id,_uid)));
  END IF;
  IF g.kind='crew' THEN
    RETURN public.chat_community_ok(_uid) AND public.chat_crew_status(g.id,_uid)='joined';
  END IF;
  IF NOT public.chat_can_see(g.id,_uid) THEN RETURN false; END IF;
  IF g.direct_status='active' OR _uid IS DISTINCT FROM g.requested_by THEN RETURN true; END IF;
  RETURN (jsonb_typeof(_attachments)='array' AND jsonb_array_length(_attachments)=0)
    AND (SELECT count(*) FROM public.group_messages m WHERE m.group_id=g.id AND m.sender_id=_uid)<public.chat_request_cap();
END
$$;

-- A coach may invite themselves and their own active coaching clients, not arbitrary
-- business members. The owner/admin can explicitly share an existing group with staff.
-- The direct and Crew RPCs keep their existing private invitation paths.
CREATE OR REPLACE FUNCTION public.coach_group_invitee_allowed(_actor uuid,_target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT public.has_role(_actor,'admin'::public.app_role) OR (
    public.has_role(_actor,'coach'::public.app_role)
    AND EXISTS (SELECT 1 FROM public.coaches co WHERE co.user_id=_actor AND co.status='Active' AND NOT co.archived
      AND (_target=_actor OR EXISTS (
        SELECT 1 FROM public.clients c WHERE c.assigned_coach_id=co.id AND c.user_id=_target
          AND NOT c.archived AND c.service_tier='coaching'
          AND c.status NOT IN ('Archived','Deleted','Deactivated','Inactive','Suspended','Cancelled','Lead','Member','Paused')
      )))
  )
$$;
REVOKE ALL ON FUNCTION public.coach_group_invitee_allowed(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.coach_group_invitee_allowed(uuid,uuid) TO authenticated,service_role;

DROP POLICY IF EXISTS chat_group_members_insert ON public.chat_group_members;
CREATE POLICY chat_group_members_insert ON public.chat_group_members FOR INSERT TO authenticated
  WITH CHECK (public.can_manage_group(group_id,(SELECT auth.uid()))
    AND public.coach_group_invitee_allowed((SELECT auth.uid()),user_id));

-- The sender's ability to edit an old message must not confer ongoing access
-- after membership was removed. Direct and crew policies are unchanged.
DROP POLICY IF EXISTS coaching_group_visible_update ON public.group_messages;
CREATE POLICY coaching_group_visible_update ON public.group_messages AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.chat_kind(group_id) IS DISTINCT FROM 'group' OR public.chat_can_see(group_id,(SELECT auth.uid())))
  WITH CHECK (public.chat_kind(group_id) IS DISTINCT FROM 'group' OR public.chat_can_see(group_id,(SELECT auth.uid())));
DROP POLICY IF EXISTS coaching_group_visible_delete ON public.group_messages;
CREATE POLICY coaching_group_visible_delete ON public.group_messages AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.chat_kind(group_id) IS DISTINCT FROM 'group' OR public.chat_can_see(group_id,(SELECT auth.uid())));

-- A manager may edit name, description, permission mode and archive status.
-- Never turn a managed group into another kind or silently transfer its ownership.
CREATE OR REPLACE FUNCTION public.guard_coaching_group_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF coalesce(auth.role(),'')='authenticated' AND OLD.kind='group'
    AND (NEW.kind IS DISTINCT FROM OLD.kind OR NEW.created_by IS DISTINCT FROM OLD.created_by) THEN
    RAISE EXCEPTION 'Group identity cannot be changed' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS guard_coaching_group_identity ON public.chat_groups;
CREATE TRIGGER guard_coaching_group_identity BEFORE UPDATE ON public.chat_groups FOR EACH ROW EXECUTE FUNCTION public.guard_coaching_group_identity();

COMMIT;
