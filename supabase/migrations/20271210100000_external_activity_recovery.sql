SET lock_timeout = '3s';

CREATE TABLE public.external_activities (
  id uuid PRIMARY KEY,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  activity text NOT NULL CHECK (length(btrim(activity)) BETWEEN 1 AND 80),
  activity_type text NOT NULL CHECK (activity_type IN ('soccer','running','hiking','walking','cycling','swimming','court','work','other')),
  performed_on date NOT NULL,
  performed_at timestamptz NOT NULL,
  minutes smallint NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
  intensity text CHECK (intensity IN ('easy','moderate','hard')),
  perceived_fatigue text CHECK (perceived_fatigue IN ('low','medium','high')),
  areas text[] CHECK (cardinality(areas) <= 16 AND areas <@ ARRAY['Quads','Hamstrings','Glutes','Adductors','Calves','Chest','Lats','Upper back','Erectors','Front delts','Side delts','Rear delts','Biceps','Triceps','Forearms','Abs']),
  revision uuid NOT NULL,
  deleted_at timestamptz,
  UNIQUE (client_id, id)
);
CREATE INDEX external_activities_client_day
  ON public.external_activities (client_id, performed_on DESC, id) WHERE deleted_at IS NULL;
ALTER TABLE public.external_activities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.external_activities FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.external_activities TO authenticated;
GRANT ALL ON public.external_activities TO service_role;
CREATE POLICY "Read permitted external activities" ON public.external_activities FOR SELECT TO authenticated USING (
  deleted_at IS NULL AND (
    client_id IN (SELECT id FROM public.clients WHERE user_id = (SELECT auth.uid()))
    OR (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
    OR client_id IN (SELECT public.coached_client_ids())
    OR client_id = (SELECT public.linked_client_id())
  )
);

ALTER TABLE public.pain_reports
  ADD COLUMN activity_id uuid,
  ADD COLUMN standalone_id uuid,
  ADD CONSTRAINT pain_reports_activity_owner FOREIGN KEY (client_id, activity_id)
    REFERENCES public.external_activities(client_id, id) ON DELETE CASCADE;
ALTER TABLE public.pain_reports DROP CONSTRAINT pain_reports_source_check;
-- The original table used an unnamed XOR between feedback_id and checkin_id.
ALTER TABLE public.pain_reports DROP CONSTRAINT pain_reports_check;
ALTER TABLE public.pain_reports ADD CONSTRAINT pain_reports_source_parent CHECK (
  (source = 'review' AND feedback_id IS NOT NULL AND checkin_id IS NULL AND activity_id IS NULL AND standalone_id IS NULL)
  OR (source = 'checkin' AND checkin_id IS NOT NULL AND feedback_id IS NULL AND activity_id IS NULL AND standalone_id IS NULL)
  OR (source = 'standalone' AND standalone_id IS NOT NULL AND feedback_id IS NULL AND checkin_id IS NULL AND activity_id IS NULL)
  OR (source = 'activity' AND activity_id IS NOT NULL AND feedback_id IS NULL AND checkin_id IS NULL AND standalone_id IS NULL)
);
CREATE UNIQUE INDEX pain_reports_external_place ON public.pain_reports (
  client_id, coalesce(activity_id, standalone_id), region, coalesce(side,''), coalesce(site,''), coalesce(symptom,'')
) WHERE source IN ('activity', 'standalone');
CREATE INDEX pain_reports_activity_lookup ON public.pain_reports (client_id, activity_id) WHERE activity_id IS NOT NULL;

-- The logged activity and every attached symptom commit together. Only the athlete can write.
-- Revision tokens distinguish a retry from a stale edit; deleted IDs cannot be re-created.
CREATE FUNCTION public.log_external_activity_or_symptom(_client_id uuid, _entries jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid();
  zone text;
  today date;
  entry jsonb;
  report jsonb;
  row_id uuid;
  next_revision uuid;
  expected uuid;
  prior public.external_activities%ROWTYPE;
  report_id uuid;
  keep uuid[];
  previous_report uuid;
  report_date date;
  moment timestamptz;
  activity boolean;
  rating smallint;
BEGIN
  SELECT coalesce(nullif(timezone, ''), 'America/Winnipeg') INTO zone
    FROM public.clients WHERE id = _client_id AND user_id = uid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Client not available' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(_entries) IS DISTINCT FROM 'array' OR jsonb_array_length(_entries) NOT BETWEEN 1 AND 8 THEN
    RAISE EXCEPTION 'Expected 1–8 entries';
  END IF;
  today := public.instant_to_local(now(), zone)::date;
  FOR entry IN SELECT value FROM jsonb_array_elements(_entries) ORDER BY value->>'id' LOOP
    row_id := (entry->>'id')::uuid;
    IF row_id IS NULL THEN RAISE EXCEPTION 'Missing entry ID'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(_client_id::text || ':' || row_id::text, 0));
    activity := entry ? 'activity' OR entry ? 'expected';
    next_revision := coalesce((entry->>'revision')::uuid, row_id);
    expected := (entry->>'expected')::uuid;
    IF activity THEN
      SELECT * INTO prior FROM public.external_activities WHERE client_id = _client_id AND id = row_id FOR UPDATE;
      IF FOUND AND prior.revision = next_revision THEN CONTINUE; END IF;
      IF expected IS NOT NULL AND (prior.revision IS DISTINCT FROM expected OR prior.deleted_at IS NOT NULL) THEN
        RAISE EXCEPTION 'Activity has changed. Reopen it from history.';
      END IF;
      IF expected IS NULL AND prior.id IS NOT NULL THEN CONTINUE; END IF;
      IF entry->>'delete' = 'true' THEN
        IF expected IS NULL THEN RAISE EXCEPTION 'Missing activity revision'; END IF;
        UPDATE public.external_activities SET deleted_at = now(), revision = next_revision
          WHERE client_id = _client_id AND id = row_id;
        DELETE FROM public.pain_reports WHERE client_id = _client_id AND activity_id = row_id;
        CONTINUE;
      END IF;
      report_date := (entry->>'day')::date;
      IF report_date IS NULL OR report_date > today OR report_date < DATE '1900-01-01' THEN
        RAISE EXCEPTION 'Invalid activity date';
      END IF;
      moment := CASE WHEN prior.performed_on = report_date THEN prior.performed_at
        WHEN report_date = today THEN now()
        ELSE public.local_to_instant(report_date + TIME '12:00', zone) END;
      INSERT INTO public.external_activities (id, client_id, activity, activity_type, performed_on, performed_at, minutes, intensity, perceived_fatigue, areas, revision)
      VALUES (row_id, _client_id, entry->>'activity', entry->>'type', report_date, moment, (entry->>'minutes')::smallint,
        entry->>'intensity', entry->>'perceivedFatigue',
        CASE WHEN jsonb_typeof(entry->'areas') = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(entry->'areas')) END, next_revision)
      ON CONFLICT (id) DO UPDATE SET activity = excluded.activity, activity_type = excluded.activity_type,
        performed_on = excluded.performed_on, performed_at = excluded.performed_at, minutes = excluded.minutes,
        intensity = excluded.intensity, perceived_fatigue = excluded.perceived_fatigue, areas = excluded.areas, revision = excluded.revision
      WHERE external_activities.client_id = _client_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'Activity not available' USING ERRCODE = '42501'; END IF;
    ELSE
      IF EXISTS (SELECT 1 FROM public.pain_reports WHERE client_id = _client_id AND standalone_id = row_id
        AND source = 'standalone' AND coalesce(activity_id, standalone_id) = row_id) THEN CONTINUE; END IF;
      report_date := today;
      moment := now();
    END IF;
    IF jsonb_typeof(entry->'reports') IS DISTINCT FROM 'array' OR jsonb_array_length(entry->'reports') > 16
       OR (NOT activity AND jsonb_array_length(entry->'reports') = 0) THEN
      RAISE EXCEPTION 'Invalid symptom list';
    END IF;
    keep := '{}';
    FOR report IN SELECT value FROM jsonb_array_elements(entry->'reports') LOOP
      previous_report := NULL;
      IF report->>'sameIssue' = 'true' AND report->>'continuesId' IS NOT NULL THEN
        SELECT p.id INTO previous_report FROM public.pain_reports p
          WHERE p.id = (report->>'continuesId')::uuid AND p.client_id = _client_id
            AND p.region = report->>'region' AND (p.side IS NULL OR report->>'side' IS NULL OR p.side = report->>'side')
            AND p.symptom IS NOT DISTINCT FROM report->>'symptom'
            AND p.activity_id IS DISTINCT FROM row_id AND p.reported_at < moment;
      END IF;
      rating := (report->>'score')::smallint;
      INSERT INTO public.pain_reports (
        client_id, activity_id, standalone_id, source, reported_on, reported_at, region, side, site, symptom,
        severity, score, timing, trigger, exercise_name, feel, impact, same_issue, change, continues_id, note, created_by
      ) VALUES (
        _client_id, CASE WHEN activity THEN row_id END, CASE WHEN NOT activity THEN row_id END,
        CASE WHEN activity THEN 'activity' ELSE 'standalone' END, report_date, moment,
        report->>'region', report->>'side', report->>'site', report->>'symptom',
        CASE WHEN rating >= 7 THEN 'severe' WHEN rating >= 4 THEN 'moderate' WHEN rating IS NOT NULL THEN 'mild' ELSE report->>'severity' END,
        rating, ARRAY(SELECT jsonb_array_elements_text(coalesce(report->'timing','[]'))), report->>'trigger',
        report->>'exerciseName', ARRAY(SELECT jsonb_array_elements_text(coalesce(report->'feel','[]'))),
        report->>'impact', (report->>'sameIssue')::boolean,
        CASE WHEN report->>'sameIssue' = 'true' THEN report->>'change' END, previous_report, report->>'note', uid
      )
      ON CONFLICT (client_id, (coalesce(activity_id, standalone_id)), region, (coalesce(side,'')), (coalesce(site,'')), (coalesce(symptom,'')))
        WHERE source IN ('activity', 'standalone') DO UPDATE SET
        reported_on = excluded.reported_on, reported_at = excluded.reported_at,
        severity = excluded.severity, score = excluded.score, timing = excluded.timing, trigger = excluded.trigger,
        exercise_name = excluded.exercise_name, feel = excluded.feel, impact = excluded.impact, same_issue = excluded.same_issue,
        change = excluded.change, continues_id = excluded.continues_id, note = excluded.note, updated_at = now()
      RETURNING id INTO report_id;
      keep := array_append(keep, report_id);
    END LOOP;
    IF activity THEN
      DELETE FROM public.pain_reports WHERE client_id = _client_id AND activity_id = row_id AND NOT (id = ANY(keep));
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.log_external_activity_or_symptom(uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_external_activity_or_symptom(uuid,jsonb) TO authenticated;
