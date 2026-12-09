-- Every coaching client belongs to a coach. The business owner's coach record
-- (Jared McIntyre) is the default; a coach who onboards a client keeps that
-- client unless they hand it to another coach. Members (self_serve) have no coach.
CREATE OR REPLACE FUNCTION public.default_coach_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id FROM public.coaches c
  WHERE c.archived = false AND c.status = 'Active'
    AND c.user_id = (SELECT user_id FROM public.business_owners ORDER BY created_at NULLS LAST LIMIT 1)
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.default_coach_id() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.default_coach_id() TO service_role;

DO $$
DECLARE jared uuid := public.default_coach_id(); jarrett uuid;
BEGIN
  IF jared IS NULL THEN RAISE EXCEPTION 'Default coach (business owner) not found'; END IF;
  SELECT id INTO jarrett FROM public.coaches
   WHERE lower(full_name) = 'jarrett simard' AND archived = false AND status = 'Active' LIMIT 1;
  -- Jarrett's one client, added by him.
  IF jarrett IS NOT NULL THEN
    UPDATE public.clients SET assigned_coach_id = jarrett
     WHERE id = '7a78228b-e186-498d-8544-7e516db529c7' AND assigned_coach_id IS DISTINCT FROM jarrett;
  END IF;
  UPDATE public.clients SET assigned_coach_id = jared
   WHERE service_tier = 'coaching'
     AND id <> '7a78228b-e186-498d-8544-7e516db529c7'
     AND assigned_coach_id IS DISTINCT FROM jared;
END $$;
