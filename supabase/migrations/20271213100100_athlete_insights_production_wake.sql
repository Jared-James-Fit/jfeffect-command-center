-- Wake the published worker on the production domain.
CREATE OR REPLACE FUNCTION public.community_daily_visuals_kick(_force boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_today date := public.instant_to_local(now(), 'America/Winnipeg')::date;
  v_raw text := (SELECT value FROM public.app_settings WHERE key = 'daily_visuals_status' LIMIT 1);
  v_status jsonb := CASE WHEN v_raw ~ '^\s*\{' THEN v_raw::jsonb END;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_community_staff() THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT coalesce(_force, false) THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.community_daily_visuals v
       WHERE v.regen IS NOT NULL AND v.status <> 'skipped' AND v.day BETWEEN v_today - 45 AND v_today + 7
         AND (v.attempts = 0 OR v.updated_at < now() - interval '20 minutes')) THEN
      RETURN false;
    END IF;
    IF v_status->>'blocked' IS NOT NULL AND (v_status->>'at')::timestamptz > now() - interval '1 hour' THEN RETURN false; END IF;
  END IF;
  PERFORM net.http_post(
    url := 'https://jfeffect.com/api/public/hooks/daily-visuals-tick',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-hook-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_hook_secret' LIMIT 1)),
    body := '{}'::jsonb,
    timeout_milliseconds := 300000);
  RETURN true;
END;
$function$;
