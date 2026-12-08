-- Share a verified person's messaging identity, without sharing staff roles.
CREATE OR REPLACE FUNCTION public.linked_messaging_peer_for(_actor uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN _actor=p.user_id THEN p.same_person_as ELSE p.user_id END
  FROM public.community_profiles p
  JOIN auth.users staff ON staff.id=p.user_id
  JOIN auth.users personal ON personal.id=p.same_person_as
  WHERE _actor IN (p.user_id,p.same_person_as)
    AND p.user_id <> p.same_person_as
    AND ((
      p.user_id='0076110b-cd9c-4459-9ac4-42df8bee5ca5'::uuid
      AND p.same_person_as='3d502a48-303a-48cd-97d6-fad7ca5cc7e3'::uuid
      AND public.has_role(p.user_id,'admin'::public.app_role)
    ) OR (
      public.has_role(p.user_id,'coach'::public.app_role)
      AND NOT public.has_role(p.user_id,'admin'::public.app_role)
      AND EXISTS(SELECT 1 FROM public.coaches co WHERE co.user_id=p.user_id AND co.status='Active' AND co.archived=false)
      AND NOT public.community_is_staff(p.same_person_as)
      AND NOT public.is_coach_or_admin(p.same_person_as)
      AND EXISTS(SELECT 1 FROM public.clients c WHERE c.user_id=p.same_person_as AND coalesce(c.archived,false)=false AND coalesce(c.portal_access_disabled,false)=false AND coalesce(c.status,'') NOT IN ('Archived','Inactive','Deactivated'))
    ))
    AND public.user_is_active(p.same_person_as)
    AND NOT EXISTS(SELECT 1 FROM public.community_profiles q WHERE (q.user_id=p.same_person_as AND q.same_person_as IS NOT NULL) OR (q.same_person_as IN (p.user_id,p.same_person_as) AND q.user_id<>p.user_id))
    AND NOT EXISTS(SELECT 1 FROM public.account_deletions d WHERE d.status='pending' AND (d.user_id IN (p.user_id,p.same_person_as) OR EXISTS(SELECT 1 FROM public.clients c WHERE c.id=d.client_id AND c.user_id IN (p.user_id,p.same_person_as))))
    AND staff.confirmed_at IS NOT NULL AND personal.confirmed_at IS NOT NULL
    AND staff.deleted_at IS NULL AND personal.deleted_at IS NULL
    AND NOT coalesce(staff.is_anonymous,false) AND NOT coalesce(personal.is_anonymous,false)
    AND coalesce(staff.banned_until,'-infinity'::timestamptz)<=now()
    AND coalesce(personal.banned_until,'-infinity'::timestamptz)<=now()
$$;
REVOKE ALL ON FUNCTION public.linked_messaging_peer_for(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.linked_messaging_peer_for(uuid) TO service_role;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.linked_messaging_preference_peer()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.linked_messaging_peer_for(auth.uid())
  WHERE auth.uid() IS NOT NULL AND public.caller_mfa_ok(auth.uid())
$$;
REVOKE ALL ON FUNCTION public.linked_messaging_preference_peer() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.linked_messaging_preference_peer() TO authenticated;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.linked_coaching_work_staff(_personal uuid,_staff uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(public.linked_messaging_peer_for(_personal)=_staff,false)
    AND EXISTS (SELECT 1 FROM public.community_profiles p WHERE p.user_id=_staff AND p.same_person_as=_personal)
    AND public.has_role(_staff,'coach'::public.app_role)
    AND NOT public.has_role(_staff,'admin'::public.app_role)
    AND EXISTS (SELECT 1 FROM public.coaches co WHERE co.user_id=_staff AND co.archived=false AND co.status='Active')
$$;
REVOKE ALL ON FUNCTION public.linked_coaching_work_staff(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.linked_coaching_work_staff(uuid,uuid) TO service_role;
--> statement-breakpoint
-- Match the coach's current coached_client_ids RLS (assignment or time-limited handling),
-- but never include the coach's own linked personal conversation.
CREATE OR REPLACE FUNCTION public.linked_coaching_work_clients(_personal uuid,_staff uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id FROM public.clients c
  WHERE public.linked_coaching_work_staff(_personal,_staff)
    AND coalesce(c.archived,false)=false
    AND c.user_id IS DISTINCT FROM _personal AND c.user_id IS DISTINCT FROM _staff
    AND (
      EXISTS (SELECT 1 FROM public.coaches co WHERE co.id=c.assigned_coach_id AND co.user_id=_staff AND co.archived=false AND co.status='Active')
      OR EXISTS (SELECT 1 FROM public.competition_handling h JOIN public.coaches co ON co.user_id=h.handler_user_id WHERE h.client_id=c.id AND h.handler_user_id=_staff AND co.archived=false AND co.status='Active' AND h.status<>'cancelled' AND (h.access_starts_on IS NULL OR h.access_starts_on<=(now() AT TIME ZONE 'UTC')::date+1) AND (h.access_ends_on IS NULL OR h.access_ends_on>=(now() AT TIME ZONE 'UTC')::date-1))
    )
$$;
REVOKE ALL ON FUNCTION public.linked_coaching_work_clients(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.linked_coaching_work_clients(uuid,uuid) TO service_role;
--> statement-breakpoint
NOTIFY pgrst,'reload schema';
