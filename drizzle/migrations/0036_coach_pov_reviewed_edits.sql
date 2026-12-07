-- Explicit edit grants for reviewed coach operations. The generic REST
-- transport remains read-only even during edit mode. No write can be sent
-- to an ordinary administrator-authenticated endpoint and checked afterward.

ALTER TABLE public.coach_pov_sessions ADD COLUMN IF NOT EXISTS edit_until timestamptz;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.coach_pov_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 session_id uuid NOT NULL REFERENCES public.coach_pov_sessions(id),
 actor_user_id uuid NOT NULL,
 coach_user_id uuid NOT NULL,
 at timestamptz NOT NULL DEFAULT now(),
 kind text NOT NULL CHECK (kind IN ('mode','profile','task_status')),
 target_id uuid,
 detail jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE public.coach_pov_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.coach_pov_events FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.coach_pov_events TO service_role;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS coach_pov_events_session_at ON public.coach_pov_events(session_id, at);
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public._coach_pov_state(_row public.coach_pov_sessions)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT jsonb_build_object('id', _row.id, 'coachId', _row.coach_id,
   'coachUserId', _row.coach_user_id,
   'name', coalesce((SELECT full_name FROM public.coaches WHERE id=_row.coach_id), _row.coach_name),
   'email', (SELECT email FROM auth.users WHERE id=_row.coach_user_id),
   'expiresAt', _row.expires_at,
   'mode', CASE WHEN _row.edit_until > now() THEN 'edit' ELSE 'view' END,
   'editUntil', CASE WHEN _row.edit_until > now() THEN _row.edit_until ELSE NULL END);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public._coach_pov_state(public.coach_pov_sessions) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint

