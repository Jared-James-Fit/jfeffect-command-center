-- Keep version changes atomic, including a failed write or concurrent approval.
CREATE OR REPLACE FUNCTION public.competition_gameplan_save(
  _competition uuid,
  _plan jsonb,
  _source text,
  _status text,
  _actor uuid,
  _based_on uuid,
  _summary text,
  _check_version boolean,
  _expected uuid,
  _accept_suggestion uuid DEFAULT NULL
) RETURNS public.competition_gameplans
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  athlete uuid;
  previous public.competition_gameplans;
  active_id uuid;
  approved_id uuid;
  next_version integer;
  saved public.competition_gameplans;
BEGIN
  SELECT client_id INTO STRICT athlete
  FROM public.competitions WHERE id = _competition FOR UPDATE;

  SELECT * INTO previous FROM public.competition_gameplans
  WHERE competition_id = _competition AND status IN ('draft', 'approved')
  ORDER BY (status = 'draft') DESC, version DESC LIMIT 1;
  active_id := previous.id;

  SELECT id INTO approved_id FROM public.competition_gameplans
  WHERE competition_id = _competition AND status = 'approved';

  IF _check_version AND active_id IS DISTINCT FROM _expected THEN
    IF previous.plan = _plan AND previous.status = _status THEN RETURN previous; END IF;
    RAISE EXCEPTION 'The gameplan changed. Reload the current version before saving.';
  END IF;
  IF _status IN ('draft', 'approved') AND previous.plan = _plan AND previous.status = _status
     AND _accept_suggestion IS NULL AND (_based_on IS NULL OR _based_on = active_id) THEN
    RETURN previous;
  END IF;

  IF _accept_suggestion IS NOT NULL THEN
    UPDATE public.competition_gameplans SET status = 'accepted', decided_at = now(), decided_by = _actor
    WHERE competition_id = _competition AND id = _accept_suggestion AND status = 'suggested'
      AND approved_id IS NOT NULL AND based_on = approved_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'This suggestion needs the athlete to review the latest approved plan.'; END IF;
  END IF;

  IF _status = 'suggested' THEN
    IF _based_on IS DISTINCT FROM approved_id OR approved_id IS NULL THEN
      RAISE EXCEPTION 'The approved gameplan changed. Look at the current version.';
    END IF;
    UPDATE public.competition_gameplans SET status = 'declined', decided_at = now(),
      decision_note = 'Replaced by a newer suggestion'
    WHERE competition_id = _competition AND status = 'suggested';
  ELSIF _status IN ('draft', 'approved') THEN
    UPDATE public.competition_gameplans SET status = 'superseded'
    WHERE competition_id = _competition AND (status = 'draft' OR (_status = 'approved' AND status = 'approved'));
  ELSE
    RAISE EXCEPTION 'Invalid gameplan status';
  END IF;

  SELECT coalesce(max(version), 0) + 1 INTO next_version
  FROM public.competition_gameplans WHERE competition_id = _competition;
  INSERT INTO public.competition_gameplans
    (competition_id, client_id, version, source, status, based_on, plan, summary, created_by, approved_at, approved_by)
  VALUES (_competition, athlete, next_version, _source, _status, _based_on, _plan, left(_summary, 600), _actor,
    CASE WHEN _status = 'approved' THEN now() END, CASE WHEN _status = 'approved' THEN _actor END)
  RETURNING * INTO saved;
  RETURN saved;
END;
$$;

REVOKE ALL ON FUNCTION public.competition_gameplan_save(uuid, jsonb, text, text, uuid, uuid, text, boolean, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.competition_gameplan_save(uuid, jsonb, text, text, uuid, uuid, text, boolean, uuid, uuid) TO service_role;

CREATE UNIQUE INDEX IF NOT EXISTS documents_one_active_gameplan_pdf
  ON public.documents (linked_id)
  WHERE linked_kind = 'competition_gameplan' AND deleted_at IS NULL;

-- One optional native form, scoped to the competition by the existing assignment system.
INSERT INTO public.nf_forms
  (id, title, description, form_type, recurrence, active, archived, kind, visibility, button_label,
   requires_client_identity, category, is_template, allow_updates, settings)
VALUES
  ('c0a1e7e0-5a7e-4c0d-9f00-000000000701', 'Final Meet Preparation',
   'Tell your coach how the last few sessions felt and what you want from this meet. Share only new or changed information. You can fill this out in about two minutes.',
   'check_in', 'none', true, false, 'native', 'selected', 'Submit meet preparation', true,
   'Powerlifting & Competitions', false, true, '{"final_meet_prep":true}')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.nf_questions
  (id, form_id, order_index, question_type, label, help_text, required, options, validation, conditional_logic)
SELECT question_id::uuid, 'c0a1e7e0-5a7e-4c0d-9f00-000000000701', seq, 'long_text', label, help,
  false, '[]'::jsonb, jsonb_build_object('meet_prep', field), '{}'::jsonb
FROM (VALUES
  ('c0a1e7e0-5a7e-4c0d-9f00-000000000702', 0, 'readiness', 'How do squat, bench and deadlift feel?', 'Share confidence per lift and anything that changed during your taper, including pain, fatigue or an injury.'),
  ('c0a1e7e0-5a7e-4c0d-9f00-000000000703', 1, 'goals', 'What would make this a good meet?', 'Include a total, qualification, placing or record goal if you have one. You can also share preferred attempts in kg.'),
  ('c0a1e7e0-5a7e-4c0d-9f00-000000000704', 2, 'recent', 'Recent lifts your coach does not have', 'Optional. Use one lift per line and include weight, unit, reps and RPE if you know it. Example: Squat 150 kg x 1 @ 8.'),
  ('c0a1e7e0-5a7e-4c0d-9f00-000000000705', 3, 'logistics', 'Anything still to sort out?', 'Share changes to rack heights, equipment, travel, weigh-in, or how you would like to be coached.')
) AS q(question_id, seq, field, label, help)
ON CONFLICT (id) DO NOTHING;
