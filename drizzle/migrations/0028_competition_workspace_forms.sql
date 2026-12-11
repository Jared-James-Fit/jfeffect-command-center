-- Use the native form, assignment and submission records for competition work.
ALTER TABLE public.nf_submissions ADD COLUMN IF NOT EXISTS competition_review jsonb;
ALTER TABLE public.competition_gameplans ADD COLUMN IF NOT EXISTS history_cursor jsonb;

INSERT INTO public.nf_forms
  (id, title, description, form_type, recurrence, active, archived, kind, visibility,
   button_label, requires_client_identity, category, is_template, allow_updates, settings)
VALUES
  ('c0a1e7e0-5a7e-4c0d-9f00-000000000711', 'Final Attempt Confirmation',
   'Review the proposed attempts and share any changes with your coach.',
   'check_in', 'none', true, false, 'native', 'selected',
   'Submit recommendations', true, 'Powerlifting & Competitions', true, false,
   '{"attempt_confirmation":true}')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.nf_questions
  (id, form_id, order_index, question_type, label, required, options, validation, conditional_logic)
VALUES
  ('c0a1e7e0-5a7e-4c0d-9f00-000000000712', 'c0a1e7e0-5a7e-4c0d-9f00-000000000711',
    0, 'long_text', 'Attempt recommendations', true, '[]', '{"attempt_confirmation":true}', '{}')
ON CONFLICT (id) DO NOTHING;

-- Link a legacy one-off only when the athlete, exact name and date resolve to
-- one meet and the assignment contains no other meet. Leave all other evidence intact.
WITH matching AS (
  SELECT a.id, a.client_id, a.form_id, (array_agg(c.id))[1] AS competition_id
  FROM public.nf_assignments a
  JOIN public.nf_forms f ON f.id = a.form_id
  JOIN public.competitions c ON c.client_id = a.client_id
    AND lower(btrim(c.name)) = lower(btrim(a.settings->'meet'->>'name'))
    AND c.meet_date::text = a.settings->'meet'->>'date'
  WHERE f.recurrence = 'none'
    AND (f.settings @> '{"lift_request":true}' OR f.settings @> '{"final_meet_prep":true}'
      OR f.form_type = 'meet_checklist')
    AND a.settings->>'competition_id' IS NULL
    AND coalesce(a.settings->'prep_competitions', '{}') = '{}'
  GROUP BY a.id, a.client_id, a.form_id HAVING count(*) = 1
), deliveries AS (
  -- Legacy requests can lack a meet ID. Keep the original only when one
  -- outbound card for this form matches the assignment's send time.
  SELECT m.id, m.competition_id, a.last_sent_at,
    CASE WHEN count(msg.id) = 1 THEN (array_agg(msg.id))[1] END AS message_id,
    CASE WHEN count(msg.id) = 1 THEN min(msg.created_at) END AS message_sent_at
  FROM matching m
  JOIN public.nf_assignments a ON a.id = m.id
  LEFT JOIN public.messages msg ON msg.client_id = m.client_id
    AND msg.sender_role = 'admin' AND NOT msg.is_internal_note
    AND msg.created_at BETWEEN a.last_sent_at - interval '5 seconds' AND a.last_sent_at + interval '5 seconds'
    AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(msg.attachments) = 'array' THEN msg.attachments ELSE '[]'::jsonb END
      ) attachment
      WHERE attachment->>'kind' = 'form_request' AND attachment->>'form_id' = m.form_id::text
        AND (attachment->>'competition_id' IS NULL OR attachment->>'competition_id' = m.competition_id::text)
    )
  GROUP BY m.id, m.competition_id, a.last_sent_at
)
UPDATE public.nf_assignments a
SET settings = a.settings || jsonb_build_object('competition_id', d.competition_id,
  'prep_competitions', jsonb_build_object(d.competition_id::text, a.settings->'meet' ||
    jsonb_strip_nulls(jsonb_build_object('message_id', d.message_id, 'sent_at', coalesce(d.message_sent_at, d.last_sent_at)))))
FROM deliveries d WHERE a.id = d.id;

