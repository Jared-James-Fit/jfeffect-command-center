-- Cleo's actions as verified tasks, and one activity history per account.
--
-- 1. cleo_actions keeps what a task did, not only that it ran: the client it
--    was about, how careful it had to be (risk), whether it ran without a tap
--    (auto_run), its steps and the stage it's on, the state read right before
--    it ran (before), what changed (changes: before → after lines), what
--    reading the database back afterwards found (verification), and how to
--    take it back when it isn't a program change (undo). A task is 'done' only
--    once it was read back as saved; 'partial' when only some of it is.
--    `fingerprint` (kind + params) lets the server refuse the same change twice
--    in a row. Rows stay written only by the server (service role).
--
-- 2. activity_feed(): an account's history read from the records that already
--    keep it (Cleo's actions, program versions and their undos, cardio
--    versions, nutrition revisions and Adjust plan changes, profile changes,
--    goal events, account events, schedule moves, coach notes, published
--    Autopilot updates), never a second copy of any of them. The admin reads
--    every account's (the last year at a time); a coach only their own
--    clients'; nobody else anything.
SET lock_timeout = '5s';

-- ── 1. Tasks ──────────────────────────────────────────────────────────────
ALTER TABLE public.cleo_actions
  ADD COLUMN IF NOT EXISTS client_id uuid REFERENCES public.clients (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS risk text,
  ADD COLUMN IF NOT EXISTS auto_run boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS fingerprint text,
  ADD COLUMN IF NOT EXISTS stage text,
  ADD COLUMN IF NOT EXISTS steps jsonb,
  ADD COLUMN IF NOT EXISTS started_at timestamptz,
  ADD COLUMN IF NOT EXISTS before jsonb,
  ADD COLUMN IF NOT EXISTS changes jsonb,
  ADD COLUMN IF NOT EXISTS verification jsonb,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS undo jsonb,
  ADD COLUMN IF NOT EXISTS undone_at timestamptz,
  ADD COLUMN IF NOT EXISTS undone_by uuid REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.cleo_actions DROP CONSTRAINT IF EXISTS cleo_actions_status_check;
ALTER TABLE public.cleo_actions ADD CONSTRAINT cleo_actions_status_check
  CHECK (status IN ('proposed', 'cancelled', 'awaiting_approval', 'declined', 'running', 'done', 'partial', 'failed'));

ALTER TABLE public.cleo_actions DROP CONSTRAINT IF EXISTS cleo_actions_risk_check;
ALTER TABLE public.cleo_actions ADD CONSTRAINT cleo_actions_risk_check
  CHECK (risk IS NULL OR risk IN ('routine', 'significant', 'sensitive'));

COMMENT ON COLUMN public.cleo_actions.verification IS
  'What reading the database back after it ran found: {status: verified|partial|failed|unverifiable, checks: [{label, ok, detail}], at}. A task is done only when verified (or sent somewhere that confirms later: unverifiable).';
COMMENT ON COLUMN public.cleo_actions.changes IS 'What changed, for a person: [{label, before, after, kind}].';
COMMENT ON COLUMN public.cleo_actions.undo IS 'How to take it back when it is not a program change: {type, id, ...}. Program and nutrition changes undo through pl_program_versions.';

-- The client a card is about, for the cards already there.
UPDATE public.cleo_actions a
   SET client_id = (a.params ->> 'client_id')::uuid
 WHERE a.client_id IS NULL
   AND a.params ->> 'client_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   AND EXISTS (SELECT 1 FROM public.clients c WHERE c.id = (a.params ->> 'client_id')::uuid);
UPDATE public.cleo_actions a
   SET client_id = v.client_id
  FROM public.pl_program_versions v
 WHERE v.cleo_action_id = a.id AND a.client_id IS NULL AND v.client_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS cleo_actions_client_idx ON public.cleo_actions (client_id, created_at DESC) WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS cleo_actions_fingerprint_idx ON public.cleo_actions (requested_by, fingerprint, created_at DESC) WHERE fingerprint IS NOT NULL;
CREATE INDEX IF NOT EXISTS cleo_actions_running_idx ON public.cleo_actions (updated_at) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS cleo_actions_finished_idx ON public.cleo_actions (done_at DESC) WHERE status IN ('done', 'partial', 'failed');

-- ── 2. One activity history ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.activity_feed(
  _client uuid DEFAULT NULL,
  _q text DEFAULT NULL,
  _areas text[] DEFAULT NULL,
  _via text DEFAULT NULL,
  _before timestamptz DEFAULT NULL,
  _limit integer DEFAULT 50
)
RETURNS TABLE (
  id text, at timestamptz, client_id uuid, client_name text, area text, kind text, detail text, via text,
  actor_id uuid, actor_name text, status text, verification text, changes jsonb, link text, source text, record_id text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_uid uuid := auth.uid();
  v_admin boolean;
  v_lim integer := least(greatest(coalesce(_limit, 50), 1), 200);
  v_before timestamptz := coalesce(_before, 'infinity'::timestamptz);
  -- every account at once reads a year at a time; one account, all of it
  v_since timestamptz := CASE WHEN _client IS NULL THEN now() - interval '365 days' ELSE '-infinity'::timestamptz END;
  v_q text := lower(nullif(btrim(coalesce(_q, '')), ''));
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in first' USING ERRCODE = '42501';
  END IF;
  v_admin := coalesce(public.has_role(v_uid, 'admin'::app_role), false);
  IF _client IS NULL THEN
    IF NOT v_admin THEN
      RAISE EXCEPTION 'Only the admin sees every account''s activity' USING ERRCODE = '42501';
    END IF;
  ELSIF NOT (v_admin OR _client IN (SELECT public.coached_client_ids())) THEN
    -- "not there" and "not yours" read the same
    RAISE EXCEPTION 'No activity to show' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH ev AS (
    -- Cleo's actions that ran (a card someone confirmed, or one that ran on their say-so)
    SELECT 'cleo:' || a.id::text AS id,
           coalesce(a.done_at, a.updated_at) AS at,
           a.client_id AS client_id,
           CASE
             WHEN a.kind IN ('edit_program_day', 'add_workout', 'remove_workout', 'build_program', 'assign_program_template', 'publish_program', 'correct_logged_exercise', 'restore_program_version') THEN 'training'
             WHEN a.kind IN ('move_workout', 'book_appointment') THEN 'schedule'
             WHEN a.kind = 'set_nutrition_targets' THEN 'nutrition'
             WHEN a.kind IN ('send_message', 'schedule_message') THEN 'messages'
             WHEN a.kind = 'add_client_note' THEN 'notes'
             WHEN a.kind IN ('create_task', 'complete_task') THEN 'tasks'
             WHEN a.kind IN ('record_payment', 'send_payment_link') THEN 'billing'
             WHEN a.kind IN ('update_client_identity', 'link_openipf') THEN 'profile'
             WHEN a.kind IN ('approve_goal_target', 'recover_meeting_goals') THEN 'goals'
             WHEN a.kind = 'update_meet_from_attachment' THEN 'competition'
             ELSE 'other'
           END AS area,
           'cleo:' || a.kind AS kind,
           concat_ws(E'\n', split_part(a.summary, E'\n', 1), coalesce(a.result, a.error)) AS detail,
           'cleo'::text AS via,
           a.requested_by AS actor_id,
           CASE WHEN a.undone_at IS NOT NULL THEN 'undone' ELSE a.status END AS status,
           a.verification ->> 'status' AS verification,
           a.changes AS changes,
           a.params -> '_link' ->> 'href' AS link,
           'cleo_actions'::text AS source,
           a.id::text AS record_id
      FROM public.cleo_actions a
     WHERE a.status IN ('done', 'partial', 'failed')
       AND (_client IS NULL OR a.client_id = _client)
       AND coalesce(a.done_at, a.updated_at) < v_before AND coalesce(a.done_at, a.updated_at) >= v_since

    UNION ALL
    -- program changes made outside Cleo's cards: Adjust program (a Cleo proposal a person applied) and the like
    SELECT 'pv:' || v.id::text, v.created_at, v.client_id, 'training', 'program_version:' || v.kind,
           split_part(v.summary, E'\n', 1),
           CASE WHEN v.source = 'ai_editor' THEN 'cleo' ELSE 'person' END,
           v.created_by, 'done', NULL, NULL::jsonb,
           CASE WHEN v.block_id IS NOT NULL THEN '/admin/blocks/' || v.block_id::text END,
           'pl_program_versions', v.id::text
      FROM public.pl_program_versions v
     WHERE v.client_id IS NOT NULL AND v.source NOT IN ('cleo', 'restore')
       AND (_client IS NULL OR v.client_id = _client)
       AND v.created_at < v_before AND v.created_at >= v_since

    UNION ALL
    -- any program change that was undone, at the moment it was
    SELECT 'pvu:' || v.id::text, v.restored_at, v.client_id, 'training', 'program_version:undo',
           concat_ws(' · ', split_part(v.summary, E'\n', 1), v.restore_note),
           'person', v.restored_by, 'done', NULL, NULL::jsonb,
           CASE WHEN v.block_id IS NOT NULL THEN '/admin/blocks/' || v.block_id::text END,
           'pl_program_versions', v.id::text
      FROM public.pl_program_versions v
     WHERE v.restored_at IS NOT NULL AND v.client_id IS NOT NULL
       AND (_client IS NULL OR v.client_id = _client)
       AND v.restored_at < v_before AND v.restored_at >= v_since

    UNION ALL
    -- cardio plan versions as published
    SELECT 'cv:' || v.id::text, v.published_at, v.client_id, 'cardio', 'cardio_version',
           concat('Version ', v.version_no,
                  CASE WHEN v.state = 'scheduled' THEN ' · starts ' || v.effective_date::text ELSE '' END,
                  CASE WHEN v.note IS NOT NULL AND v.note <> '' THEN ' · ' || v.note ELSE '' END),
           CASE WHEN v.source IN ('cleo', 'recommendation') THEN 'cleo' ELSE 'person' END,
           v.published_by,
           CASE WHEN v.state = 'scheduled' THEN 'scheduled' ELSE 'done' END,
           NULL,
           (SELECT jsonb_agg(jsonb_build_object('label', l)) FROM unnest(v.change_lines) AS l),
           '/admin/clients/' || v.client_id::text || '?tab=cardio',
           'cardio_plan_versions', v.id::text
      FROM public.cardio_plan_versions v
     WHERE (_client IS NULL OR v.client_id = _client)
       AND v.published_at < v_before AND v.published_at >= v_since

    UNION ALL
    -- nutrition plan edits in the editor and their undos (an Adjust plan change is the next part)
    SELECT 'nr:' || r.id::text, r.captured_at, r.client_id, 'nutrition',
           CASE WHEN r.source = 'undo' THEN 'nutrition_revision:undo' ELSE 'nutrition_revision' END,
           CASE WHEN r.source = 'undo' THEN 'A nutrition change was undone' ELSE 'Edited in the plan editor' END,
           'person', r.actor_id, 'done', NULL, NULL::jsonb,
           '/admin/clients/' || r.client_id::text || '?tab=nutrition',
           'nutrition_plan_revisions', r.id::text
      FROM public.nutrition_plan_revisions r
     WHERE r.source IN ('coach', 'undo')
       AND (_client IS NULL OR r.client_id = _client)
       AND r.captured_at < v_before AND r.captured_at >= v_since

    UNION ALL
    -- Adjust plan: a Cleo proposal a person applied
    SELECT 'ne:' || e.id::text, e.applied_at, e.client_id, 'nutrition', 'nutrition_edit',
           left(e.instructions, 400),
           'cleo', e.applied_by, 'done', NULL, NULL::jsonb,
           '/admin/clients/' || e.client_id::text || '?tab=nutrition',
           'nutrition_plan_edits', e.id::text
      FROM public.nutrition_plan_edits e
     WHERE e.applied_at IS NOT NULL
       AND (_client IS NULL OR e.client_id = _client)
       AND e.applied_at < v_before AND e.applied_at >= v_since

    UNION ALL
    -- work, lifestyle and private context, field by field
    SELECT 'ctx:' || h.id::text, h.changed_at, h.client_id, 'profile', 'context',
           initcap(replace(h.field, '_', ' ')),
           CASE h.source WHEN 'client_reported' THEN 'client' WHEN 'ai_confirmed' THEN 'cleo' ELSE 'person' END,
           h.changed_by, 'done', NULL,
           jsonb_build_array(jsonb_build_object('label', initcap(replace(h.field, '_', ' ')), 'before', left(h.old_value, 300), 'after', left(h.new_value, 300), 'kind', 'changed')),
           '/admin/clients/' || h.client_id::text || '?tab=info',
           'client_context_history', h.id::text
      FROM public.client_context_history h
     WHERE (_client IS NULL OR h.client_id = _client)
       AND h.changed_at < v_before AND h.changed_at >= v_since

    UNION ALL
    -- the goal ledger's own record
    SELECT 'goal:' || g.id::text, g.at, g.client_id, 'goals', 'goal:' || g.action,
           left(coalesce(g.detail ->> 'title', g.detail ->> 'note', g.detail ->> 'reason'), 300),
           CASE g.actor WHEN 'cleo' THEN 'cleo' WHEN 'athlete' THEN 'client' WHEN 'system' THEN 'system' ELSE 'person' END,
           g.actor_id, 'done', NULL, NULL::jsonb,
           '/admin/clients/' || g.client_id::text || '?tab=goals-setup',
           'client_goal_events', g.id::text
      FROM public.client_goal_events g
     WHERE (_client IS NULL OR g.client_id = _client)
       AND g.at < v_before AND g.at >= v_since

    UNION ALL
    -- deactivations, deletions and their undos
    SELECT 'life:' || e.id::text, e.created_at, e.client_id, 'account', 'lifecycle:' || e.event,
           left(coalesce(e.details ->> 'reason', e.details ->> 'note'), 300),
           CASE WHEN e.actor_role = 'client' THEN 'client' WHEN e.actor_user_id IS NULL THEN 'system' ELSE 'person' END,
           e.actor_user_id, 'done', NULL, NULL::jsonb, NULL,
           'account_lifecycle_events', e.id::text
      FROM public.account_lifecycle_events e
     WHERE e.client_id IS NOT NULL
       AND (_client IS NULL OR e.client_id = _client)
       AND e.created_at < v_before AND e.created_at >= v_since

    UNION ALL
    -- workouts moved, one line per move however many workouts it took
    SELECT 'sched:' || s.batch_id::text, min(s.created_at), s.client_id, 'schedule', 'schedule',
           concat(count(*), CASE WHEN count(*) = 1 THEN ' workout' ELSE ' workouts' END, ' rescheduled',
                  CASE WHEN max(s.note) IS NOT NULL THEN ' · ' || max(s.note) ELSE '' END),
           CASE WHEN bool_or(s.changed_by_role IN ('client', 'member')) THEN 'client'
                WHEN bool_and(s.changed_by_role = 'system') THEN 'system' ELSE 'person' END,
           (array_agg(s.changed_by ORDER BY s.created_at))[1], 'done', NULL,
           (SELECT jsonb_agg(jsonb_build_object('label', 'Workout', 'before', x.previous_date::text, 'after', x.new_date::text, 'kind', 'changed'))
              FROM (SELECT s2.previous_date, s2.new_date FROM public.pl_schedule_audit s2 WHERE s2.batch_id = s.batch_id ORDER BY s2.previous_date NULLS LAST LIMIT 20) x),
           '/admin/clients/' || s.client_id::text || '?tab=training',
           'pl_schedule_audit', s.batch_id::text
      FROM public.pl_schedule_audit s
     WHERE (_client IS NULL OR s.client_id = _client)
       AND s.created_at < v_before AND s.created_at >= v_since
     GROUP BY s.batch_id, s.client_id

    UNION ALL
    -- coach notes (one Cleo added is already its action above)
    SELECT 'note:' || n.id::text, n.created_at, n.client_id, 'notes', 'note', left(n.title, 200),
           'person', n.author_id, CASE WHEN n.archived_at IS NOT NULL THEN 'undone' ELSE 'done' END, NULL, NULL::jsonb,
           '/admin/clients/' || n.client_id::text || '?tab=notes',
           'client_file_notes', n.id::text
      FROM public.client_file_notes n
     WHERE (_client IS NULL OR n.client_id = _client)
       AND n.created_at < v_before AND n.created_at >= v_since
       AND NOT EXISTS (SELECT 1 FROM public.cleo_actions a WHERE a.kind = 'add_client_note' AND a.undo ->> 'id' = n.id::text)

    UNION ALL
    -- Autopilot's updates that reached the client
    SELECT 'ap:' || d.id::text, d.published_at, d.client_id, 'other', 'autopilot', left(d.headline, 300),
           'automation', d.decided_by, 'done', NULL, NULL::jsonb, NULL,
           'autopilot_decisions', d.id::text
      FROM public.autopilot_decisions d
     WHERE d.published_at IS NOT NULL
       AND (_client IS NULL OR d.client_id = _client)
       AND d.published_at < v_before AND d.published_at >= v_since
  )
  SELECT ev.id, ev.at, ev.client_id, coalesce(c.preferred_name, c.full_name), ev.area, ev.kind, ev.detail, ev.via,
         ev.actor_id, p.full_name, ev.status, ev.verification, ev.changes, ev.link, ev.source, ev.record_id
    FROM ev
    LEFT JOIN public.clients c ON c.id = ev.client_id
    LEFT JOIN public.profiles p ON p.id = ev.actor_id
   WHERE ev.at IS NOT NULL
     AND (_areas IS NULL OR ev.area = ANY (_areas))
     AND (_via IS NULL OR ev.via = _via)
     AND (v_q IS NULL OR position(v_q IN lower(concat_ws(' ', ev.detail, ev.area, ev.kind, c.full_name, c.preferred_name, p.full_name, ev.changes::text))) > 0)
   ORDER BY ev.at DESC, ev.id
   LIMIT v_lim;
END
$$;

REVOKE ALL ON FUNCTION public.activity_feed(uuid, text, text[], text, timestamptz, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.activity_feed(uuid, text, text[], text, timestamptz, integer) TO authenticated, service_role;

COMMENT ON FUNCTION public.activity_feed(uuid, text, text[], text, timestamptz, integer) IS
  'One account''s history from the records that keep it (Cleo''s actions, program, cardio and nutrition versions, profile, goal, account and schedule changes, coach notes, Autopilot). The admin: any account or all of them (a year at a time); a coach: their own clients; nobody else.';
