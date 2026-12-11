-- Explicit, audited client creation for the selected coach's edit grant.
-- Keep the general read proxy read-only and never accept a caller-supplied roster.
ALTER TABLE public.coach_pov_events DROP CONSTRAINT IF EXISTS coach_pov_events_kind_check;
--> statement-breakpoint
ALTER TABLE public.coach_pov_events ADD CONSTRAINT coach_pov_events_kind_check
  CHECK (kind IN ('mode','profile','task_status','client_create'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.coach_pov_prepare_client(_session uuid, _fields jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
DECLARE
  s public.coach_pov_sessions := public._coach_pov_require_edit(_session);
  v_id uuid;
  v_name text := btrim(_fields->>'name');
  v_type text := btrim(_fields->>'coachingType');
  v_email text := nullif(btrim(_fields->>'email'),'');
  v_phone text := nullif(btrim(_fields->>'phone'),'');
  r jsonb;
  c public.clients;
BEGIN
  IF s.target_role IS DISTINCT FROM 'coach' THEN
    RAISE EXCEPTION 'Coach edit grant required' USING ERRCODE='42501';
  END IF;
  IF jsonb_typeof(_fields) IS DISTINCT FROM 'object' OR
     v_name IS NULL OR char_length(v_name) NOT BETWEEN 1 AND 200 OR
     v_type IS NULL OR char_length(v_type) NOT BETWEEN 1 AND 80 OR
     char_length(v_email)>254 OR char_length(v_phone)>50 OR
     _fields->>'id' IS NULL THEN
    RAISE EXCEPTION 'Invalid client details' USING ERRCODE='22023';
  END IF;
  v_id := (_fields->>'id')::uuid;

  -- Reuse the canonical idempotent, contact-deduplicating preparation flow.
  -- Any extra input fields (including coachId, handling, role or callAccess)
  -- are ignored. The real administrator is the recorded creator.
  r := public.prepare_account('client',jsonb_build_object(
    'id',v_id,'name',v_name,'email',v_email,'phone',v_phone,
    'coachingType',v_type,'coachId',s.coach_id,'callAccess',false
  ),s.actor_user_id);
  IF r->>'kind' IS DISTINCT FROM 'client' OR r->>'id' IS NULL
    OR jsonb_typeof(r->'existing') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION 'Client unavailable in this roster' USING ERRCODE='42501';
  END IF;
  SELECT * INTO c FROM public.clients WHERE id=(r->>'id')::uuid
    AND assigned_coach_id=s.coach_id AND NOT archived
    AND status='Active' AND service_tier='coaching' AND prepared_member_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Client unavailable in this roster' USING ERRCODE='42501';
  END IF;
  IF NOT (r->>'existing')::boolean THEN
    INSERT INTO public.coach_pov_events(session_id,actor_user_id,coach_user_id,kind,target_id,detail)
    VALUES(s.id,s.actor_user_id,s.coach_user_id,'client_create',c.id,
      jsonb_build_object('before',NULL,'after',jsonb_build_object('assignedCoachId',s.coach_id,'status',c.status)));
  END IF;
  RETURN jsonb_build_object('kind','client','id',c.id,'existing',(r->>'existing')::boolean);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.coach_pov_prepare_client(uuid,jsonb) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.coach_pov_prepare_client(uuid,jsonb) TO authenticated;