WITH candidates AS (
  SELECT s.id, a.settings->>'competition_id' AS competition_id,
    count(*) OVER (PARTITION BY s.client_id, s.form_id) AS copies
  FROM public.nf_submissions s
  JOIN public.nf_assignments a USING (form_id, client_id)
  JOIN public.competitions c ON c.id::text = a.settings->>'competition_id' AND c.client_id = a.client_id
  WHERE s.competition_id IS NULL AND s.period_start IS NULL
    AND a.last_sent_at IS NOT NULL AND s.created_at >= a.last_sent_at
    AND jsonb_typeof(a.settings->'prep_competitions') = 'object'
    AND (SELECT count(*) FROM jsonb_object_keys(a.settings->'prep_competitions')) = 1
    AND a.settings->'prep_competitions' ? c.id::text
    AND NOT EXISTS (SELECT 1 FROM public.nf_submissions linked
      WHERE linked.client_id = s.client_id AND linked.form_id = s.form_id AND linked.competition_id IS NOT NULL)
)
UPDATE public.nf_submissions s SET competition_id = x.competition_id::uuid
FROM candidates x WHERE s.id = x.id AND x.copies = 1;

CREATE OR REPLACE FUNCTION public.competition_send_native_form(
  _competition uuid, _client uuid, _form uuid, _actor uuid, _meet jsonb,
  _reminders boolean, _strategy jsonb, _chat_note text DEFAULT NULL
) RETURNS TABLE (sent boolean, message_id uuid)
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  assignment public.nf_assignments;
  form_row public.nf_forms;
  form_version public.nf_form_versions;
  question_snapshot jsonb;
  next_context jsonb;
  plan_id uuid;
  posted uuid;
BEGIN
  PERFORM 1 FROM public.competitions WHERE id = _competition AND client_id = _client AND status = 'upcoming' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose an open competition for this athlete.'; END IF;
  SELECT * INTO STRICT form_row FROM public.nf_forms WHERE id = _form FOR UPDATE;
  IF form_row.archived OR form_row.kind <> 'native' OR form_row.recurrence <> 'none'
    OR form_row.visibility <> 'selected' THEN
    RAISE EXCEPTION 'Choose a one-off native form with selected access.';
  END IF;
  SELECT * INTO assignment FROM public.nf_assignments WHERE form_id = _form AND client_id = _client FOR UPDATE;
  IF assignment.settings->'prep_competitions' ? _competition::text
    OR assignment.settings->>'competition_id' = _competition::text THEN
    RETURN QUERY SELECT false, NULL::uuid;
    RETURN;
  END IF;

  IF _form = 'c0a1e7e0-5a7e-4c0d-9f00-000000000711' THEN
    SELECT id INTO plan_id FROM public.competition_gameplans
      WHERE competition_id = _competition AND status IN ('draft','approved')
      ORDER BY (status = 'draft') DESC, version DESC LIMIT 1;
    IF plan_id IS NULL OR plan_id::text IS DISTINCT FROM _strategy->>'versionId' THEN
      RAISE EXCEPTION 'The gameplan changed. Reload before sharing it.';
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.order_index, q.id), '[]')
    INTO question_snapshot FROM public.nf_questions q WHERE q.form_id = _form AND q.archived_at IS NULL;
  SELECT * INTO form_version FROM public.nf_form_versions WHERE form_id = _form ORDER BY version_number DESC LIMIT 1;
  IF form_version.id IS NULL OR form_version.questions_snapshot <> question_snapshot
    OR (form_version.form_snapshot - ARRAY['version','updated_at','active'])
      IS DISTINCT FROM (to_jsonb(form_row) - ARRAY['version','updated_at','active']) THEN
    INSERT INTO public.nf_form_versions (form_id, version_number, form_snapshot, questions_snapshot, change_reason, created_by)
      VALUES (_form, coalesce(form_version.version_number, 0) + 1, to_jsonb(form_row), question_snapshot, 'Competition assignment', _actor)
      RETURNING * INTO form_version;
    UPDATE public.nf_forms SET version = form_version.version_number WHERE id = _form;
  END IF;
  UPDATE public.nf_forms SET active = true WHERE id = _form AND NOT active;

  next_context := _meet || jsonb_build_object('sent_at', now(), 'version_id', form_version.id,
    'version_number', form_version.version_number, 'allow_updates', form_row.allow_updates);
  IF _strategy IS NOT NULL THEN next_context := next_context || jsonb_build_object('strategy', _strategy); END IF;
  IF _chat_note IS NOT NULL THEN
    INSERT INTO public.messages (client_id, sender_id, sender_role, body, message_type, read_by_admin_at, attachments)
    VALUES (_client, _actor, 'admin', coalesce(nullif(btrim(_chat_note), ''), 'Shared a form: ' || form_row.title), 'Form', now(),
      jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'kind', 'form_request', 'type', 'link', 'url', '/portal/check-ins/' || _form || '?competition=' || _competition,
        'form_id', _form, 'assignment_client_ids', jsonb_build_array(_client), 'competition_id', _competition,
        'competition_name', _meet->>'name', 'competition_date', _meet->>'date',
        'request_title', form_row.title, 'request_note', nullif(btrim(_chat_note), '')
      )))) RETURNING id INTO posted;
    next_context := next_context || jsonb_build_object('message_id', posted);
    UPDATE public.conversation_state SET status = 'open' WHERE client_id = _client AND status = 'needs_response';
  END IF;
  INSERT INTO public.nf_assignments (form_id, client_id, last_sent_by, last_sent_at, settings)
  VALUES (_form, _client, _actor, now(), jsonb_strip_nulls(jsonb_build_object(
    'competition_id', _competition, 'meet', _meet, 'reminders', _reminders,
    'new_copy_since', CASE WHEN form_row.allow_updates AND assignment.id IS NOT NULL THEN now() END,
    'prep_competitions', jsonb_build_object(_competition::text, next_context))))
  ON CONFLICT (form_id, client_id) DO UPDATE SET
    last_sent_by = excluded.last_sent_by, last_sent_at = excluded.last_sent_at,
    settings = coalesce(nf_assignments.settings, '{}') || (excluded.settings - 'prep_competitions')
      || jsonb_build_object('prep_competitions',
        CASE WHEN nf_assignments.settings->>'competition_id' IS NOT NULL
               AND NOT coalesce(nf_assignments.settings->'prep_competitions', '{}') ? (nf_assignments.settings->>'competition_id')
          THEN jsonb_build_object(nf_assignments.settings->>'competition_id', nf_assignments.settings->'meet')
          ELSE '{}'::jsonb END
        || coalesce(nf_assignments.settings->'prep_competitions', '{}') || (excluded.settings->'prep_competitions'));
  RETURN QUERY SELECT true, posted;
