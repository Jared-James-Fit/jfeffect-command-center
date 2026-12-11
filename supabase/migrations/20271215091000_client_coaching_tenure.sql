-- Coaching tenure is relationship history, not account creation or billing.
-- Date intervals are [start_on, end_on), UTC dates; no overlapping paid/active days.
SET lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS public.client_coaching_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  coach_id uuid NOT NULL,
  coach_name text,
  start_on date NOT NULL,
  end_on date,
  source text NOT NULL CHECK (source IN ('tracked', 'legacy_unverified', 'manual')),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_on IS NULL OR end_on >= start_on)
);
CREATE UNIQUE INDEX IF NOT EXISTS client_coaching_one_open
  ON public.client_coaching_periods(client_id) WHERE end_on IS NULL;
CREATE INDEX IF NOT EXISTS client_coaching_history_idx
  ON public.client_coaching_periods(client_id, start_on DESC);
CREATE INDEX IF NOT EXISTS client_coaching_coach_idx
  ON public.client_coaching_periods(coach_id, start_on);
ALTER TABLE public.client_coaching_periods ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_coaching_periods FROM anon, authenticated;
GRANT SELECT ON public.client_coaching_periods TO authenticated;
GRANT ALL ON public.client_coaching_periods TO service_role;
CREATE POLICY "Staff read scoped coaching periods" ON public.client_coaching_periods
  FOR SELECT TO authenticated USING (
    (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role))
    OR (coach_id = (SELECT public.current_coach_id()) AND client_id IN (SELECT public.coached_client_ids()))
  );

CREATE TABLE IF NOT EXISTS public.client_coaching_period_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  period_id uuid NOT NULL REFERENCES public.client_coaching_periods(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL,
  prior_start_on date,
  new_start_on date NOT NULL,
  prior_source text,
  end_on date,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_coaching_audit_idx ON public.client_coaching_period_audit(client_id, changed_at DESC);
ALTER TABLE public.client_coaching_period_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_coaching_period_audit FROM anon, authenticated;
GRANT SELECT ON public.client_coaching_period_audit TO authenticated;
GRANT ALL ON public.client_coaching_period_audit TO service_role;
CREATE POLICY "Admin reads coaching corrections" ON public.client_coaching_period_audit
  FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));

-- Account status is the actual existing lifecycle. Cancelling still counts until ended.
CREATE OR REPLACE FUNCTION public._client_coaching_active(c public.clients)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT c.assigned_coach_id IS NOT NULL
    AND c.service_tier = 'coaching'
    AND NOT coalesce(c.archived, false)
    AND lower(trim(coalesce(c.status, ''))) NOT IN ('lead','member','paused','deactivated','archived','deleted','lost','former client','inactive','cancelled','canceled');
$$;
REVOKE ALL ON FUNCTION public._client_coaching_active(public.clients) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._client_coaching_active(public.clients) TO service_role;

CREATE OR REPLACE FUNCTION public._track_client_coaching_period()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  current_day date := (now() AT TIME ZONE 'UTC')::date;
  active_coach uuid;
BEGIN
  IF public._client_coaching_active(NEW) THEN active_coach := NEW.assigned_coach_id; END IF;
  UPDATE public.client_coaching_periods SET end_on = current_day
    WHERE client_id = NEW.id AND end_on IS NULL AND coach_id IS DISTINCT FROM active_coach;
  IF active_coach IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.client_coaching_periods WHERE client_id = NEW.id AND end_on IS NULL
  ) THEN
    INSERT INTO public.client_coaching_periods(client_id, coach_id, coach_name, start_on, source)
      VALUES (NEW.id, active_coach, (SELECT full_name FROM public.coaches WHERE id = active_coach), current_day, 'tracked');
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public._track_client_coaching_period() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS track_client_coaching_period ON public.clients;
CREATE TRIGGER track_client_coaching_period
  AFTER INSERT OR UPDATE OF assigned_coach_id, service_tier, archived, status ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public._track_client_coaching_period();

-- The existing start_date is not proof of who coached the client.
-- Start measuring now; admin can confirm/backfill real prior coaching.
INSERT INTO public.client_coaching_periods(client_id, coach_id, coach_name, start_on, source)
SELECT c.id, c.assigned_coach_id, co.full_name, (now() AT TIME ZONE 'UTC')::date, 'legacy_unverified'
FROM public.clients c LEFT JOIN public.coaches co ON co.id = c.assigned_coach_id
WHERE public._client_coaching_active(c)
ON CONFLICT (client_id) WHERE end_on IS NULL DO NOTHING;

-- Serialize against lifecycle changes by locking the client first.
-- An admin may correct a known period or add a separate completed period for the assigned coach.
CREATE OR REPLACE FUNCTION public.admin_save_coaching_period(
  _client_id uuid, _period_id uuid, _start_on date, _end_on date DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  c public.clients%ROWTYPE;
  p public.client_coaching_periods%ROWTYPE;
  current_day date := (now() AT TIME ZONE 'UTC')::date;
  result_id uuid;
  stop_on date;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Admin access required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO c FROM public.clients WHERE id = _client_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Client not found'; END IF;
  IF _start_on IS NULL OR _start_on > current_day OR _start_on < DATE '1900-01-01' THEN
    RAISE EXCEPTION 'Enter a valid coaching start date, no later than today';
  END IF;
  IF _period_id IS NOT NULL THEN
    SELECT * INTO p FROM public.client_coaching_periods WHERE id = _period_id AND client_id = _client_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Coaching period not found'; END IF;
    stop_on := p.end_on;
    IF _end_on IS DISTINCT FROM p.end_on THEN RAISE EXCEPTION 'End date changed. Reopen history and try again'; END IF;
  ELSE
    IF c.assigned_coach_id IS NULL THEN RAISE EXCEPTION 'Assign a coach before adding prior coaching history'; END IF;
    stop_on := _end_on;
    IF stop_on IS NULL OR stop_on > current_day THEN RAISE EXCEPTION 'Enter a completed historical end date'; END IF;
  END IF;
  IF stop_on IS NOT NULL AND _start_on > stop_on THEN RAISE EXCEPTION 'Start must be before or on end date'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.client_coaching_periods other
    WHERE other.client_id = _client_id AND other.id IS DISTINCT FROM _period_id
      AND daterange(other.start_on, other.end_on, '[)') && daterange(_start_on, stop_on, '[)')
  ) THEN RAISE EXCEPTION 'This overlaps another coaching period. Use a non-overlapping date to avoid double-counting'; END IF;
  IF _period_id IS NULL THEN
    INSERT INTO public.client_coaching_periods(client_id, coach_id, coach_name, start_on, end_on, source)
      VALUES (_client_id, c.assigned_coach_id, (SELECT full_name FROM public.coaches WHERE id = c.assigned_coach_id), _start_on, stop_on, 'manual')
      RETURNING id INTO result_id;
  ELSE
    UPDATE public.client_coaching_periods SET start_on = _start_on, source = 'manual'
      WHERE id = _period_id RETURNING id INTO result_id;
  END IF;
  INSERT INTO public.client_coaching_period_audit(client_id, period_id, actor_user_id, prior_start_on, new_start_on, prior_source, end_on)
    VALUES (_client_id, result_id, auth.uid(), p.start_on, _start_on, p.source, stop_on);
  RETURN result_id;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_save_coaching_period(uuid, uuid, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_save_coaching_period(uuid, uuid, date, date) TO authenticated;
