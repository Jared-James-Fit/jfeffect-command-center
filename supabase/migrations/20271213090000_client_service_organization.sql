-- Staff directory preferences only. No entitlement, billing or client triggers.
CREATE TABLE public.client_service_organization (
  client_id uuid PRIMARY KEY REFERENCES public.clients(id) ON DELETE CASCADE,
  settings jsonb NOT NULL CHECK (
    jsonb_typeof(settings) = 'object'
    AND settings ? 'overrides' AND settings ? 'primary'
    AND jsonb_typeof(settings->'overrides') = 'object'
    AND (settings->'overrides') - ARRAY['online','personal_training','competition_prep','nutrition','handling'] = '{}'::jsonb
    AND NOT jsonb_path_exists(settings->'overrides', '$.* ? (@.type() != "boolean")')
    AND (settings->'primary' = 'null'::jsonb OR settings->>'primary' IN ('online','personal_training','competition_prep','nutrition','handling'))
    AND settings - ARRAY['overrides','primary'] = '{}'::jsonb
  )
);

ALTER TABLE public.client_service_organization ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_service_organization FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.client_service_organization TO authenticated;
GRANT ALL ON public.client_service_organization TO service_role;

CREATE POLICY "Staff manage client organization" ON public.client_service_organization
  FOR ALL TO authenticated
  USING (
    (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
    OR client_id IN (SELECT public.coached_client_ids())
  )
  WITH CHECK (
    (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
    OR client_id IN (SELECT public.coached_client_ids())
  );