END;
$$;

CREATE OR REPLACE FUNCTION public.competition_submit_attempt_confirmation(
  _competition uuid, _client uuid, _answer jsonb, _summary text
) RETURNS TABLE (saved_submission uuid, submitted boolean)
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  submission public.nf_submissions;
  context jsonb;
  form_id_value constant uuid := 'c0a1e7e0-5a7e-4c0d-9f00-000000000711';
BEGIN
  PERFORM 1 FROM public.competitions WHERE id = _competition AND client_id = _client AND status = 'upcoming' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This competition is closed.'; END IF;
  SELECT settings->'prep_competitions'->_competition::text INTO context
    FROM public.nf_assignments WHERE form_id = form_id_value AND client_id = _client;
  IF context->'strategy' IS NULL THEN RAISE EXCEPTION 'No strategy was shared for this competition.'; END IF;
  SELECT * INTO submission FROM public.nf_submissions WHERE form_id = form_id_value
    AND client_id = _client AND competition_id = _competition FOR UPDATE;
  IF submission.submitted_at IS NOT NULL THEN
    RETURN QUERY SELECT submission.id, false;
    RETURN;
  END IF;
  IF submission.id IS NULL THEN
    INSERT INTO public.nf_submissions (form_id, client_id, competition_id, form_version_id, form_version_number)
    VALUES (form_id_value, _client, _competition, (context->>'version_id')::uuid, (context->>'version_number')::integer)
    RETURNING * INTO submission;
  END IF;
  INSERT INTO public.nf_answers (submission_id, question_id, value_text, value_json)
    VALUES (submission.id, 'c0a1e7e0-5a7e-4c0d-9f00-000000000712', _summary, _answer)
    ON CONFLICT (submission_id, question_id) DO UPDATE SET value_text = excluded.value_text, value_json = excluded.value_json;
  UPDATE public.nf_submissions SET status = 'pending_review', submitted_at = now() WHERE id = submission.id;
  RETURN QUERY SELECT submission.id, true;
END;
$$;

CREATE OR REPLACE FUNCTION public.competition_review_attempt_confirmation(
  _competition uuid, _submission uuid, _expected uuid, _shared uuid, _actor uuid, _plan jsonb, _note text
) RETURNS TABLE (version_id uuid, approved boolean)
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  athlete uuid;
  submission public.nf_submissions;
  working public.competition_gameplans;
  official public.competition_gameplans;
  final_version uuid;
  changed boolean;
