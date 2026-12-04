-- Coach finalization and athlete sharing are separate lifecycle events on the same version.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='competition_gameplans' AND column_name='shared_at') THEN
    ALTER TABLE public.competition_gameplans ADD COLUMN shared_at timestamptz;
    -- Previously every approved version was visible in the athlete's portal.
    UPDATE public.competition_gameplans SET shared_at = approved_at WHERE approved_at IS NOT NULL;
  END IF;
END;
$$;
ALTER TABLE public.competition_gameplans
  ADD COLUMN IF NOT EXISTS shared_by uuid,
  ADD COLUMN IF NOT EXISTS briefing_message_id uuid REFERENCES public.messages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS briefing_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS discussed_at timestamptz,
  ADD COLUMN IF NOT EXISTS discussed_by uuid;
CREATE INDEX IF NOT EXISTS competition_gameplans_shared_latest
  ON public.competition_gameplans(competition_id, shared_at DESC, version DESC) WHERE shared_at IS NOT NULL;

-- Freeze the approved snapshot before the private file is generated.
CREATE OR REPLACE FUNCTION public.competition_prepare_briefing(
  _competition uuid, _expected uuid, _actor uuid, _snapshot jsonb
) RETURNS TABLE (version_id uuid, version_number integer)
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
  meet public.competitions;
  final public.competition_gameplans;
BEGIN
  SELECT * INTO meet FROM public.competitions WHERE id=_competition FOR UPDATE;
  IF meet.id IS NULL OR meet.status <> 'upcoming' THEN RAISE EXCEPTION 'Open a current competition to share its briefing.'; END IF;
  SELECT * INTO final FROM public.competition_gameplans WHERE competition_id=meet.id AND status='approved';
  IF final.id IS NULL OR final.id IS DISTINCT FROM _expected THEN RAISE EXCEPTION 'The final gameplan changed. Reload it before sharing.'; END IF;
  IF (final.shared_at IS NOT NULL OR final.briefing_snapshot IS NOT NULL)
    AND final.briefing_snapshot IS DISTINCT FROM _snapshot THEN
    UPDATE public.competition_gameplans SET status='superseded' WHERE id=final.id;
    INSERT INTO public.competition_gameplans
      (competition_id,client_id,version,source,status,based_on,plan,summary,created_by,approved_at,approved_by,
       athlete_confirmed_at,athlete_confirmed_by,discussed_at,discussed_by)
    SELECT meet.id,meet.client_id,coalesce(max(g.version),0)+1,'coach','approved',final.id,final.plan,
      'Briefing details updated',_actor,now(),_actor,final.athlete_confirmed_at,final.athlete_confirmed_by,
      final.discussed_at,final.discussed_by
    FROM public.competition_gameplans g WHERE g.competition_id=meet.id RETURNING * INTO final;
  END IF;
  UPDATE public.competition_gameplans SET briefing_snapshot=_snapshot WHERE id=final.id;
  RETURN QUERY SELECT final.id, final.version;
