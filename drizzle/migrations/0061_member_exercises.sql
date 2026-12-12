-- My exercises for everyone (0059 gave them to coaches only).
-- A member's or client's own exercise follows the same rules as a coach's:
--   * owner_user_id = the person who made it; never global until an admin promotes it
--     (guard_exercise_ownership already forces the owner on insert and freezes it after);
--   * readable by them, by coaches (who resolve ids, as 0059) and by anyone whose own
--     program rows use it; pickers offer it to its owner only.
-- Deleting your own: gone when nothing uses it, else archived so history, PRs and
-- programs keep it. Nothing existing changes.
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