-- Serialize mode changes, exits and all supported edits on the same grant.
-- Revalidate after locking; the target must still be active and linked.
CREATE OR REPLACE FUNCTION public._coach_pov_lock(_session uuid)
RETURNS public.coach_pov_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
DECLARE s public.coach_pov_sessions;
BEGIN
 s := public._coach_pov_require(_session);
 PERFORM 1 FROM public.coach_pov_sessions WHERE id=s.id FOR UPDATE;
 PERFORM 1 FROM public.coaches WHERE id=s.coach_id AND user_id=s.coach_user_id FOR UPDATE;
 s := public._coach_pov_require(_session);
 RETURN s;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public._coach_pov_lock(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.coach_pov_set_mode(_session uuid, _mode text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE s public.coach_pov_sessions;
BEGIN
 IF _mode IS NULL OR _mode NOT IN ('view','edit') THEN RAISE EXCEPTION 'Invalid coach POV mode' USING ERRCODE='22023'; END IF;
 s := public._coach_pov_lock(_session);
 UPDATE public.coach_pov_sessions
   SET edit_until=CASE WHEN _mode='edit' THEN least(expires_at, now()+interval '5 minutes') ELSE NULL END
   WHERE id=s.id RETURNING * INTO s;
 INSERT INTO public.coach_pov_events(session_id,actor_user_id,coach_user_id,kind,detail)
   VALUES(s.id,s.actor_user_id,s.coach_user_id,'mode',jsonb_build_object('mode',_mode,'editUntil',s.edit_until));
 RETURN public._coach_pov_state(s);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.coach_pov_set_mode(uuid,text) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.coach_pov_set_mode(uuid,text) TO authenticated;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION public._coach_pov_require_edit(_session uuid)
RETURNS public.coach_pov_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
DECLARE s public.coach_pov_sessions;
BEGIN
 s := public._coach_pov_lock(_session);
 IF s.edit_until IS NULL OR s.edit_until<=now() THEN
   RAISE EXCEPTION 'Switch on Edit in the coach POV banner first' USING ERRCODE='42501';
 END IF;
 RETURN s;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public._coach_pov_require_edit(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint

-- The existing coach's self-service profile changes exactly these two rows.
-- Keep them synchronized in one transaction and never accept a user ID,
-- auth settings, email, privileges, account status or arbitrary column name.
CREATE OR REPLACE FUNCTION public.coach_pov_edit_profile(_session uuid, _field text, _value text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
 s public.coach_pov_sessions := public._coach_pov_require_edit(_session);
 v text := btrim(_value);
 p public.profiles;
 c public.coaches;
 before_value jsonb;
BEGIN
 IF _field IS NULL OR _field NOT IN ('full_name','phone') OR v IS NULL OR char_length(v)>120 OR char_length(v)=0 THEN
   RAISE EXCEPTION 'Invalid profile field' USING ERRCODE='22023';
 END IF;
 IF _field='phone' AND regexp_replace(v,'[[:space:]()-]','','g') !~ '^\+?[1-9][0-9]{7,14}$' THEN
   RAISE EXCEPTION 'Invalid phone number' USING ERRCODE='22023';
 END IF;
 SELECT * INTO p FROM public.profiles WHERE id=s.coach_user_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Coach profile unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO c FROM public.coaches WHERE id=s.coach_id AND user_id=s.coach_user_id AND NOT archived AND status='Active' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Coach profile unavailable' USING ERRCODE='42501'; END IF;
 IF _field='full_name' THEN
   before_value := jsonb_build_object('profile',p.full_name,'coach',c.full_name);
   UPDATE public.profiles SET full_name=v WHERE id=s.coach_user_id;
   UPDATE public.coaches SET full_name=v WHERE id=s.coach_id AND user_id=s.coach_user_id;
 ELSE
   before_value := jsonb_build_object('profile',p.phone,'coach',c.phone);
   UPDATE public.profiles SET phone=v WHERE id=s.coach_user_id;
   UPDATE public.coaches SET phone=v WHERE id=s.coach_id AND user_id=s.coach_user_id;
 END IF;
 INSERT INTO public.coach_pov_events(session_id,actor_user_id,coach_user_id,kind,target_id,detail)
   VALUES(s.id,s.actor_user_id,s.coach_user_id,'profile',s.coach_id,
          jsonb_build_object('field',_field,'before',before_value,'after',v));
 RETURN public._coach_pov_state(s);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.coach_pov_edit_profile(uuid,text,text) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.coach_pov_edit_profile(uuid,text,text) TO authenticated;
--> statement-breakpoint

-- Only personal tasks of the selected coach and shared tasks assigned to
-- that coach are editable here. Never touch another coach's private task,
-- unrelated work, or a different task scope. Validate the entire batch
-- before committing any change; audit the actual status transition.
CREATE OR REPLACE FUNCTION public.coach_pov_task_status(_session uuid, _ids uuid[], _done boolean)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
 s public.coach_pov_sessions := public._coach_pov_require_edit(_session);
 t public.tasks;
 seen integer := 0;
 changed integer := 0;
 wanted public.task_status := CASE WHEN _done THEN 'done'::public.task_status ELSE 'open'::public.task_status END;
BEGIN
 IF _done IS NULL OR _ids IS NULL OR cardinality(_ids) NOT BETWEEN 1 AND 50
   OR array_position(_ids,NULL) IS NOT NULL
   OR (SELECT count(DISTINCT x) FROM unnest(_ids) x)<>cardinality(_ids) THEN
   RAISE EXCEPTION 'Invalid task selection' USING ERRCODE='22023';
 END IF;
 FOR t IN SELECT * FROM public.tasks WHERE id=ANY(_ids) ORDER BY id FOR UPDATE LOOP
   IF t.scope IS DISTINCT FROM 'admin' OR NOT coalesce(
      t.owner_user_id=s.coach_user_id OR (t.owner_user_id IS NULL AND
      (s.coach_user_id=ANY(t.assignees) OR t.assigned_to=s.coach_user_id)),false) THEN
      RAISE EXCEPTION 'Task is outside the selected coach workspace' USING ERRCODE='42501';
   END IF;
   seen := seen+1;
 END LOOP;
 IF seen<>cardinality(_ids) THEN RAISE EXCEPTION 'Task unavailable' USING ERRCODE='42501'; END IF;
 FOR t IN SELECT * FROM public.tasks WHERE id=ANY(_ids) ORDER BY id LOOP
   IF t.status IS DISTINCT FROM wanted THEN
     UPDATE public.tasks SET status=wanted, completed_at=CASE WHEN _done THEN now() ELSE NULL END,
       completed_by=CASE WHEN _done THEN s.coach_id ELSE NULL END WHERE id=t.id;
     INSERT INTO public.coach_pov_events(session_id,actor_user_id,coach_user_id,kind,target_id,detail)
       VALUES(s.id,s.actor_user_id,s.coach_user_id,'task_status',t.id,
       jsonb_build_object('before',t.status,'after',wanted));
     changed:=changed+1;
   END IF;
 END LOOP;
 RETURN changed;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.coach_pov_task_status(uuid,uuid[],boolean) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.coach_pov_task_status(uuid,uuid[],boolean) TO authenticated;