END;
$$;
REVOKE ALL ON FUNCTION public.competition_prepare_briefing(uuid,uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.competition_prepare_briefing(uuid,uuid,uuid,jsonb) TO service_role;

-- The file visibility, athlete-facing pointer and original message commit together.
CREATE OR REPLACE FUNCTION public.competition_share_gameplan(
  _competition uuid, _expected uuid, _actor uuid, _snapshot jsonb, _change_summary text
) RETURNS TABLE (version_id uuid, version_number integer, posted_id uuid, delivered_at timestamptz)
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
  meet public.competitions;
  final public.competition_gameplans;
  pdf public.documents;
  client_user uuid;
  message_key uuid;
  link text;
BEGIN
  SELECT * INTO meet FROM public.competitions WHERE id=_competition FOR UPDATE;
  IF meet.id IS NULL OR meet.status <> 'upcoming' THEN RAISE EXCEPTION 'Open a current competition to share its briefing.'; END IF;
  SELECT * INTO final FROM public.competition_gameplans WHERE competition_id=meet.id AND status='approved';
  IF final.id IS DISTINCT FROM _expected OR final.briefing_snapshot IS DISTINCT FROM _snapshot THEN
    RAISE EXCEPTION 'The approved briefing changed. Share the latest version when it is ready.';
  END IF;
  SELECT * INTO pdf FROM public.documents WHERE linked_kind='competition_gameplan' AND linked_id=final.id
    AND client_id=meet.client_id AND deleted_at IS NULL AND mime='application/pdf' FOR UPDATE;
  IF pdf.id IS NULL THEN RAISE EXCEPTION 'The briefing PDF has to be saved before delivery.'; END IF;
  SELECT user_id INTO client_user FROM public.clients WHERE id=meet.client_id AND NOT archived;
  UPDATE public.documents SET visibility='client' WHERE id=pdf.id;
  INSERT INTO public.competition_resources (id,competition_id,client_id,kind,title,document_id,added_by)
    VALUES(pdf.id,meet.id,meet.client_id,'document',pdf.title,pdf.id,_actor) ON CONFLICT (id) DO NOTHING;
  IF final.shared_at IS NOT NULL AND (final.briefing_message_id IS NOT NULL OR client_user IS NULL) THEN
    RETURN QUERY SELECT final.id, final.version, NULL::uuid, final.shared_at;
    RETURN;
  END IF;
  link := 'https://jfeffect.com/portal/competition?meet=' || meet.id || '&briefing=' || final.id;
  IF client_user IS NOT NULL THEN
    INSERT INTO public.messages(client_id,sender_id,sender_role,body,message_type,read_by_admin_at,attachments)
    VALUES (meet.client_id,_actor,'admin',
      'Your Meet Day Briefing for ' || meet.name || ' is ready.'
        || CASE WHEN coalesce(btrim(_change_summary),'') <> '' THEN E'\n\n' || left(_change_summary,1300) ELSE '' END
        || E'\n\nOpen the gameplan and download the offline PDF: ' || link,
      'General',now(),'[]'::jsonb) RETURNING id INTO message_key;
    UPDATE public.conversation_state SET status='open' WHERE client_id=meet.client_id AND status='needs_response';
  END IF;
  UPDATE public.competition_gameplans SET shared_at=coalesce(final.shared_at,now()),shared_by=_actor,briefing_message_id=message_key,
    briefing_snapshot=_snapshot WHERE id=final.id RETURNING * INTO final;
  RETURN QUERY SELECT final.id, final.version, message_key, final.shared_at;
END;
$$;

REVOKE ALL ON FUNCTION public.competition_share_gameplan(uuid,uuid,uuid,jsonb,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.competition_share_gameplan(uuid,uuid,uuid,jsonb,text) TO service_role;

-- An athlete can propose changes to the latest shared strategy even while a private revision exists.
CREATE OR REPLACE FUNCTION public.competition_suggest_shared_gameplan(
  _competition uuid, _base uuid, _actor uuid, _plan jsonb, _summary text
) RETURNS public.competition_gameplans
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
  meet public.competitions;
  current_shared uuid;
  previous public.competition_gameplans;
  saved public.competition_gameplans;
BEGIN
  SELECT * INTO meet FROM public.competitions WHERE id=_competition AND status='upcoming' FOR UPDATE;
  IF meet.id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clients WHERE id=meet.client_id AND user_id=_actor) THEN
    RAISE EXCEPTION 'Only the athlete for an open competition can request a change.';
  END IF;
  SELECT id INTO current_shared FROM public.competition_gameplans WHERE competition_id=meet.id AND shared_at IS NOT NULL
    ORDER BY shared_at DESC,version DESC LIMIT 1;
  IF current_shared IS DISTINCT FROM _base THEN RAISE EXCEPTION 'Open the latest shared gameplan to request a change.'; END IF;
  SELECT * INTO previous FROM public.competition_gameplans WHERE competition_id=meet.id AND status='suggested' ORDER BY version DESC LIMIT 1;
  IF previous.based_on=_base AND previous.plan=_plan AND previous.summary IS NOT DISTINCT FROM _summary THEN RETURN previous; END IF;
  UPDATE public.competition_gameplans SET status='declined',decided_at=now(),decision_note='Replaced by an updated athlete request'
    WHERE competition_id=meet.id AND status='suggested';
  INSERT INTO public.competition_gameplans(competition_id,client_id,version,source,status,based_on,plan,summary,created_by)
    SELECT meet.id,meet.client_id,coalesce(max(g.version),0)+1,'athlete','suggested',_base,_plan,left(_summary,600),_actor
    FROM public.competition_gameplans g WHERE g.competition_id=meet.id RETURNING * INTO saved;
  RETURN saved;
END;
$$;

CREATE OR REPLACE FUNCTION public.competition_accept_shared_suggestion(
  _competition uuid, _expected uuid, _suggestion uuid, _actor uuid, _plan jsonb
) RETURNS public.competition_gameplans
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
  request public.competition_gameplans;
  saved public.competition_gameplans;
BEGIN
  PERFORM 1 FROM public.competitions WHERE id=_competition AND status='upcoming' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This competition is closed.'; END IF;
  SELECT * INTO request FROM public.competition_gameplans WHERE id=_suggestion AND competition_id=_competition
    AND status='suggested' FOR UPDATE;
  IF request.id IS NULL THEN RAISE EXCEPTION 'The athlete’s request changed. Review the latest request.'; END IF;
  SELECT * INTO saved FROM public.competition_gameplan_save(_competition,_plan,'coach','approved',_actor,
    request.id,request.summary,true,_expected);
  UPDATE public.competition_gameplans SET status='accepted',decided_at=now(),decided_by=_actor WHERE id=request.id;
  RETURN saved;
END;
$$;
REVOKE ALL ON FUNCTION public.competition_suggest_shared_gameplan(uuid,uuid,uuid,jsonb,text),
  public.competition_accept_shared_suggestion(uuid,uuid,uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.competition_suggest_shared_gameplan(uuid,uuid,uuid,jsonb,text),
  public.competition_accept_shared_suggestion(uuid,uuid,uuid,uuid,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.competition_remind_meet_review(_competition uuid, _actor uuid)
RETURNS uuid LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
  meet public.competitions;
  assignment public.nf_assignments;
  context jsonb;
  message_id uuid;
  originally_sent timestamptz;
  form_key constant uuid := 'c0a1e7e0-5a7e-4c0d-9f00-000000000711';
BEGIN
  SELECT * INTO meet FROM public.competitions WHERE id=_competition AND status='upcoming' FOR UPDATE;
  IF meet.id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clients WHERE id=meet.client_id AND user_id IS NOT NULL AND NOT archived) THEN
    RAISE EXCEPTION 'The athlete needs a login and an open competition.';
  END IF;
  SELECT * INTO assignment FROM public.nf_assignments WHERE form_id=form_key AND client_id=meet.client_id FOR UPDATE;
  context := assignment.settings->'prep_competitions'->meet.id::text;
  IF context->'strategy' IS NULL THEN RAISE EXCEPTION 'Send the gameplan review first.'; END IF;
  IF EXISTS (SELECT 1 FROM public.nf_submissions WHERE form_id=form_key AND client_id=meet.client_id
    AND competition_id=meet.id AND submitted_at IS NOT NULL) THEN RAISE EXCEPTION 'The athlete has already sent their review.'; END IF;
  SELECT created_at INTO originally_sent FROM public.messages WHERE id::text=context->>'message_id' AND client_id=meet.client_id;
  IF coalesce(originally_sent,(context->>'sent_at')::timestamptz) > now()-interval '24 hours'
    OR EXISTS (SELECT 1 FROM public.competition_events WHERE competition_id=meet.id
      AND action='meet_review_reminder' AND at > now()-interval '24 hours') THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.messages(client_id,sender_id,sender_role,body,message_type,read_by_admin_at,attachments)
  VALUES(meet.client_id,_actor,'admin','A reminder to review your gameplan for ' || meet.name
    || E'.\n\nhttps://jfeffect.com/portal/check-ins/' || form_key || '?competition=' || meet.id,
    'General',now(),'[]'::jsonb) RETURNING id INTO message_id;
  INSERT INTO public.competition_events(competition_id,client_id,actor_id,actor,action,detail)
    VALUES(meet.id,meet.client_id,_actor,'coach','meet_review_reminder',
      jsonb_build_object('message_id',message_id,'original_message_id',context->>'message_id'));
  RETURN message_id;
END;
$$;
REVOKE ALL ON FUNCTION public.competition_remind_meet_review(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.competition_remind_meet_review(uuid,uuid) TO service_role;

-- Keep the Meet Prep Review on the existing assignment, answer and submission.
UPDATE public.nf_forms SET title='Meet Prep Review',
  description='Review competition details and your coach’s strategy. Share changes or leave details for later.',
  button_label='Send review'
WHERE id='c0a1e7e0-5a7e-4c0d-9f00-000000000711';

CREATE OR REPLACE FUNCTION public.competition_save_meet_review(
  _competition uuid, _client uuid, _actor uuid, _answer jsonb, _summary text,
  _submit boolean, _needs_review boolean, _expected timestamptz, _can_complete_details boolean
) RETURNS TABLE (saved_submission uuid, submitted boolean, needs_review boolean)
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
  submission public.nf_submissions;
  context jsonb;
  previous jsonb;
  final_answer jsonb := _answer;
  was_submitted boolean;
  form_key constant uuid := 'c0a1e7e0-5a7e-4c0d-9f00-000000000711';
  question_key constant uuid := 'c0a1e7e0-5a7e-4c0d-9f00-000000000712';
BEGIN
  PERFORM 1 FROM public.competitions WHERE id=_competition AND client_id=_client AND status='upcoming' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This competition is closed.'; END IF;
  SELECT settings->'prep_competitions'->_competition::text INTO context FROM public.nf_assignments WHERE form_id=form_key AND client_id=_client;
  IF context->'strategy' IS NULL THEN RAISE EXCEPTION 'No review was shared for this competition.'; END IF;
  IF EXISTS (SELECT 1 FROM public.competition_gameplans WHERE competition_id=_competition AND status='approved'
    AND approved_at > coalesce((context->>'sent_at')::timestamptz,'-infinity'::timestamptz)) THEN
    RAISE EXCEPTION 'This review is closed. Request a change from the approved gameplan.';
  END IF;
  SELECT * INTO submission FROM public.nf_submissions WHERE form_id=form_key AND client_id=_client AND competition_id=_competition FOR UPDATE;
  IF submission.id IS NOT NULL AND submission.updated_at IS DISTINCT FROM _expected THEN
    RAISE EXCEPTION 'This review was updated. Reopen it to continue.';
  END IF;
  was_submitted := submission.submitted_at IS NOT NULL;
  IF was_submitted AND (NOT _can_complete_details OR NOT _submit OR submission.competition_review IS NOT NULL) THEN
    RETURN QUERY SELECT submission.id,false,false;
    RETURN;
  END IF;
  IF was_submitted THEN
    SELECT value_json INTO previous FROM public.nf_answers WHERE submission_id=submission.id AND question_id=question_key;
    IF final_answer = previous THEN RETURN QUERY SELECT submission.id,false,false; RETURN; END IF;
    INSERT INTO public.competition_events(competition_id,client_id,actor_id,actor,action,detail)
    VALUES(_competition,_client,_actor,'athlete','meet_review_revised',
      jsonb_build_object('submission_id',submission.id,'reviewed_version',context->'strategy'->>'versionId','previous',previous));
  END IF;
  IF submission.id IS NULL THEN
    INSERT INTO public.nf_submissions(form_id,client_id,competition_id,form_version_id,form_version_number)
    VALUES (form_key,_client,_competition,(context->>'version_id')::uuid,(context->>'version_number')::int)
    RETURNING * INTO submission;
  END IF;
  INSERT INTO public.nf_answers(submission_id,question_id,value_text,value_json)
    VALUES (submission.id,question_key,_summary,final_answer)
    ON CONFLICT (submission_id,question_id) DO UPDATE SET value_text=excluded.value_text,value_json=excluded.value_json;
  IF _submit THEN
    UPDATE public.nf_submissions SET status=CASE WHEN _needs_review THEN 'pending_review' ELSE 'reviewed' END,
      submitted_at=coalesce(submitted_at,now()),reviewed_at=CASE WHEN _needs_review THEN NULL ELSE clock_timestamp() END
    WHERE id=submission.id;
    IF NOT _needs_review THEN
      -- This is athlete feedback about the sent version, never a coach approval.
      UPDATE public.competition_gameplans SET athlete_confirmed_at=coalesce(athlete_confirmed_at,now()),
        athlete_confirmed_by=coalesce(athlete_confirmed_by,_actor)
      WHERE id::text=context->'strategy'->>'versionId' AND competition_id=_competition
        AND coalesce(final_answer->>'discuss','false') <> 'true'
        AND NOT EXISTS (SELECT 1 FROM jsonb_each(coalesce(final_answer->'choices','{}')) c WHERE c.value <> '{}');
    END IF;
  ELSE
    UPDATE public.nf_submissions SET updated_at=now() WHERE id=submission.id;
  END IF;
  RETURN QUERY SELECT submission.id,_submit,_submit AND _needs_review;
END;
$$;

-- Apply only the selected factual corrections from the immutable athlete answer.
CREATE OR REPLACE FUNCTION public.competition_review_meet_prep(
  _competition uuid, _submission uuid, _expected uuid, _shared uuid, _actor uuid,
  _plan jsonb, _note text, _response_at timestamptz, _accept text[]
) RETURNS TABLE (version_id uuid, approved boolean)
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
  meet public.competitions;
  response public.nf_submissions;
  response_details jsonb;
  entry text;
  value text;
  info jsonb;
  racks jsonb;
  v uuid;
  changed boolean;
BEGIN
  SELECT * INTO meet FROM public.competitions WHERE id=_competition FOR UPDATE;
  SELECT * INTO response FROM public.nf_submissions WHERE id=_submission AND competition_id=_competition
    AND client_id=meet.client_id AND form_id='c0a1e7e0-5a7e-4c0d-9f00-000000000711' FOR UPDATE;
  IF response.id IS NULL OR response.submitted_at IS NULL OR response.updated_at IS DISTINCT FROM _response_at THEN
    RAISE EXCEPTION 'The athlete’s response changed. Reopen it before confirming.';
  END IF;
  IF response.competition_review IS NOT NULL THEN
    RETURN QUERY SELECT (response.competition_review->>'final_version_id')::uuid,false;
    RETURN;
  END IF;
  SELECT value_json->'details' INTO response_details FROM public.nf_answers WHERE submission_id=response.id
    AND question_id='c0a1e7e0-5a7e-4c0d-9f00-000000000712';
  info := coalesce(meet.athlete_info,'{}');
  racks := coalesce(info->'racks','{}');
  FOREACH entry IN ARRAY coalesce(_accept, ARRAY[]::text[]) LOOP
    value := nullif(btrim(response_details->entry->>'value'),'');
    IF value IS NULL OR response_details->entry->>'state' <> 'provided' THEN
      RAISE EXCEPTION 'The athlete did not provide this detail.';
    END IF;
    CASE entry
      WHEN 'weight_class' THEN UPDATE public.competitions SET weight_class=left(value,20) WHERE id=meet.id;
      WHEN 'division' THEN UPDATE public.competitions SET division=left(value,80) WHERE id=meet.id;
      WHEN 'venue' THEN UPDATE public.competitions SET location=left(value,160) WHERE id=meet.id;
      WHEN 'session' THEN UPDATE public.competitions SET session_label=left(value,40) WHERE id=meet.id;
      WHEN 'weigh_in' THEN
        UPDATE public.competitions SET weigh_in_at=left(value::time::text,5), schedule=coalesce(schedule,'{}')
          || jsonb_build_object('verified',coalesce(schedule->'verified','{}') || '{"weigh_in_at":true}'::jsonb)
        WHERE id=meet.id;
      WHEN 'bodyweight' THEN
        IF value::numeric < 25 OR value::numeric > 350 THEN RAISE EXCEPTION 'Enter bodyweight in kilograms.'; END IF;
        info := info || jsonb_build_object('bodyweightKg',value::numeric,'bodyweightOn',current_date);
      WHEN 'rack_squat' THEN racks := racks || jsonb_build_object('squat',coalesce(racks->'squat','{}') || jsonb_build_object('height',left(value,40)));
      WHEN 'rack_bench' THEN racks := racks || jsonb_build_object('bench',coalesce(racks->'bench','{}') || jsonb_build_object('height',left(value,40)));
      WHEN 'warmups' THEN
        IF value NOT IN ('fewer','standard','more') THEN RAISE EXCEPTION 'Choose a warm-up preference.'; END IF;
        info := info || jsonb_build_object('warmupStyle',value);
      ELSE RAISE EXCEPTION 'This response is an informational note.';
    END CASE;
  END LOOP;
  IF racks <> coalesce(info->'racks','{}') THEN info := info || jsonb_build_object('racks',racks); END IF;
  IF info IS DISTINCT FROM coalesce(meet.athlete_info,'{}') THEN
    UPDATE public.competitions SET athlete_info=info,athlete_info_at=now() WHERE id=meet.id;
  END IF;
  SELECT r.version_id,r.approved INTO v,changed
    FROM public.competition_review_attempt_confirmation(_competition,_submission,_expected,_shared,_actor,_plan,_note) r;
  IF cardinality(_accept)>0 THEN
    UPDATE public.nf_submissions SET competition_review=competition_review || jsonb_build_object('accepted_details',_accept)
    WHERE id=_submission;
  END IF;
  RETURN QUERY SELECT v,changed;
END;
$$;
REVOKE ALL ON FUNCTION public.competition_save_meet_review(uuid,uuid,uuid,jsonb,text,boolean,boolean,timestamptz,boolean),
  public.competition_review_meet_prep(uuid,uuid,uuid,uuid,uuid,jsonb,text,timestamptz,text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.competition_save_meet_review(uuid,uuid,uuid,jsonb,text,boolean,boolean,timestamptz,boolean),
  public.competition_review_meet_prep(uuid,uuid,uuid,uuid,uuid,jsonb,text,timestamptz,text[]) TO service_role;

-- A live session keeps the strategy chosen at its start until a coach switches it.
ALTER TABLE public.competitions ADD COLUMN IF NOT EXISTS execution_plan_id uuid REFERENCES public.competition_gameplans(id) ON DELETE SET NULL;
CREATE OR REPLACE FUNCTION public.competition_set_execution_plan(
  _competition uuid, _actor uuid, _version uuid, _start boolean DEFAULT false
) RETURNS bigint
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
  meet public.competitions;
  selected uuid;
  event_id bigint;
BEGIN
  SELECT * INTO meet FROM public.competitions WHERE id=_competition AND status='upcoming' FOR UPDATE;
  IF meet.id IS NULL THEN RAISE EXCEPTION 'Reopen this meet to change its execution strategy.'; END IF;
  IF _start AND meet.execution_plan_id IS NOT NULL THEN
    selected := meet.execution_plan_id;
  ELSIF _version IS NOT NULL THEN
    SELECT id INTO selected FROM public.competition_gameplans WHERE id=_version AND competition_id=meet.id
      AND status IN ('approved','draft');
    IF selected IS NULL THEN RAISE EXCEPTION 'Reload to choose an available strategy for this meet.'; END IF;
  ELSE
    SELECT id INTO selected FROM public.competition_gameplans WHERE competition_id=meet.id AND status='approved';
  END IF;
  IF selected IS DISTINCT FROM meet.execution_plan_id THEN
    UPDATE public.competitions SET execution_plan_id=selected WHERE id=meet.id;
    INSERT INTO public.competition_events (competition_id,client_id,actor_id,actor,action,detail)
    VALUES(meet.id,meet.client_id,_actor,'coach','meet_strategy_selected',jsonb_build_object('version_id',selected));
  END IF;
  IF _start THEN
    SELECT public.competition_meet_execution(_competition,_actor,'start','{}'::jsonb) INTO event_id;
  END IF;
  RETURN event_id;
END;
$$;
REVOKE ALL ON FUNCTION public.competition_set_execution_plan(uuid,uuid,uuid,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.competition_set_execution_plan(uuid,uuid,uuid,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.competition_request_review_details(
  _competition uuid, _submission uuid, _actor uuid, _expected timestamptz, _fields text[]
) RETURNS uuid
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
  meet public.competitions;
  response public.nf_submissions;
  form_key constant uuid := 'c0a1e7e0-5a7e-4c0d-9f00-000000000711';
  posted uuid;
  digest text := md5(array_to_string(_fields,'|'));
BEGIN
  SELECT * INTO meet FROM public.competitions WHERE id=_competition AND status='upcoming' FOR UPDATE;
  IF meet.id IS NULL OR cardinality(_fields)=0 THEN RAISE EXCEPTION 'No open review details to request.'; END IF;
  SELECT * INTO response FROM public.nf_submissions WHERE id=_submission AND client_id=meet.client_id
    AND competition_id=meet.id AND form_id=form_key;
  IF response.id IS NULL OR response.submitted_at IS NULL OR response.updated_at IS DISTINCT FROM _expected OR response.competition_review IS NOT NULL THEN
    RAISE EXCEPTION 'Open the current response to request the remaining details.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.competition_events WHERE competition_id=meet.id AND action='meet_review_details_requested'
    AND detail->>'digest'=digest AND detail->>'submission_id'=_submission::text) THEN RETURN NULL; END IF;
  INSERT INTO public.messages(client_id,sender_id,sender_role,body,message_type,read_by_admin_at,attachments)
  VALUES(meet.client_id,_actor,'admin','When you have the details for '||meet.name||', please confirm '||array_to_string(_fields,', ')||'.',
    'Form',now(),jsonb_build_array(jsonb_build_object('kind','form_request','type','link','form_id',form_key,
      'competition_id',meet.id,'competition_name',meet.name,'competition_date',meet.meet_date,
      'assignment_client_ids',jsonb_build_array(meet.client_id),'request_title','Remaining meet details',
      'url','/portal/check-ins/'||form_key||'?competition='||meet.id))) RETURNING id INTO posted;
  INSERT INTO public.competition_events(competition_id,client_id,actor_id,actor,action,detail)
    VALUES (meet.id,meet.client_id,_actor,'coach','meet_review_details_requested',
      jsonb_build_object('digest',digest,'message_id',posted,'submission_id',_submission));
  RETURN posted;
END;
$$;
REVOKE ALL ON FUNCTION public.competition_request_review_details(uuid,uuid,uuid,timestamptz,text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.competition_request_review_details(uuid,uuid,uuid,timestamptz,text[]) TO service_role;

-- Backfill only explicit competition references on original form messages.
-- Name-only matches stay in their original form and thread for later review.
WITH scoped as (
  SELECT DISTINCT ON (a.id,c.id) a.id AS assignment_id,c.id AS competition_id,m.id AS message_id,
    m.created_at,c.name,c.meet_date,c.weight_class
  FROM public.messages m
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(m.attachments)='array' THEN m.attachments ELSE '[]'::jsonb END
  ) attachment
  JOIN public.competitions c ON c.id::text=attachment->>'competition_id' AND c.client_id=m.client_id
  JOIN public.nf_assignments a ON a.client_id=m.client_id AND a.form_id::text=attachment->>'form_id'
  WHERE NOT m.is_internal_note AND attachment->>'kind'='form_request'
    AND a.form_id <> 'c0a1e7e0-5a7e-4c0d-9f00-000000000711'
    AND NOT coalesce(a.settings->'prep_competitions','{}') ? c.id::text
    AND (a.settings->>'competition_id') IS DISTINCT FROM c.id::text
  ORDER BY a.id,c.id,m.created_at,m.id
), additions as (
  SELECT assignment_id,jsonb_object_agg(competition_id::text,jsonb_build_object(
    'name',name,'date',meet_date,'weight_class',weight_class,'message_id',message_id,'sent_at',created_at
  )) AS contexts
  FROM scoped GROUP BY assignment_id
)
UPDATE public.nf_assignments a
SET settings=coalesce(a.settings,'{}') || jsonb_build_object('prep_competitions',coalesce(a.settings->'prep_competitions','{}') || x.contexts)
FROM additions x WHERE a.id=x.assignment_id;
