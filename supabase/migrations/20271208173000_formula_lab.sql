-- Formula Lab: admin-only append-only drafts + forward-only suggestion observations.
-- No existing workouts, user records or production formulas are modified.
CREATE TABLE IF NOT EXISTS public.formula_lab_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  parent_id bigint REFERENCES public.formula_lab_versions(id),
  restored_from bigint REFERENCES public.formula_lab_versions(id),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object' AND octet_length(snapshot::text) < 65536)
);
ALTER TABLE public.formula_lab_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.formula_lab_versions FROM anon, authenticated;
GRANT SELECT ON public.formula_lab_versions TO authenticated;
DROP POLICY IF EXISTS formula_lab_admin_read ON public.formula_lab_versions;
CREATE POLICY formula_lab_admin_read ON public.formula_lab_versions FOR SELECT TO authenticated
  USING (public.has_role((SELECT auth.uid()), 'admin'));
INSERT INTO public.formula_lab_versions(reason,snapshot)
SELECT 'Production baseline imported from db96cfe; draft history starts here', '{"schema":1,"engine":"rpe-load-2026-12-08","fallback":"epley","rpeChart":[1,0.955,0.922,0.892,0.863,0.837,0.811,0.786,0.762,0.739,0.707,0.68],"history":{"windowDays":56,"maxSessions":8,"minSessions":2,"minSpanDays":6,"earlyMaxDays":28,"earlySpread":0.08,"historySpread":0.05,"todaySpread":0.035,"historyAlpha":0.5,"todayAlpha":0.8},"competition":{"alpha":0.85,"halfLifeDays":3,"repKernel":0.5,"rpeKernel":0.5},"other":{"alpha":0.3,"halfLifeDays":2,"repKernel":1,"rpeKernel":1},"fatigue":{"setFatigue":0.035,"backoffFatigue":0.06,"dayFactorMax":0.08,"dayFactorTrustSame":0.8,"dayFactorTrustFamily":0.5},"effort":{"minRpe":3,"maxSetReps":30,"maxEffectiveReps":30,"maxEasierCredit":2,"easierBand":1.5,"bodyweightExponent":0.67,"bodyweightMaxRatioShift":0.12},"warmup":{"defaultRpe":7,"maxReps":8,"spreadPerRir":0.035,"unreadableRpe":5,"companionGap":0.075,"nudgeDown":-0.06,"nudgeUp":0.03,"nudgeWeight":0.5,"trustFromRpe":7,"trustFullRpe":8,"hardMaxUp":0.075,"relevantFrom":0.6,"relevantFull":0.75,"coldStartFactor":0.96,"coldStartSpread":0.08,"coldStartMaxRatio":1.25},"progression":{"maxDays":28,"maxJump":0.25,"effortSlack":0.5,"pickRangeMaxLoads":7,"audiblePercent":0.025}}'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM public.formula_lab_versions);
CREATE OR REPLACE FUNCTION public.formula_lab_save_version(_expected bigint, _snapshot jsonb, _reason text, _restore bigint DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE head bigint; result_id bigint; restored jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.has_role(auth.uid(),'admin'),false) THEN
    RAISE EXCEPTION 'Admins only' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(261208031);
  SELECT max(id) INTO head FROM public.formula_lab_versions;
  IF head IS DISTINCT FROM _expected THEN RAISE EXCEPTION 'History changed; refresh before saving' USING ERRCODE='40001'; END IF;
  IF _restore IS NOT NULL THEN
    SELECT snapshot INTO restored FROM public.formula_lab_versions WHERE id=_restore;
    IF restored IS NULL THEN RAISE EXCEPTION 'Version not found'; END IF;
    _snapshot := restored;
  END IF;
  IF _snapshot IS NULL OR jsonb_typeof(_snapshot)<>'object' OR _snapshot->>'engine' IS DISTINCT FROM 'rpe-load-2026-12-08' OR length(trim(coalesce(_reason,''))) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Invalid formula snapshot or reason';
  END IF;
  IF jsonb_typeof(_snapshot->'rpeChart') IS DISTINCT FROM 'array' OR jsonb_array_length(_snapshot->'rpeChart')<>12 OR EXISTS (SELECT 1 FROM unnest(ARRAY['history','competition','other','fatigue','effort','warmup','progression']) AS k WHERE jsonb_typeof(_snapshot->k) IS DISTINCT FROM 'object') THEN RAISE EXCEPTION 'Malformed formula snapshot'; END IF;
  INSERT INTO public.formula_lab_versions(created_by,parent_id,restored_from,reason,snapshot)
  VALUES(auth.uid(),head,_restore,trim(_reason),_snapshot) RETURNING id INTO result_id;
  RETURN result_id;
