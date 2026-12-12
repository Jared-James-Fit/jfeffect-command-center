-- My exercises vs the global library.
-- owner_user_id NULL = global (admin-managed, everywhere, as every exercise is today).
-- owner_user_id set   = a coach's own exercise: never global until an admin promotes it.
-- Who reads a coach's exercise:
--   * the coach, admins and active coaches (staff resolve ids, so a shared program never
--     shows a blank row; the app's pickers list only global + the coach's own);
--   * that coach's assigned clients (their logger finds it with no syncing);
--   * anyone whose own program rows use it (history and transfers never break).
-- Nothing existing changes: every current exercise stays global.
ALTER TABLE public.exercises ADD COLUMN IF NOT EXISTS owner_user_id uuid;
--> statement-breakpoint
ALTER TABLE public.exercises ADD COLUMN IF NOT EXISTS promoted_at timestamptz;
--> statement-breakpoint
ALTER TABLE public.exercises ADD COLUMN IF NOT EXISTS promoted_by uuid;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS exercises_owner_user_idx ON public.exercises (owner_user_id) WHERE owner_user_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS pl_exercise_rows_exercise_id_idx ON public.pl_exercise_rows (exercise_id) WHERE exercise_id IS NOT NULL;
--> statement-breakpoint
-- Is the signed-in user one of this coach's clients? (definer: clients may not read coaches)
CREATE OR REPLACE FUNCTION public.is_client_of_coach_user(_coach_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.clients c
      JOIN public.coaches co ON co.id = c.assigned_coach_id
     WHERE c.user_id = auth.uid() AND co.user_id = _coach_user
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.is_client_of_coach_user(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.is_client_of_coach_user(uuid) TO authenticated;
--> statement-breakpoint
-- Invoker on purpose: the last check reads program rows under the caller's own access.
CREATE OR REPLACE FUNCTION public.coach_exercise_readable(_id uuid, _owner uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = public AS $$
BEGIN
  IF _owner IS NULL OR _owner = auth.uid() THEN RETURN true; END IF;
  IF public.has_role(auth.uid(), 'admin'::public.app_role) OR public.is_active_coach(auth.uid()) THEN RETURN true; END IF;
  IF public.is_client_of_coach_user(_owner) THEN RETURN true; END IF;
  RETURN EXISTS (SELECT 1 FROM public.pl_exercise_rows r WHERE r.exercise_id = _id);
END
$$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.coach_exercise_readable(uuid, uuid) TO authenticated;
--> statement-breakpoint
DROP POLICY IF EXISTS "All auth read exercises" ON public.exercises;
--> statement-breakpoint
CREATE POLICY "Read global or reachable coach exercises" ON public.exercises
FOR SELECT TO authenticated
USING (owner_user_id IS NULL OR public.coach_exercise_readable(id, owner_user_id));
--> statement-breakpoint
-- An active coach adds, edits and archives their own; never global, never someone else's.
DROP POLICY IF EXISTS "Coach add own exercises" ON public.exercises;
--> statement-breakpoint
CREATE POLICY "Coach add own exercises" ON public.exercises
FOR INSERT TO authenticated
WITH CHECK (owner_user_id = (SELECT auth.uid()) AND public.is_active_coach((SELECT auth.uid())));
--> statement-breakpoint
DROP POLICY IF EXISTS "Coach edit own exercises" ON public.exercises;
--> statement-breakpoint
CREATE POLICY "Coach edit own exercises" ON public.exercises
FOR UPDATE TO authenticated
USING (owner_user_id = (SELECT auth.uid()) AND public.is_active_coach((SELECT auth.uid())))
WITH CHECK (owner_user_id = (SELECT auth.uid()) AND public.is_active_coach((SELECT auth.uid())));
--> statement-breakpoint
-- Ownership and promotion are admin-only, whatever path writes the row.
CREATE OR REPLACE FUNCTION public.guard_exercise_ownership()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR public.has_role(auth.uid(), 'admin'::public.app_role) THEN
    IF TG_OP = 'UPDATE' AND OLD.owner_user_id IS NOT NULL AND NEW.owner_user_id IS NULL THEN
      NEW.promoted_at := coalesce(NEW.promoted_at, now());
      NEW.promoted_by := coalesce(NEW.promoted_by, auth.uid());
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.owner_user_id := coalesce(NEW.owner_user_id, auth.uid());
    IF NEW.owner_user_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Coaches add exercises to their own library only' USING ERRCODE = '42501';
    END IF;
    NEW.promoted_at := NULL; NEW.promoted_by := NULL;
    RETURN NEW;
  END IF;
  IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id OR NEW.promoted_at IS DISTINCT FROM OLD.promoted_at
     OR NEW.promoted_by IS DISTINCT FROM OLD.promoted_by THEN
    RAISE EXCEPTION 'Only an admin moves an exercise into the global library' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- named to run before the duplicate guard (triggers fire in name order), so it sees the owner
DROP TRIGGER IF EXISTS exercises_00_guard_ownership ON public.exercises;
--> statement-breakpoint
CREATE TRIGGER exercises_00_guard_ownership BEFORE INSERT OR UPDATE ON public.exercises
FOR EACH ROW EXECUTE FUNCTION public.guard_exercise_ownership();
--> statement-breakpoint
-- Duplicate guard v4: a new or renamed exercise only collides with the global library
-- and its owner's own exercises (two coaches may each have their "Spoto Press";
-- a coach can never re-create a global one). Global rows collide with global only.
CREATE OR REPLACE FUNCTION public.prevent_duplicate_exercise_identity()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE existing_id uuid;
BEGIN
  IF coalesce(NEW.archived, false) THEN RETURN NEW; END IF;
  SELECT id INTO existing_id FROM public.exercises
   WHERE id IS DISTINCT FROM NEW.id AND coalesce(archived, false) = false
     AND (owner_user_id IS NULL OR owner_user_id = NEW.owner_user_id)
     AND public.exercise_identity_name(name) = public.exercise_identity_name(NEW.name)
   ORDER BY (owner_user_id IS NULL) DESC, (video_url LIKE '%player.vimeo.com%') DESC, (video_url IS NOT NULL) DESC, created_at ASC NULLS LAST
   LIMIT 1;
  IF existing_id IS NULL THEN
    SELECT a.exercise_id INTO existing_id FROM public.exercise_aliases a
      JOIN public.exercises e ON e.id = a.exercise_id
     WHERE a.alias_key = public.pl_norm_exercise_name(NEW.name) AND a.exercise_id IS DISTINCT FROM NEW.id
       AND (e.owner_user_id IS NULL OR e.owner_user_id = NEW.owner_user_id)
     LIMIT 1;
  END IF;
  IF existing_id IS NULL AND public.exercise_dup_key(NEW.name) <> '' THEN
    SELECT id INTO existing_id FROM public.exercises
     WHERE id IS DISTINCT FROM NEW.id AND coalesce(archived, false) = false
       AND (owner_user_id IS NULL OR owner_user_id = NEW.owner_user_id)
       AND public.exercise_dup_key(name) = public.exercise_dup_key(NEW.name)
     ORDER BY (owner_user_id IS NULL) DESC, (video_url IS NOT NULL) DESC, created_at ASC NULLS LAST
     LIMIT 1;
  END IF;
  IF existing_id IS NOT NULL THEN
    RAISE EXCEPTION 'Exercise already exists as canonical id %; reuse the existing exercise instead of creating a duplicate.', existing_id
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- Name lookups (generators, Edit with AI, guides) see the global library plus the caller's own.
CREATE OR REPLACE FUNCTION public.resolve_exercise_id(_name text)
RETURNS uuid LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE k text := public.pl_norm_exercise_name(_name); hit uuid; hits int; me uuid := auth.uid();
BEGIN
  IF k = '' THEN RETURN NULL; END IF;
  SELECT count(*), min(e.id::text)::uuid INTO hits, hit FROM public.exercises e
   WHERE NOT e.archived AND (e.owner_user_id IS NULL OR e.owner_user_id = me)
     AND public.pl_norm_exercise_name(e.name) = k;
  IF hits = 1 THEN RETURN hit; END IF;
  SELECT a.exercise_id INTO hit FROM public.exercise_aliases a
    JOIN public.exercises e ON e.id = a.exercise_id AND NOT e.archived
   WHERE a.alias_key = k AND (e.owner_user_id IS NULL OR e.owner_user_id = me)
   LIMIT 1;
  IF hit IS NOT NULL THEN RETURN hit; END IF;
  SELECT count(*), min(e.id::text)::uuid INTO hits, hit FROM public.exercises e
   WHERE NOT e.archived AND (e.owner_user_id IS NULL OR e.owner_user_id = me)
     AND public.exercise_dup_key(e.name) = public.exercise_dup_key(_name)
     AND public.exercise_dup_key(_name) <> '';
  IF hits = 1 THEN RETURN hit; END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
--> statement-breakpoint
-- Promotion is a change of owner: check it against the global library too.
DROP TRIGGER IF EXISTS exercises_prevent_duplicate_identity ON public.exercises;
--> statement-breakpoint
CREATE TRIGGER exercises_prevent_duplicate_identity
BEFORE INSERT OR UPDATE OF name, archived, owner_user_id ON public.exercises
FOR EACH ROW EXECUTE FUNCTION public.prevent_duplicate_exercise_identity();
