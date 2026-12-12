-- Custom exercise libraries (Dec 12 2026).
--
-- One table, three libraries:
--   app    the global library. Admins only, as before (owner_user_id null).
--   user   "My exercises": anyone's own, free members and coached clients
--          alike. Private; their assigned coach can see and program them.
--   coach  "Coach exercises": a coach's own. Their assigned clients can see
--          and use them; nobody else can. Never part of the app library.
--
-- What enforces it:
--   * RLS on exercises: read the app library, your own, your coach's coach
--     library and (as a coach) your clients' own. Create/edit only your own;
--     admins keep the app library. Nobody but the server deletes.
--   * exercises_scope_guard: whoever creates one owns it. A coach's go to the
--     coach library, everyone else's to their own; an admin's stay in the app
--     library. Owner and library never change, except an admin promoting a
--     custom exercise into the app library.
--   * The duplicate guard is per library: a custom exercise can't repeat an
--     app exercise or one of the owner's own (or, for a client, their coach's),
--     but two people may each have their own "Pin Squat".
--   * Aliases (global) only ever point at app exercises.
--   * Program rows (pl_exercise_rows) and saved programs (athlete_programs)
--     only use exercises their athlete may use: the app library, the athlete's
--     own, or their coach's. A community program uses the app library only.
--   * resolve_exercise_id (name -> exercise) never resolves to someone else's
--     private exercise.
--   * History survives: a program row that uses a custom exercise keeps its
--     name in exercise_name_override (the display fallback), and an owner's
--     delete of an exercise that history uses only hides it (deleted_at).
--
-- Additive: every existing exercise is 'app' with no owner, so nothing
-- changes for current rows. Idempotent.

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.exercises ADD COLUMN IF NOT EXISTS library text NOT NULL DEFAULT 'app';
ALTER TABLE public.exercises ADD COLUMN IF NOT EXISTS owner_user_id uuid;
ALTER TABLE public.exercises ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'exercises_library_check') THEN
    ALTER TABLE public.exercises ADD CONSTRAINT exercises_library_check CHECK (library IN ('app', 'user', 'coach'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'exercises_library_owner_check') THEN
    ALTER TABLE public.exercises ADD CONSTRAINT exercises_library_owner_check
      CHECK ((library = 'app') = (owner_user_id IS NULL));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS exercises_owner_idx ON public.exercises (owner_user_id) WHERE owner_user_id IS NOT NULL;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 2. Who sees whose
-- ---------------------------------------------------------------------------
-- The logins coaching the given person (their clients rows' active coach).
CREATE OR REPLACE FUNCTION public.exercise_coach_user_ids(_user uuid)
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(array_agg(DISTINCT co.user_id), '{}')
    FROM public.clients c JOIN public.coaches co ON co.id = c.assigned_coach_id
   WHERE _user IS NOT NULL AND c.user_id = _user AND co.user_id IS NOT NULL
     AND co.archived = false AND co.status = 'Active'
$$;
-- The logins of the given coach's clients.
CREATE OR REPLACE FUNCTION public.exercise_client_user_ids(_coach uuid)
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(array_agg(DISTINCT c.user_id), '{}')
    FROM public.clients c JOIN public.coaches co ON co.id = c.assigned_coach_id
   WHERE _coach IS NOT NULL AND co.user_id = _coach AND c.user_id IS NOT NULL
     AND co.archived = false AND co.status = 'Active'
$$;
-- An active coach login (the coach library is theirs).
CREATE OR REPLACE FUNCTION public.exercise_is_coach(_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.coaches WHERE user_id = _user AND archived = false AND status = 'Active')
$$;
-- May this person use (see, program, log) this exercise?
CREATE OR REPLACE FUNCTION public.exercise_usable_by(_exercise uuid, _user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.exercises e
     WHERE e.id = _exercise
       AND (e.library = 'app'
         OR (_user IS NOT NULL AND e.owner_user_id = _user)
         OR (e.library = 'coach' AND e.owner_user_id = ANY (public.exercise_coach_user_ids(_user))))
  )
$$;
-- What RLS asks, for the signed-in person only (the ones above take anyone's id
-- and stay internal).
CREATE OR REPLACE FUNCTION public.my_exercise_coach_ids()
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.exercise_coach_user_ids(auth.uid())
$$;
CREATE OR REPLACE FUNCTION public.my_exercise_client_ids()
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.exercise_client_user_ids(auth.uid())
$$;
REVOKE ALL ON FUNCTION public.exercise_coach_user_ids(uuid), public.exercise_client_user_ids(uuid),
  public.exercise_is_coach(uuid), public.exercise_usable_by(uuid, uuid),
  public.my_exercise_coach_ids(), public.my_exercise_client_ids() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.exercise_coach_user_ids(uuid), public.exercise_client_user_ids(uuid),
  public.exercise_is_coach(uuid), public.exercise_usable_by(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.my_exercise_coach_ids(), public.my_exercise_client_ids() TO authenticated, service_role;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 3. RLS
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "All auth read exercises" ON public.exercises;
DROP POLICY IF EXISTS "Admin manage exercises" ON public.exercises;
DROP POLICY IF EXISTS "Exercises: read the libraries you can use" ON public.exercises;
DROP POLICY IF EXISTS "Exercises: admins manage the app library" ON public.exercises;
DROP POLICY IF EXISTS "Exercises: add your own" ON public.exercises;
DROP POLICY IF EXISTS "Exercises: edit your own" ON public.exercises;

CREATE POLICY "Exercises: read the libraries you can use" ON public.exercises FOR SELECT TO authenticated
  USING (
    library = 'app'
    OR owner_user_id = (SELECT auth.uid())
    OR (library = 'coach' AND owner_user_id = ANY ((SELECT public.my_exercise_coach_ids())::uuid[]))
    OR (library = 'user' AND owner_user_id = ANY ((SELECT public.my_exercise_client_ids())::uuid[]))
  );
CREATE POLICY "Exercises: admins manage the app library" ON public.exercises FOR ALL TO authenticated
  USING (library = 'app' AND (SELECT public.has_role(auth.uid(), 'admin')))
  WITH CHECK ((SELECT public.has_role(auth.uid(), 'admin')));
CREATE POLICY "Exercises: add your own" ON public.exercises FOR INSERT TO authenticated
  WITH CHECK (owner_user_id = (SELECT auth.uid()) AND library IN ('user', 'coach'));
CREATE POLICY "Exercises: edit your own" ON public.exercises FOR UPDATE TO authenticated
  USING (owner_user_id = (SELECT auth.uid()))
  WITH CHECK (owner_user_id = (SELECT auth.uid()) AND library IN ('user', 'coach'));
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 4. Ownership: set on create, fixed after (runs before every other trigger)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.exercises_scope_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); admin boolean;
BEGIN
  IF uid IS NULL THEN
    -- The server (service role) says what it means; only keep it consistent.
    IF NEW.library = 'app' THEN NEW.owner_user_id := NULL; END IF;
    IF TG_OP = 'UPDATE' AND OLD.library <> 'app' AND NEW.library <> 'app' THEN
      NEW.library := OLD.library; NEW.owner_user_id := OLD.owner_user_id;
    END IF;
    RETURN NEW;
  END IF;
  admin := public.has_role(uid, 'admin');
  IF TG_OP = 'INSERT' THEN
    IF admin AND coalesce(NEW.library, 'app') = 'app' THEN
      NEW.library := 'app'; NEW.owner_user_id := NULL;
    ELSE
      NEW.owner_user_id := uid;
      NEW.library := CASE WHEN public.exercise_is_coach(uid) OR admin THEN 'coach' ELSE 'user' END;
    END IF;
    NEW.deleted_at := NULL;
    RETURN NEW;
  END IF;
  -- UPDATE: an app exercise stays in the app library; a custom one keeps its
  -- owner, unless an admin promotes it into the app library.
  IF OLD.library = 'app' THEN
    NEW.library := 'app'; NEW.owner_user_id := NULL;
  ELSIF admin AND NEW.library = 'app' THEN
    NEW.owner_user_id := NULL; NEW.deleted_at := NULL;
  ELSE
    NEW.library := OLD.library; NEW.owner_user_id := OLD.owner_user_id;
  END IF;
  -- Deleted is final for its owner (restore is for archived ones).
  IF OLD.deleted_at IS NOT NULL AND NEW.library <> 'app' THEN
    NEW.deleted_at := OLD.deleted_at; NEW.archived := true;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS exercises_a_scope_guard ON public.exercises;
CREATE TRIGGER exercises_a_scope_guard BEFORE INSERT OR UPDATE ON public.exercises
FOR EACH ROW EXECUTE FUNCTION public.exercises_scope_guard();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 5. Duplicate guard v4: per library
-- ---------------------------------------------------------------------------
-- The exercises a new or changed one must not repeat: the app library, plus,
-- for a custom one, the owner's own and (for a client's) their coach's.
CREATE OR REPLACE FUNCTION public.prevent_duplicate_exercise_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE existing_id uuid; coach_ids uuid[] := '{}';
BEGIN
  IF coalesce(NEW.archived, false) THEN RETURN NEW; END IF;
  IF NEW.library = 'user' THEN coach_ids := public.exercise_coach_user_ids(NEW.owner_user_id); END IF;
  SELECT id INTO existing_id FROM public.exercises e
   WHERE e.id IS DISTINCT FROM NEW.id AND coalesce(e.archived, false) = false
     AND (e.library = 'app'
       OR (NEW.library <> 'app' AND e.owner_user_id = NEW.owner_user_id)
       OR (NEW.library = 'user' AND e.library = 'coach' AND e.owner_user_id = ANY (coach_ids)))
     AND public.exercise_identity_name(e.name) = public.exercise_identity_name(NEW.name)
   ORDER BY (e.library = 'app') DESC, (e.video_url LIKE '%player.vimeo.com%') DESC, (e.video_url IS NOT NULL) DESC, e.created_at ASC NULLS LAST
   LIMIT 1;
  IF existing_id IS NULL THEN
    SELECT a.exercise_id INTO existing_id FROM public.exercise_aliases a
      JOIN public.exercises e ON e.id = a.exercise_id AND e.library = 'app' AND NOT e.archived
     WHERE a.alias_key = public.pl_norm_exercise_name(NEW.name) AND a.exercise_id IS DISTINCT FROM NEW.id;
  END IF;
  IF existing_id IS NULL AND public.exercise_dup_key(NEW.name) <> '' THEN
    SELECT id INTO existing_id FROM public.exercises e
     WHERE e.id IS DISTINCT FROM NEW.id AND coalesce(e.archived, false) = false
       AND (e.library = 'app'
         OR (NEW.library <> 'app' AND e.owner_user_id = NEW.owner_user_id)
         OR (NEW.library = 'user' AND e.library = 'coach' AND e.owner_user_id = ANY (coach_ids)))
       AND public.exercise_dup_key(e.name) = public.exercise_dup_key(NEW.name)
     ORDER BY (e.library = 'app') DESC, (e.video_url IS NOT NULL) DESC, e.created_at ASC NULLS LAST
     LIMIT 1;
  END IF;
  IF existing_id IS NOT NULL THEN
    RAISE EXCEPTION 'Exercise already exists as canonical id %; reuse the existing exercise instead of creating a duplicate.', existing_id
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS exercises_prevent_duplicate_identity ON public.exercises;
CREATE TRIGGER exercises_prevent_duplicate_identity
BEFORE INSERT OR UPDATE OF name, archived, library ON public.exercises
FOR EACH ROW EXECUTE FUNCTION public.prevent_duplicate_exercise_identity();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 6. Aliases are the app library's
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.exercise_aliases_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE clash text;
BEGIN
  NEW.alias_name := btrim(coalesce(NEW.alias_name, ''));
  NEW.alias_key := public.pl_norm_exercise_name(NEW.alias_name);
  IF NEW.alias_key = '' THEN RAISE EXCEPTION 'Alias name is required.' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.exercises e WHERE e.id = NEW.exercise_id AND e.library = 'app') THEN
    RAISE EXCEPTION 'Aliases are for App Library exercises only.' USING ERRCODE = '42501';
  END IF;
  SELECT e.name INTO clash FROM public.exercises e
   WHERE NOT e.archived AND e.library = 'app'
     AND public.pl_norm_exercise_name(e.name) = NEW.alias_key AND e.id <> NEW.exercise_id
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