END $$;
REVOKE ALL ON FUNCTION public.formula_lab_save_version(bigint,jsonb,text,bigint) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.formula_lab_save_version(bigint,jsonb,text,bigint) TO authenticated;

CREATE TABLE IF NOT EXISTS public.formula_lab_observations (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  opportunity_key text NOT NULL CHECK(length(opportunity_key) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  exercise_key text NOT NULL CHECK(length(exercise_key) BETWEEN 1 AND 200),
  exercise_name text NOT NULL CHECK(length(exercise_name) BETWEEN 1 AND 200),
  equipment text,
  engine_version text NOT NULL,
  state text NOT NULL CHECK(state IN ('off','unavailable','offered')),
  target_kg numeric, low_kg numeric, high_kg numeric, target_reps integer, target_rpe numeric,
  actual_kg numeric, actual_reps integer, actual_rpe numeric, outcome_at timestamptz,
  explicitly_applied boolean NOT NULL DEFAULT false,
  PRIMARY KEY(user_id,opportunity_key),
  CHECK(state <> 'offered' OR (target_kg>0 AND low_kg>0 AND low_kg<=target_kg AND high_kg>=target_kg))
);
ALTER TABLE public.formula_lab_observations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.formula_lab_observations FROM anon,authenticated;
GRANT SELECT ON public.formula_lab_observations TO authenticated;
DROP POLICY IF EXISTS formula_lab_observations_admin_read ON public.formula_lab_observations;
CREATE POLICY formula_lab_observations_admin_read ON public.formula_lab_observations FOR SELECT TO authenticated
  USING (public.has_role((SELECT auth.uid()),'admin'));
CREATE INDEX IF NOT EXISTS formula_lab_observations_created_idx ON public.formula_lab_observations(created_at DESC);
CREATE OR REPLACE FUNCTION public.formula_lab_observe(_key text,_exercise_key text,_exercise_name text,_equipment text,_state text,_target numeric,_low numeric,_high numeric,_reps integer,_rpe numeric,_version text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN; END IF;
  IF NOT (coalesce(public.has_role(auth.uid(),'client'),false) OR EXISTS (SELECT 1 FROM public.app_members WHERE user_id=auth.uid()) OR EXISTS (SELECT 1 FROM public.clients WHERE user_id=auth.uid())) OR coalesce(public.has_role(auth.uid(),'admin'),false) OR coalesce(public.has_role(auth.uid(),'coach'),false) OR coalesce(public.has_role(auth.uid(),'media_manager'),false) OR coalesce(public.has_role(auth.uid(),'finance'),false) THEN RETURN; END IF;
  IF _state NOT IN ('off','unavailable','offered') OR _version<>'rpe-load-2026-12-08' OR length(_key)>500 THEN RETURN; END IF;
  IF _state='offered' AND (_target IS NULL OR _low IS NULL OR _high IS NULL OR _low<=0 OR _target<_low OR _high<_target OR _high>5000) THEN RETURN; END IF;
  INSERT INTO public.formula_lab_observations AS o(user_id,opportunity_key,exercise_key,exercise_name,equipment,engine_version,state,target_kg,low_kg,high_kg,target_reps,target_rpe)
  VALUES(auth.uid(),_key,left(_exercise_key,200),left(_exercise_name,200),left(_equipment,100),_version,_state,_target,_low,_high,_reps,_rpe)
  ON CONFLICT(user_id,opportunity_key) DO UPDATE SET
    last_seen_at=now(),state=excluded.state,target_kg=excluded.target_kg,low_kg=excluded.low_kg,high_kg=excluded.high_kg,target_reps=excluded.target_reps,target_rpe=excluded.target_rpe
  WHERE o.outcome_at IS NULL AND o.engine_version=excluded.engine_version AND (o.state<>'offered' OR excluded.state='offered');
END $$;
REVOKE ALL ON FUNCTION public.formula_lab_observe(text,text,text,text,text,numeric,numeric,numeric,integer,numeric,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.formula_lab_observe(text,text,text,text,text,numeric,numeric,numeric,integer,numeric,text) TO authenticated;
CREATE OR REPLACE FUNCTION public.formula_lab_outcome(_key text,_kg numeric,_reps integer,_rpe numeric,_applied boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN; END IF;
  IF _applied THEN
    UPDATE public.formula_lab_observations SET explicitly_applied=true WHERE user_id=auth.uid() AND opportunity_key=_key AND state='offered';
  ELSIF _kg IS NULL THEN
    UPDATE public.formula_lab_observations SET actual_kg=NULL,actual_reps=NULL,actual_rpe=NULL,outcome_at=NULL,explicitly_applied=false WHERE user_id=auth.uid() AND opportunity_key=_key;
  ELSIF _kg>0 AND _kg<=5000 AND _reps BETWEEN 1 AND 1000 AND (_rpe IS NULL OR _rpe BETWEEN 1 AND 10) THEN
    UPDATE public.formula_lab_observations SET actual_kg=_kg,actual_reps=_reps,actual_rpe=_rpe,outcome_at=coalesce(outcome_at,now()) WHERE user_id=auth.uid() AND opportunity_key=_key;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.formula_lab_outcome(text,numeric,integer,numeric,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.formula_lab_outcome(text,numeric,integer,numeric,boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.formula_lab_report(_days integer DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE answer jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.has_role(auth.uid(),'admin'),false) THEN RAISE EXCEPTION 'Admins only' USING ERRCODE='42501'; END IF;
  WITH observed AS (
    SELECT *, state='offered' AND actual_kg IS NOT NULL AS paired,
      state='offered' AND actual_kg IS NOT NULL AND actual_rpe IS NOT NULL AND target_rpe IS NOT NULL AND actual_reps=target_reps AS rated
    FROM public.formula_lab_observations WHERE created_at>=now()-make_interval(days=>greatest(1,least(coalesce(_days,30),365)))
  ), groups AS (
    SELECT
      CASE WHEN grouping(user_id)=0 AND grouping(exercise_key)=0 THEN 'athlete_exercise'
      WHEN grouping(user_id)=0 THEN 'athlete'
      WHEN grouping(exercise_key)=0 THEN 'exercise'
      WHEN grouping(engine_version)=0 THEN 'version' ELSE 'overall' END dimension,
      user_id,exercise_key,engine_version,max(exercise_name) exercise_name,
      count(*) opportunities,count(*) FILTER(WHERE state='offered') offered,
      count(*) FILTER(WHERE state='off') off,count(*) FILTER(WHERE state='unavailable') unavailable,
      count(*) FILTER(WHERE paired) logged,count(*) FILTER(WHERE paired AND explicitly_applied) applied,
      count(*) FILTER(WHERE paired AND abs(actual_kg-target_kg)<.05) exact,
      count(*) FILTER(WHERE paired AND abs(actual_kg-target_kg)>=.05 AND actual_kg BETWEEN low_kg-.05 AND high_kg+.05) in_range,
      count(*) FILTER(WHERE paired AND actual_kg>high_kg+.05) heavier,
      count(*) FILTER(WHERE paired AND actual_kg<low_kg-.05) lighter,
      count(*) FILTER(WHERE rated) effort_samples,count(*) FILTER(WHERE rated AND abs(actual_rpe-target_rpe)<=.5) effort_hits,
      count(*) FILTER(WHERE rated AND abs(actual_rpe-target_rpe)<=.5 AND actual_kg>high_kg+.05) rated_heavier_hits,
      count(*) FILTER(WHERE rated AND abs(actual_rpe-target_rpe)<=.5 AND actual_kg<low_kg-.05) rated_lighter_hits,
      round(avg((actual_kg-target_kg)/nullif(target_kg,0)*100) FILTER(WHERE paired),2) mean_deviation
    FROM observed GROUP BY GROUPING SETS ((),(user_id),(exercise_key),(user_id,exercise_key),(engine_version))
  ), named AS (
    SELECT g.*,concat_ws(' / ',user_id::text,exercise_key,engine_version) key,
      CASE WHEN dimension='overall' THEN 'All athletes'
      WHEN dimension='version' THEN engine_version
      WHEN dimension='exercise' THEN coalesce(exercise_name,exercise_key)
      WHEN dimension='athlete' THEN coalesce(p.full_name,user_id::text)
      ELSE concat(coalesce(p.full_name,user_id::text),' · ',coalesce(exercise_name,exercise_key)) END label
    FROM groups g LEFT JOIN public.profiles p ON p.id=g.user_id
  )
  SELECT jsonb_build_object('rows',coalesce((SELECT jsonb_agg(to_jsonb(n)) FROM named n),'[]'::jsonb),
    'unique_offered',(SELECT count(DISTINCT user_id) FROM observed WHERE state='offered'),
    'unique_applied',(SELECT count(DISTINCT user_id) FROM observed WHERE paired AND explicitly_applied),
    'legacy_tried',(SELECT count(*) FROM public.feature_announcement_views WHERE feature_key='load_suggestions_tried'),
    'tracking_since',(SELECT min(created_at) FROM public.formula_lab_observations))
  INTO answer;
  RETURN answer;
END $$;
REVOKE ALL ON FUNCTION public.formula_lab_report(integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.formula_lab_report(integer) TO authenticated;