BEGIN
  SELECT client_id INTO athlete FROM public.competitions WHERE id = _competition AND status = 'upcoming' FOR UPDATE;
  IF athlete IS NULL THEN RAISE EXCEPTION 'This competition is closed.'; END IF;
  SELECT * INTO submission FROM public.nf_submissions WHERE id = _submission AND competition_id = _competition
    AND client_id = athlete AND form_id = 'c0a1e7e0-5a7e-4c0d-9f00-000000000711' FOR UPDATE;
  IF submission.submitted_at IS NULL THEN RAISE EXCEPTION 'The athlete has not submitted this form.'; END IF;
  IF submission.competition_review IS NOT NULL THEN
    RETURN QUERY SELECT (submission.competition_review->>'final_version_id')::uuid, false;
    RETURN;
  END IF;
  SELECT * INTO working FROM public.competition_gameplans WHERE competition_id = _competition AND status IN ('draft','approved')
    ORDER BY (status = 'draft') DESC, version DESC LIMIT 1;
  IF working.id IS DISTINCT FROM _expected THEN RAISE EXCEPTION 'The gameplan changed. Reload before confirming.'; END IF;
  SELECT * INTO official FROM public.competition_gameplans WHERE competition_id = _competition AND status = 'approved';
  changed := working.status = 'draft' OR official.id IS NULL OR official.plan <> _plan;
  IF changed THEN
    SELECT id INTO final_version FROM public.competition_gameplan_save(_competition, _plan, 'coach', 'approved',
      _actor, working.id, 'Final attempt confirmation reviewed', true, _expected, NULL);
  ELSE
    final_version := official.id;
  END IF;
  UPDATE public.nf_submissions SET status = 'reviewed', reviewed_at = now(), reviewed_by = _actor,
    competition_review = jsonb_build_object('shared_version_id', _shared, 'base_version_id', _expected,
      'final_version_id', final_version, 'note', nullif(btrim(_note), ''))
  WHERE id = _submission;
  RETURN QUERY SELECT final_version, changed;
END;
$$;

-- Final recommendations are submitted and reviewed through the validated endpoints.
CREATE OR REPLACE FUNCTION public.guard_attempt_confirmation()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  protected_form constant uuid := 'c0a1e7e0-5a7e-4c0d-9f00-000000000711';
  protected_row boolean;
BEGIN
  IF current_user IN ('authenticated','anon') THEN
    IF TG_TABLE_NAME = 'nf_answers' THEN
      SELECT EXISTS (SELECT 1 FROM public.nf_submissions
        WHERE id IN (new.submission_id, old.submission_id) AND form_id = protected_form)
      INTO protected_row;
    ELSE
      protected_row := protected_form IN (new.form_id, old.form_id);
    END IF;
    IF protected_row THEN
      RAISE EXCEPTION 'Open Final Attempt Confirmation to submit or review it.';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN old; END IF;
  RETURN new;
END;
$$;
DROP TRIGGER IF EXISTS guard_attempt_confirmation_submission ON public.nf_submissions;
CREATE TRIGGER guard_attempt_confirmation_submission BEFORE INSERT OR UPDATE OR DELETE ON public.nf_submissions
  FOR EACH ROW EXECUTE FUNCTION public.guard_attempt_confirmation();
DROP TRIGGER IF EXISTS guard_attempt_confirmation_answer ON public.nf_answers;
CREATE TRIGGER guard_attempt_confirmation_answer BEFORE INSERT OR UPDATE OR DELETE ON public.nf_answers
  FOR EACH ROW EXECUTE FUNCTION public.guard_attempt_confirmation();