-- ---------------------------------------------------------------------------
-- 7. Name -> exercise: the app library first, then the caller's own and their
--    coach's. Never anyone else's private exercise (the server, with no
--    caller, resolves the app library only).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_exercise_id(_name text)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE k text := public.pl_norm_exercise_name(_name); dk text := public.exercise_dup_key(_name);
  uid uuid := auth.uid(); mine uuid[]; hit uuid; hits int; pass int;
BEGIN
  IF k = '' THEN RETURN NULL; END IF;
  mine := CASE WHEN uid IS NULL THEN '{}'::uuid[] ELSE array_append(public.exercise_coach_user_ids(uid), uid) END;
  FOR pass IN 1..2 LOOP
    SELECT count(*), min(e.id::text)::uuid INTO hits, hit FROM public.exercises e
     WHERE NOT e.archived AND public.pl_norm_exercise_name(e.name) = k
       AND CASE WHEN pass = 1 THEN e.library = 'app'
                ELSE e.library <> 'app' AND e.owner_user_id = ANY (mine)
                     AND (e.library = 'coach' OR e.owner_user_id = uid) END;
    IF hits = 1 THEN RETURN hit; END IF;
    IF pass = 1 THEN
      SELECT a.exercise_id INTO hit FROM public.exercise_aliases a
        JOIN public.exercises e ON e.id = a.exercise_id AND NOT e.archived AND e.library = 'app'
       WHERE a.alias_key = k;
      IF hit IS NOT NULL THEN RETURN hit; END IF;
    END IF;
    IF dk <> '' THEN
      SELECT count(*), min(e.id::text)::uuid INTO hits, hit FROM public.exercises e
       WHERE NOT e.archived AND public.exercise_dup_key(e.name) = dk
         AND CASE WHEN pass = 1 THEN e.library = 'app'
                  ELSE e.library <> 'app' AND e.owner_user_id = ANY (mine)
                       AND (e.library = 'coach' OR e.owner_user_id = uid) END;
      IF hits = 1 THEN RETURN hit; END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;
