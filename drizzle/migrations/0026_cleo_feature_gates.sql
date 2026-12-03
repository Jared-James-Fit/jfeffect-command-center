-- Cleo for coaches is scoring only unless the platform admin grants more
-- (docs/COACHING_PLATFORM_BUILD.md). A coach's own direct insert of a
-- free-form program change or a Program Intelligence AI job needs the
-- feature; a scoring-only ask is written by the server after it checks the
-- feature and builds the instruction from the live score.
SET lock_timeout = '5s';

DROP POLICY IF EXISTS "Coaches ask program ai edits" ON public.program_ai_edits;
CREATE POLICY "Coaches ask program ai edits" ON public.program_ai_edits FOR INSERT TO authenticated
  WITH CHECK (
    created_by = (SELECT auth.uid())
    AND status = 'pending' AND result IS NULL AND applied_at IS NULL
    AND (
      (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
      OR (target_kind = 'client'
          AND client_id IN (SELECT public.coached_client_ids())
          AND (SELECT public.feature_on('cleo.program_adjust')))
    )
  );

DROP POLICY IF EXISTS "Coaches queue program intel jobs" ON public.program_intel_jobs;
CREATE POLICY "Coaches queue program intel jobs" ON public.program_intel_jobs FOR INSERT TO authenticated
  WITH CHECK (
    created_by = (SELECT auth.uid())
    AND status = 'pending' AND block_id IS NULL AND stage IS NULL AND progress IS NULL
    AND context IS NULL AND result IS NULL
    AND (
      (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
      OR (client_id IN (SELECT public.coached_client_ids())
          AND (SELECT public.feature_on('cleo.program_generation')))
    )
  );
