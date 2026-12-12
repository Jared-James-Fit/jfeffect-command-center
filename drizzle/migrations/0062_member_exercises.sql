-- One exercise library model: 0059_coach_exercises (an owner on the exercise, global
-- until an admin promotes it), now for everyone.
--
-- Part 1 undoes 0059_custom_exercises, a second model for the same thing that was
-- applied on top of 0059_coach_exercises (library/deleted_at columns, its own policies,
-- scope triggers and helpers), and puts back what it replaced: the admin policy, the
-- alias guard, and 0059_coach_exercises' duplicate guard and name lookup. Rows keep
-- their owner; anything that model deleted is already archived.
-- Part 2: My exercises for everyone, and deleting your own.

-- Part 1 ---------------------------------------------------------------------------
-- (recreated below as 0059_coach_exercises wrote it; it depends on the library column)
DROP TRIGGER IF EXISTS exercises_prevent_duplicate_identity ON public.exercises;
--> statement-breakpoint
DROP TRIGGER IF EXISTS exercises_a_scope_guard ON public.exercises;
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.exercises_scope_guard();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_pl_exercise_rows_zz_exercise_scope ON public.pl_exercise_rows;
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.pl_exercise_rows_exercise_scope();
--> statement-breakpoint
DROP TRIGGER IF EXISTS athlete_programs_exercise_scope ON public.athlete_programs;
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.athlete_programs_exercise_scope();
--> statement-breakpoint
DROP POLICY IF EXISTS "Exercises: read the libraries you can use" ON public.exercises;
--> statement-breakpoint
DROP POLICY IF EXISTS "Exercises: admins manage the app library" ON public.exercises;
--> statement-breakpoint
DROP POLICY IF EXISTS "Exercises: add your own" ON public.exercises;
--> statement-breakpoint
DROP POLICY IF EXISTS "Exercises: edit your own" ON public.exercises;
--> statement-breakpoint
DROP POLICY IF EXISTS "Admin manage exercises" ON public.exercises;
--> statement-breakpoint
CREATE POLICY "Admin manage exercises" ON public.exercises FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.my_exercise_coach_ids();
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.my_exercise_client_ids();
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.exercise_usable_by(uuid, uuid);
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.exercise_is_coach(uuid);
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.exercise_coach_user_ids(uuid);
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.exercise_client_user_ids(uuid);
--> statement-breakpoint
-- anything that model deleted stays out of every picker
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'exercises' AND column_name = 'deleted_at') THEN
    UPDATE public.exercises SET archived = true, archived_at = coalesce(archived_at, deleted_at)
     WHERE deleted_at IS NOT NULL AND NOT archived;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE public.exercises DROP CONSTRAINT IF EXISTS exercises_library_owner_check;
--> statement-breakpoint
ALTER TABLE public.exercises DROP CONSTRAINT IF EXISTS exercises_library_check;
--> statement-breakpoint
DROP INDEX IF EXISTS public.exercises_owner_idx;
--> statement-breakpoint
ALTER TABLE public.exercises DROP COLUMN IF EXISTS library;
--> statement-breakpoint
ALTER TABLE public.exercises DROP COLUMN IF EXISTS deleted_at;
--> statement-breakpoint
-- the alias guard as 20261003191000 left it
CREATE OR REPLACE FUNCTION public.exercise_aliases_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE clash text;
BEGIN
  NEW.alias_name := btrim(coalesce(NEW.alias_name, ''));
  NEW.alias_key := public.pl_norm_exercise_name(NEW.alias_name);
  IF NEW.alias_key = '' THEN RAISE EXCEPTION 'Alias name is required.' USING ERRCODE = '23514'; END IF;
  SELECT e.name INTO clash FROM public.exercises e
   WHERE NOT e.archived AND public.pl_norm_exercise_name(e.name) = NEW.alias_key AND e.id <> NEW.exercise_id
   LIMIT 1;
  IF clash IS NOT NULL THEN
    RAISE EXCEPTION '"%" is already its own exercise. Use "Make alias" on it instead so its history moves safely.', clash
      USING ERRCODE = '23505';
  END IF;
  IF EXISTS (SELECT 1 FROM public.exercises e WHERE e.id = NEW.exercise_id
              AND public.pl_norm_exercise_name(e.name) = NEW.alias_key) THEN
    RAISE EXCEPTION 'An alias cannot be the exercise''s own name.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- 0059_coach_exercises' duplicate guard, name lookup and trigger, as it wrote them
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
--> statement-breakpoint

-- Part 2 ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Coach add own exercises" ON public.exercises;
--> statement-breakpoint
DROP POLICY IF EXISTS "Add own exercises" ON public.exercises;
--> statement-breakpoint
CREATE POLICY "Add own exercises" ON public.exercises
FOR INSERT TO authenticated
WITH CHECK (owner_user_id = (SELECT auth.uid()));
--> statement-breakpoint
DROP POLICY IF EXISTS "Coach edit own exercises" ON public.exercises;
--> statement-breakpoint
DROP POLICY IF EXISTS "Edit own exercises" ON public.exercises;
--> statement-breakpoint
CREATE POLICY "Edit own exercises" ON public.exercises
FOR UPDATE TO authenticated
USING (owner_user_id = (SELECT auth.uid()))
WITH CHECK (owner_user_id = (SELECT auth.uid()));
--> statement-breakpoint
-- Is anything pointing at this exercise? Every foreign key to exercises, plus saved
-- programs, which keep exercise ids inside their JSON.
CREATE OR REPLACE FUNCTION public.exercise_in_use(_exercise uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; hit boolean;
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, a.attname AS col
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype = 'f' AND c.confrelid = 'public.exercises'::regclass
       AND cardinality(c.conkey) = 1 AND c.conrelid <> 'public.exercises'::regclass
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I = $1)', r.tbl, r.col) INTO hit USING _exercise;
    IF hit THEN RETURN true; END IF;
  END LOOP;
  RETURN EXISTS (
    SELECT 1 FROM public.athlete_programs p
     WHERE coalesce(p.days::text, '') LIKE '%' || _exercise::text || '%'
        OR coalesce(p.plan::text, '') LIKE '%' || _exercise::text || '%'
  );
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.exercise_in_use(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.exercise_in_use(uuid) TO service_role;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.delete_own_exercise(_exercise uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e record;
BEGIN
  SELECT id, owner_user_id INTO e FROM public.exercises WHERE id = _exercise FOR UPDATE;
  IF NOT FOUND OR e.owner_user_id IS NULL OR e.owner_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'You can delete your own exercises only.' USING ERRCODE = '42501';
  END IF;
  IF public.exercise_in_use(_exercise) THEN
    UPDATE public.exercises
       SET archived = true, archived_at = coalesce(archived_at, now()), archived_by = auth.uid()
     WHERE id = _exercise;
    RETURN 'archived';
  END IF;
  DELETE FROM public.exercises WHERE id = _exercise;
  RETURN 'deleted';
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.delete_own_exercise(uuid) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.delete_own_exercise(uuid) TO authenticated, service_role;
--> statement-breakpoint
NOTIFY pgrst, 'reload schema';
