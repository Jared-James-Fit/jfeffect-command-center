-- Rebecca Tiessen is a competition-handling athlete (Total Fortification, Dec 5 2026), not a coaching client.
-- Adds only her meet and handling records and links her existing checklist; nothing is changed or removed
-- (account, tier, messages, billing and history stay as they are). Idempotent.
DO $$
DECLARE
  v_client uuid := '796a4928-17a7-4d8e-bbd5-effdb0b8abce';
  v_handler uuid := '0076110b-cd9c-4459-9ac4-42df8bee5ca5';
  v_ariana uuid := '584219eb-a991-4fdc-9fc1-3f35aab4af43';
  v_comp uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.clients WHERE id = v_client) THEN RETURN; END IF;
  SELECT id INTO v_comp FROM public.competitions WHERE client_id = v_client AND meet_date = DATE '2026-12-05' LIMIT 1;
  IF v_comp IS NULL THEN
    INSERT INTO public.competitions (client_id, name, sport, level, meet_date, location, weight_class, is_primary, status, source, created_by)
    SELECT v_client, c.name, c.sport, c.level, c.meet_date, c.location, '84 KG+', true, 'upcoming', 'coach', v_handler
    FROM public.competitions c WHERE c.id = v_ariana
    RETURNING id INTO v_comp;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.competition_handling WHERE client_id = v_client AND competition_id = v_comp) THEN
    INSERT INTO public.competition_handling (client_id, competition_id, status, handler_user_id, created_by, source_note, access_starts_on, access_ends_on)
    VALUES (v_client, v_comp, 'preparing', v_handler, v_handler,
      'Handling client (not full coaching). Referred by Alyssa Burg.', DATE '2026-11-21', DATE '2026-12-12');
  END IF;
  UPDATE public.nf_assignments SET settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('competition_id', v_comp::text)
  WHERE client_id = v_client AND form_id = 'c0a1e7e0-5a7e-4c0d-9f00-000000000d01' AND coalesce(settings->>'competition_id','') = '';
  UPDATE public.nf_submissions SET competition_id = v_comp
  WHERE client_id = v_client AND competition_id IS NULL
    AND form_id = 'c0a1e7e0-5a7e-4c0d-9f00-000000000d01';
END $$;