GRANT EXECUTE ON FUNCTION public.resolve_exercise_id(text) TO authenticated;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 8. Program rows use only what their athlete may use; a custom exercise's
--    name stays on the row for history.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pl_exercise_rows_exercise_scope()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ex record; athlete uuid; blk record;
BEGIN
  IF NEW.exercise_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.exercise_id IS NOT DISTINCT FROM OLD.exercise_id THEN RETURN NEW; END IF;
  SELECT e.library, e.owner_user_id, e.name INTO ex FROM public.exercises e WHERE e.id = NEW.exercise_id;
  IF NOT FOUND OR ex.library = 'app' THEN RETURN NEW; END IF;
  SELECT b.client_id, b.created_by INTO blk
    FROM public.pl_days d JOIN public.pl_weeks w ON w.id = d.week_id JOIN public.pl_blocks b ON b.id = w.block_id
   WHERE d.id = NEW.day_id;
  IF blk.client_id IS NOT NULL THEN
    SELECT c.user_id INTO athlete FROM public.clients c WHERE c.id = blk.client_id;
    -- the app library, the athlete's own, or their coach's
    IF NOT public.exercise_usable_by(NEW.exercise_id, athlete) THEN
      RAISE EXCEPTION '"%" is a private exercise. Pick one from the App Library or this athlete''s own.', ex.name
        USING ERRCODE = '42501';
    END IF;
  ELSIF NOT (ex.owner_user_id = auth.uid() OR ex.owner_user_id = blk.created_by) THEN
    RAISE EXCEPTION '"%" is a private exercise. Pick one from the App Library or your own.', ex.name
      USING ERRCODE = '42501';
  END IF;
  IF btrim(coalesce(NEW.exercise_name_override, '')) = '' THEN NEW.exercise_name_override := ex.name; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_pl_exercise_rows_zz_exercise_scope ON public.pl_exercise_rows;
