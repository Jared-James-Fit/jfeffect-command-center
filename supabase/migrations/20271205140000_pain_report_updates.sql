-- Append-only observations attached to an existing report. No rewriting old reviews.
CREATE TABLE IF NOT EXISTS public.pain_report_updates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid REFERENCES public.pain_reports(id) ON DELETE SET NULL,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  created_by uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  score integer CHECK (score BETWEEN 0 AND 10),
  status text NOT NULL CHECK (status IN ('better','same','worse','resolved','unsure')),
  note text CHECK (char_length(note) <= 1000),
  original_report jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS pain_report_updates_client_report_idx ON public.pain_report_updates(client_id,report_id,created_at DESC);
ALTER TABLE public.pain_report_updates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pain_report_updates FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.pain_report_updates TO authenticated;
GRANT ALL ON public.pain_report_updates TO service_role;
DROP POLICY IF EXISTS "Read permitted pain updates" ON public.pain_report_updates;
CREATE POLICY "Read permitted pain updates" ON public.pain_report_updates FOR SELECT TO authenticated USING (
  client_id IN (SELECT c.id FROM public.clients c WHERE c.user_id = (SELECT auth.uid()))
  OR (SELECT public.has_role((SELECT auth.uid()), 'admin'::app_role))
  OR client_id IN (SELECT public.coached_client_ids())
  OR client_id = (SELECT public.linked_client_id())
);
DROP POLICY IF EXISTS "Append permitted pain updates" ON public.pain_report_updates;
CREATE POLICY "Append permitted pain updates" ON public.pain_report_updates FOR INSERT TO authenticated WITH CHECK (
  created_by = (SELECT auth.uid()) AND EXISTS (
    SELECT 1 FROM public.pain_reports p WHERE p.id = report_id AND p.client_id = pain_report_updates.client_id
  )
);
-- Copy only the original report evidence that was visible to the writer; timestamps
-- and authors come from the server, not the caller. RLS remains in force.
CREATE OR REPLACE FUNCTION public.pain_report_update_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE p public.pain_reports%ROWTYPE;
BEGIN
  SELECT * INTO p FROM public.pain_reports WHERE id = NEW.report_id AND client_id = NEW.client_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Report not accessible' USING ERRCODE = '42501'; END IF;
  NEW.created_by := auth.uid();
  NEW.created_at := now();
  NEW.original_report := jsonb_build_object('id',p.id,'region',p.region,'side',p.side,'site',p.site,'symptom',to_jsonb(p)->>'symptom','reported_on',p.reported_on,'reported_at',p.reported_at,'score',p.score,'note',p.note);
  IF NEW.status = 'resolved' AND NEW.score IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'Resolved requires a self-reported zero pain rating';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS pain_report_update_snapshot ON public.pain_report_updates;
CREATE TRIGGER pain_report_update_snapshot BEFORE INSERT ON public.pain_report_updates FOR EACH ROW EXECUTE FUNCTION public.pain_report_update_snapshot();