REVOKE ALL ON FUNCTION public.competition_send_native_form(uuid,uuid,uuid,uuid,jsonb,boolean,jsonb,text),
  public.competition_submit_attempt_confirmation(uuid,uuid,jsonb,text),
  public.competition_review_attempt_confirmation(uuid,uuid,uuid,uuid,uuid,jsonb,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.competition_send_native_form(uuid,uuid,uuid,uuid,jsonb,boolean,jsonb,text),
  public.competition_submit_attempt_confirmation(uuid,uuid,jsonb,text),
  public.competition_review_attempt_confirmation(uuid,uuid,uuid,uuid,uuid,jsonb,text) TO service_role;

CREATE OR REPLACE FUNCTION public.competition_gameplan_history(
  _competition uuid, _expected uuid, _actor uuid, _action text, _target uuid
) RETURNS public.competition_gameplans
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  current_row public.competition_gameplans;
  logical_row public.competition_gameplans;
  target_row public.competition_gameplans;
  saved public.competition_gameplans;
  redo jsonb;
  target_id uuid;
  next_status text;
BEGIN
  PERFORM 1 FROM public.competitions WHERE id = _competition AND status = 'upcoming' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reopen this competition to change its gameplan.'; END IF;
  SELECT * INTO current_row FROM public.competition_gameplans WHERE competition_id = _competition
    AND status IN ('draft','approved') ORDER BY (status = 'draft') DESC, version DESC LIMIT 1;
  IF current_row.id IS NULL OR current_row.id IS DISTINCT FROM _expected THEN
    RAISE EXCEPTION 'The gameplan changed. Reopen Versions before making a change.';
  END IF;
  SELECT * INTO logical_row FROM public.competition_gameplans WHERE competition_id = _competition
    AND id = coalesce((current_row.history_cursor->>'target')::uuid, current_row.id);
  redo := coalesce(current_row.history_cursor->'redo', '[]');
  next_status := current_row.status;
  IF _action = 'undo' THEN
    target_id := logical_row.based_on;
    redo := jsonb_build_array(logical_row.id) || redo;
  ELSIF _action = 'redo' THEN
    target_id := (redo->>0)::uuid;
    redo := redo - 0;
  ELSIF _action = 'restore' THEN
    target_id := _target;
    redo := '[]';
    next_status := 'draft';
  ELSE
    RAISE EXCEPTION 'Invalid history action';
  END IF;
  SELECT * INTO target_row FROM public.competition_gameplans WHERE competition_id = _competition AND id = target_id;
  IF target_row.id IS NULL THEN RAISE EXCEPTION 'No gameplan version is available for this action.'; END IF;
  SELECT * INTO saved FROM public.competition_gameplan_save(_competition, target_row.plan, 'coach', next_status,
    _actor, CASE WHEN _action = 'restore' THEN current_row.id ELSE target_row.id END,
    initcap(_action) || ' · Version ' || target_row.version, true, current_row.id, NULL);
  IF saved.id = current_row.id THEN RAISE EXCEPTION 'This is already the current gameplan.'; END IF;
  IF _action <> 'restore' THEN
    UPDATE public.competition_gameplans SET history_cursor = jsonb_build_object('target', target_row.id, 'redo', redo)
      WHERE id = saved.id RETURNING * INTO saved;
  END IF;
  RETURN saved;
END;
$$;
REVOKE ALL ON FUNCTION public.competition_gameplan_history(uuid,uuid,uuid,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.competition_gameplan_history(uuid,uuid,uuid,text,uuid) TO service_role;

-- Keep completed meet evidence attached even if ordinary form access is edited.
CREATE OR REPLACE FUNCTION public.preserve_competition_form_assignment()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  meets jsonb := coalesce(old.settings->'prep_competitions', '{}') - 'general';
BEGIN
  IF old.settings->>'competition_id' IS NOT NULL
    AND NOT meets ? (old.settings->>'competition_id') THEN
    meets := meets || jsonb_build_object(old.settings->>'competition_id', old.settings->'meet');
  END IF;
  IF meets = '{}' THEN
    IF TG_OP = 'DELETE' THEN RETURN old; END IF;
    RETURN new;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'This form has competition history. Keep the assignment and archive the template when appropriate.';
  END IF;
  IF (new.client_id, new.form_id) IS DISTINCT FROM (old.client_id, old.form_id) THEN
    RAISE EXCEPTION 'A competition assignment cannot be moved to another athlete or form.';
  END IF;
  new.settings := coalesce(new.settings, '{}') || jsonb_build_object('prep_competitions',
    coalesce(new.settings->'prep_competitions', '{}') || meets);
  RETURN new;
END;
$$;
DROP TRIGGER IF EXISTS preserve_competition_form_assignment ON public.nf_assignments;
CREATE TRIGGER preserve_competition_form_assignment BEFORE UPDATE OR DELETE ON public.nf_assignments
  FOR EACH ROW EXECUTE FUNCTION public.preserve_competition_form_assignment();