CREATE TRIGGER trg_pl_exercise_rows_zz_exercise_scope
-- Every insert/update (not only "OF exercise_id"): the autolink trigger before
-- this one can set exercise_id on an update that named other columns.
BEFORE INSERT OR UPDATE ON public.pl_exercise_rows
FOR EACH ROW EXECUTE FUNCTION public.pl_exercise_rows_exercise_scope();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 9. Saved programs: the owner's usable exercises; community ones, the app
--    library only.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.athlete_programs_exercise_scope()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE bad record;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.days IS NOT DISTINCT FROM OLD.days AND NEW.plan IS NOT DISTINCT FROM OLD.plan
     AND NEW.visibility IS NOT DISTINCT FROM OLD.visibility AND NEW.owner_id IS NOT DISTINCT FROM OLD.owner_id THEN
    RETURN NEW;
  END IF;
  SELECT e.name, e.library INTO bad
    FROM (SELECT DISTINCT (v #>> '{}') AS id
            FROM jsonb_path_query(jsonb_build_array(coalesce(to_jsonb(NEW.days), 'null'), coalesce(to_jsonb(NEW.plan), 'null')),
                                  'strict $.**.exercise_id') v
           WHERE jsonb_typeof(v) = 'string') x
    JOIN public.exercises e ON e.id::text = x.id
   WHERE e.library <> 'app'
     AND (NEW.visibility = 'community' OR NOT public.exercise_usable_by(e.id, NEW.owner_id))
   LIMIT 1;
  IF FOUND THEN
    IF NEW.visibility = 'community' THEN
      RAISE EXCEPTION 'Shared programs can only use App Library exercises. Swap "%" first.', bad.name USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION '"%" is a private exercise. Pick one from the App Library or your own.', bad.name USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS athlete_programs_exercise_scope ON public.athlete_programs;
CREATE TRIGGER athlete_programs_exercise_scope
BEFORE INSERT OR UPDATE ON public.athlete_programs
FOR EACH ROW EXECUTE FUNCTION public.athlete_programs_exercise_scope();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 10. An owner's delete: gone if nothing uses it, else hidden (history keeps it)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.exercise_in_use(_exercise uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.pl_exercise_rows WHERE exercise_id = _exercise)
      OR EXISTS (SELECT 1 FROM public.member_set_logs WHERE exercise_id = _exercise)
      OR EXISTS (SELECT 1 FROM public.pl_client_maxes WHERE exercise_id = _exercise OR source_exercise_id = _exercise)
      OR EXISTS (SELECT 1 FROM public.pl_exercise_notes WHERE exercise_id = _exercise)
      OR EXISTS (SELECT 1 FROM public.member_exercise_notes WHERE exercise_id = _exercise)
      OR EXISTS (SELECT 1 FROM public.member_exercise_swaps WHERE exercise_id = _exercise)
      OR EXISTS (SELECT 1 FROM public.warmup_assignments WHERE exercise_id = _exercise)
      OR EXISTS (SELECT 1 FROM public.athlete_exercise_setups WHERE exercise_id = _exercise)
      OR EXISTS (SELECT 1 FROM public.athlete_programs p
                  WHERE coalesce(p.days::text, '') LIKE '%' || _exercise::text || '%'
                     OR coalesce(p.plan::text, '') LIKE '%' || _exercise::text || '%')
$$;
CREATE OR REPLACE FUNCTION public.delete_own_exercise(_exercise uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ex record;
BEGIN
  SELECT id, library, owner_user_id INTO ex FROM public.exercises WHERE id = _exercise;
  IF NOT FOUND OR ex.library = 'app' OR ex.owner_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'You can only delete your own exercises.' USING ERRCODE = '42501';
  END IF;
  IF public.exercise_in_use(_exercise) THEN
    UPDATE public.exercises SET archived = true, archived_at = coalesce(archived_at, now()),
           archived_by = auth.uid(), deleted_at = now()
     WHERE id = _exercise;
    RETURN 'hidden';
  END IF;
  DELETE FROM public.exercises WHERE id = _exercise;
  RETURN 'deleted';
END $$;
REVOKE ALL ON FUNCTION public.exercise_in_use(uuid), public.delete_own_exercise(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.exercise_in_use(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_own_exercise(uuid) TO authenticated, service_role;
