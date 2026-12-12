-- Program archive (Dec 12 2026): a coach can get a client's program back after
-- a save or a delete went wrong. Both kinds of restore point go into the
-- program history that Cleo and Adjust program already use
-- (pl_program_versions), so the History panel and its restore code serve them.
--
-- * pl_keep_block_version(block): called by the program builder just before it
--   saves. Keeps every workout's exercises as they are now, at most once per
--   block every 10 minutes (one restore point per editing session).
--   Coaches for their own clients, and admins.
-- * pl_keep_deleted_block: before a client's block is deleted, by any path,
--   the whole block is kept (weeks, workouts, exercises, calendar). Runs after
--   pl_guard_history_delete (triggers fire by name), so a delete that guard
--   refuses keeps nothing. A block deleted because its client is being deleted
--   keeps nothing either: that history goes with the client.
--
-- Logged training is never changed by a restore: workouts started or logged
-- since stay as trained (cleo-history.server.ts restoreDays).
SET lock_timeout = '5s';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.pl_keep_block_version(_block uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  b record;
  v_id uuid;
BEGIN
  SELECT id, client_id, name INTO b FROM public.pl_blocks WHERE id = _block;
  IF b.id IS NULL OR b.client_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT (public.has_role(auth.uid(), 'admin'::public.app_role) OR b.client_id IN (SELECT public.coached_client_ids())) THEN
    RAISE EXCEPTION 'That program isn''t one of your clients''.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.pl_program_versions
     WHERE block_id = _block AND kind = 'block_save' AND source = 'coach'
       AND created_at > now() - interval '10 minutes'
  ) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.pl_program_versions (client_id, block_id, kind, summary, payload, source, created_by)
  SELECT b.client_id, b.id, 'block_save',
         'Before edits to ' || coalesce(nullif(btrim(b.name), ''), 'the block'),
         jsonb_build_object('v', 1, 'days', coalesce(jsonb_agg(jsonb_build_object(
           'id', d.id,
           'rows', coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.sort_order) FROM public.pl_exercise_rows r WHERE r.day_id = d.id), '[]'::jsonb)
         )), '[]'::jsonb)),
         'coach', auth.uid()
    FROM public.pl_days d
    JOIN public.pl_weeks w ON w.id = d.week_id
   WHERE w.block_id = _block AND d.deleted_at IS NULL AND w.deleted_at IS NULL
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.pl_keep_block_version(uuid) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.pl_keep_block_version(uuid) TO authenticated, service_role;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.pl_keep_deleted_block()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.client_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clients WHERE id = OLD.client_id) THEN
    RETURN OLD;
  END IF;
  INSERT INTO public.pl_program_versions (client_id, block_id, kind, summary, payload, source, created_by)
  VALUES (
    OLD.client_id, OLD.id, 'delete_block',
    'Deleted block: ' || coalesce(nullif(btrim(OLD.name), ''), 'Untitled'),
    jsonb_build_object('v', 1, 'deletedBlock', jsonb_build_object(
      'block', to_jsonb(OLD),
      'weeks', coalesce((SELECT jsonb_agg(to_jsonb(w)) FROM public.pl_weeks w WHERE w.block_id = OLD.id), '[]'::jsonb),
      'days', coalesce((SELECT jsonb_agg(to_jsonb(d)) FROM public.pl_days d JOIN public.pl_weeks w ON w.id = d.week_id WHERE w.block_id = OLD.id), '[]'::jsonb),
      'rows', coalesce((SELECT jsonb_agg(to_jsonb(r)) FROM public.pl_exercise_rows r JOIN public.pl_days d ON d.id = r.day_id JOIN public.pl_weeks w ON w.id = d.week_id WHERE w.block_id = OLD.id), '[]'::jsonb),
      'scheduled', coalesce((SELECT jsonb_agg(to_jsonb(s)) FROM public.pl_scheduled_workouts s JOIN public.pl_days d ON d.id = s.source_day_id JOIN public.pl_weeks w ON w.id = d.week_id WHERE w.block_id = OLD.id), '[]'::jsonb)
    )),
    'delete', auth.uid()
  );
  RETURN OLD;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.pl_keep_deleted_block() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
DROP TRIGGER IF EXISTS pl_keep_deleted_block ON public.pl_blocks;
--> statement-breakpoint
CREATE TRIGGER pl_keep_deleted_block BEFORE DELETE ON public.pl_blocks
  FOR EACH ROW EXECUTE FUNCTION public.pl_keep_deleted_block();
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS pl_program_versions_block_kind_idx ON public.pl_program_versions (block_id, kind, created_at DESC) WHERE block_id IS NOT NULL;
