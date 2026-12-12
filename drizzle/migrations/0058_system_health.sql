-- System Health (Dec 12 2026): the admin dashboard's numbers and the monitor's
-- history, read in one call, plus two timing events from the app.
--
-- * system_health_snapshot(): read-only, service_role only. Database size and
--   connections, Storage use by bucket and its growth, scheduled jobs and their
--   web hooks over the last day, the slowest statements (normalized SQL from
--   pg_stat_statements: placeholders, never values), and the app's own speed,
--   saves and failures from analytics_events. Counts, sizes, times and names
--   only: no person, message or file name is ever returned.
-- * system_health_samples: one row per monitor tick (every 15 minutes), kept
--   90 days, for the trend lines. service_role only (RLS on, no policies).
-- * bi_event_names(): adds save_timing and nav_timing (src/lib/bi/events.ts).
SET lock_timeout = '5s';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.bi_event_names()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$ SELECT ARRAY['web_vital', 'js_error', 'request_failed', 'page_not_found', 'workout_recap', 'weekly_checkin', 'save_timing', 'nav_timing']::text[] $$;
--> statement-breakpoint
ALTER TABLE public.analytics_events DROP CONSTRAINT IF EXISTS analytics_events_name_check;
--> statement-breakpoint
ALTER TABLE public.analytics_events ADD CONSTRAINT analytics_events_name_check
  CHECK (name = ANY (public.bi_event_names())) NOT VALID;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.system_health_samples (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  overall text NOT NULL,
  db_ms integer,
  db_bytes bigint,
  storage_bytes bigint,
  connections integer,
  errors_1h integer,
  failed_saves_1h integer,
  lcp_p75_ms integer,
  save_p75_ms integer,
  details jsonb NOT NULL DEFAULT '{}'::jsonb
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS system_health_samples_at_idx ON public.system_health_samples (at DESC);
--> statement-breakpoint
ALTER TABLE public.system_health_samples ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.system_health_samples FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON public.system_health_samples TO service_role;
--> statement-breakpoint
GRANT USAGE, SELECT ON SEQUENCE public.system_health_samples_id_seq TO service_role;
--> statement-breakpoint
-- The analytics reads below scan a day or a week of events by time and name.
CREATE INDEX IF NOT EXISTS analytics_events_name_at_idx ON public.analytics_events (name, at DESC);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.system_health_snapshot()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
SET statement_timeout = '15s'
AS $$
DECLARE
  v jsonb := '{}'::jsonb;
  x jsonb;
BEGIN
  -- database
  SELECT jsonb_build_object(
    'bytes', pg_database_size(current_database()),
    'connections', (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()),
    'active', (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND state = 'active'),
    'max_connections', current_setting('max_connections')::int,
    'cache_hit', (SELECT round(100.0 * sum(blks_hit) / nullif(sum(blks_hit) + sum(blks_read), 0), 2) FROM pg_stat_database WHERE datname = current_database()),
    'deadlocks', (SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()),
    'longest_query_s', (SELECT coalesce(max(extract(epoch FROM now() - query_start)), 0)::int FROM pg_stat_activity
                         WHERE datname = current_database() AND state = 'active' AND backend_type = 'client backend'),
    'largest_tables', (SELECT coalesce(jsonb_agg(jsonb_build_object('table', t, 'bytes', b) ORDER BY b DESC), '[]'::jsonb) FROM (
        SELECT c.relname t, pg_total_relation_size(c.oid) b FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 2 DESC LIMIT 8) q)
  ) INTO x;
  v := v || jsonb_build_object('db', x);

  -- storage: use by bucket, and what was added in the last 7 and 30 days
  BEGIN
    SELECT jsonb_build_object(
      'bytes', coalesce(sum((o.metadata->>'size')::bigint), 0),
      'objects', count(*),
      'added_7d', coalesce(sum((o.metadata->>'size')::bigint) FILTER (WHERE o.created_at > now() - interval '7 days'), 0),
      'added_30d', coalesce(sum((o.metadata->>'size')::bigint) FILTER (WHERE o.created_at > now() - interval '30 days'), 0),
      'buckets', (SELECT coalesce(jsonb_agg(jsonb_build_object('bucket', bucket_id, 'bytes', b, 'objects', n) ORDER BY b DESC), '[]'::jsonb) FROM (
          SELECT bucket_id, coalesce(sum((metadata->>'size')::bigint), 0) b, count(*) n FROM storage.objects GROUP BY 1) q)
    ) INTO x FROM storage.objects o;
    v := v || jsonb_build_object('storage', x);
  EXCEPTION WHEN others THEN
    v := v || jsonb_build_object('storage', jsonb_build_object('error', 'unreadable'));
  END;

  -- scheduled jobs (pg_cron) in the last 24 hours, by job
  BEGIN
    EXECUTE $q$
      SELECT jsonb_build_object(
        'runs', count(*),
        'failed', count(*) FILTER (WHERE d.status = 'failed'),
        'jobs', (SELECT count(*) FROM cron.job WHERE active),
        'failing', coalesce((SELECT jsonb_agg(jsonb_build_object('job', jobname, 'failed', f, 'last_failed_at', lf)) FROM (
            SELECT j.jobname, count(*) f, max(d2.start_time) lf FROM cron.job_run_details d2 JOIN cron.job j ON j.jobid = d2.jobid
             WHERE d2.start_time > now() - interval '24 hours' AND d2.status = 'failed' GROUP BY 1 ORDER BY 2 DESC LIMIT 10) q), '[]'::jsonb)
      ) FROM cron.job_run_details d WHERE d.start_time > now() - interval '24 hours'
    $q$ INTO x;
    v := v || jsonb_build_object('cron', x);
  EXCEPTION WHEN others THEN
    v := v || jsonb_build_object('cron', jsonb_build_object('error', 'unreadable'));
  END;

  -- the jobs' web hooks (pg_net keeps about 6 hours): answers that weren't 2xx
  BEGIN
    EXECUTE $q$
      SELECT jsonb_build_object(
        'calls', count(*),
        'failed', count(*) FILTER (WHERE r.status_code IS NULL OR r.status_code >= 400 OR r.timed_out),
        'timed_out', count(*) FILTER (WHERE r.timed_out)
      ) FROM net._http_response r WHERE r.created > now() - interval '6 hours'
    $q$ INTO x;
    v := v || jsonb_build_object('hooks', x);
  EXCEPTION WHEN others THEN
    v := v || jsonb_build_object('hooks', jsonb_build_object('error', 'unreadable'));
  END;

  -- the slowest statements by mean time (normalized SQL: placeholders, never values)
  BEGIN
    EXECUTE $q$
      SELECT coalesce(jsonb_agg(jsonb_build_object('sql', left(regexp_replace(query, '\s+', ' ', 'g'), 140), 'calls', calls, 'mean_ms', round(mean_exec_time::numeric, 1), 'total_s', round((total_exec_time / 1000)::numeric, 1)) ORDER BY total_exec_time DESC), '[]'::jsonb)
        FROM (SELECT * FROM extensions.pg_stat_statements
               WHERE calls >= 20 AND query NOT ILIKE '%pg_stat_statements%' AND query NOT ILIKE 'begin%' AND query NOT ILIKE 'commit%'
               ORDER BY total_exec_time DESC LIMIT 8) s
    $q$ INTO x;
    v := v || jsonb_build_object('slow_statements', x);
  EXCEPTION WHEN others THEN
    v := v || jsonb_build_object('slow_statements', jsonb_build_object('error', 'unavailable'));
  END;

  -- the app, from its own reports (analytics_events): speed, saves, failures
  SELECT jsonb_build_object(
    'sessions_24h', (SELECT count(*) FROM public.app_sessions WHERE started_at > now() - interval '24 hours'),
    'vitals_24h', (SELECT coalesce(jsonb_object_agg(label, jsonb_build_object('p75', p75, 'n', n, 'poor', poor)), '{}'::jsonb) FROM (
        SELECT label, round(percentile_cont(0.75) WITHIN GROUP (ORDER BY value)::numeric, 3) p75, count(*) n, count(*) FILTER (WHERE rating = 'poor') poor
          FROM public.analytics_events WHERE name = 'web_vital' AND at > now() - interval '24 hours' GROUP BY 1) q),
    'vitals_7d', (SELECT coalesce(jsonb_object_agg(label, jsonb_build_object('p75', p75, 'n', n)), '{}'::jsonb) FROM (
        SELECT label, round(percentile_cont(0.75) WITHIN GROUP (ORDER BY value)::numeric, 3) p75, count(*) n
          FROM public.analytics_events WHERE name = 'web_vital' AND at > now() - interval '7 days' GROUP BY 1) q),
    'saves_24h', (SELECT jsonb_build_object('n', count(*), 'failed', count(*) FILTER (WHERE rating = 'failed'),
          'p50', percentile_cont(0.5) WITHIN GROUP (ORDER BY value) FILTER (WHERE rating = 'ok'),
          'p75', percentile_cont(0.75) WITHIN GROUP (ORDER BY value) FILTER (WHERE rating = 'ok'),
          'p95', percentile_cont(0.95) WITHIN GROUP (ORDER BY value) FILTER (WHERE rating = 'ok'))
        FROM public.analytics_events WHERE name = 'save_timing' AND at > now() - interval '24 hours'),
    'slow_saves', (SELECT coalesce(jsonb_agg(jsonb_build_object('area', label, 'n', n, 'p75', p75, 'failed', f) ORDER BY p75 DESC), '[]'::jsonb) FROM (
        SELECT label, count(*) n, round(percentile_cont(0.75) WITHIN GROUP (ORDER BY value)::numeric) p75, count(*) FILTER (WHERE rating = 'failed') f
          FROM public.analytics_events WHERE name = 'save_timing' AND at > now() - interval '7 days' GROUP BY 1 HAVING count(*) >= 3 ORDER BY 3 DESC LIMIT 8) q),
    'nav_24h', (SELECT jsonb_build_object('n', count(*), 'p50', percentile_cont(0.5) WITHIN GROUP (ORDER BY value), 'p75', percentile_cont(0.75) WITHIN GROUP (ORDER BY value))
        FROM public.analytics_events WHERE name = 'nav_timing' AND at > now() - interval '24 hours'),
    'slow_screens', (SELECT coalesce(jsonb_agg(jsonb_build_object('screen', label, 'n', n, 'p75', p75) ORDER BY p75 DESC), '[]'::jsonb) FROM (
        SELECT label, count(*) n, round(percentile_cont(0.75) WITHIN GROUP (ORDER BY value)::numeric) p75
          FROM public.analytics_events WHERE name = 'nav_timing' AND at > now() - interval '7 days' GROUP BY 1 HAVING count(*) >= 3 ORDER BY 3 DESC LIMIT 8) q),
    'errors_1h', (SELECT count(*) FROM public.analytics_events WHERE name = 'js_error' AND at > now() - interval '1 hour'),
    'errors_24h', (SELECT count(*) FROM public.analytics_events WHERE name = 'js_error' AND at > now() - interval '24 hours'),
    'error_sessions_24h', (SELECT count(DISTINCT session_id) FROM public.analytics_events WHERE name = 'js_error' AND at > now() - interval '24 hours'),
    'failed_requests_1h', (SELECT count(*) FROM public.analytics_events WHERE name = 'request_failed' AND at > now() - interval '1 hour'),
    'failed_requests_24h', (SELECT count(*) FROM public.analytics_events WHERE name = 'request_failed' AND at > now() - interval '24 hours'),
    'failed_saves_1h', (SELECT count(*) FROM public.analytics_events WHERE name = 'save_timing' AND rating = 'failed' AND at > now() - interval '1 hour'),
    'top_errors', (SELECT coalesce(jsonb_agg(jsonb_build_object('label', label, 'n', n, 'last_at', la) ORDER BY n DESC), '[]'::jsonb) FROM (
        SELECT label, count(*) n, max(at) la FROM public.analytics_events WHERE name = 'js_error' AND at > now() - interval '24 hours' GROUP BY 1 ORDER BY 2 DESC LIMIT 6) q),
    'top_failures', (SELECT coalesce(jsonb_agg(jsonb_build_object('area', label, 'kind', rating, 'n', n) ORDER BY n DESC), '[]'::jsonb) FROM (
        SELECT label, rating, count(*) n FROM public.analytics_events WHERE name = 'request_failed' AND at > now() - interval '24 hours' GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 6) q),
    'daily', (SELECT coalesce(jsonb_agg(jsonb_build_object('day', d, 'lcp_p75', lcp, 'inp_p75', inp, 'errors', er, 'failed_requests', fr, 'save_p75', sv, 'failed_saves', fs) ORDER BY d), '[]'::jsonb) FROM (
        SELECT (at AT TIME ZONE 'America/Winnipeg')::date d,
               round(percentile_cont(0.75) WITHIN GROUP (ORDER BY value) FILTER (WHERE name = 'web_vital' AND label = 'LCP')) lcp,
               round(percentile_cont(0.75) WITHIN GROUP (ORDER BY value) FILTER (WHERE name = 'web_vital' AND label = 'INP')) inp,
               count(*) FILTER (WHERE name = 'js_error') er,
               count(*) FILTER (WHERE name = 'request_failed') fr,
               round(percentile_cont(0.75) WITHIN GROUP (ORDER BY value) FILTER (WHERE name = 'save_timing' AND rating = 'ok')) sv,
               count(*) FILTER (WHERE name = 'save_timing' AND rating = 'failed') fs
          FROM public.analytics_events
         WHERE at > now() - interval '14 days' AND name IN ('web_vital', 'js_error', 'request_failed', 'save_timing')
         GROUP BY 1) q)
  ) INTO x;
  v := v || jsonb_build_object('app', x);

  -- services the app runs on its own records
  SELECT jsonb_build_object(
    'email_24h', (SELECT jsonb_build_object('sent', count(*) FILTER (WHERE status = 'sent'), 'failed', count(*) FILTER (WHERE status IN ('failed', 'dlq', 'bounced')), 'pending', count(*) FILTER (WHERE status = 'pending'))
        FROM public.email_send_log WHERE created_at > now() - interval '24 hours'),
    'push_waiting', (SELECT count(*) FROM public.push_notification_queue WHERE sent_at IS NULL AND deliver_after < now() - interval '30 minutes'),
    'ai', (SELECT coalesce(jsonb_agg(jsonb_build_object('provider', provider, 'status', status, 'since', since, 'last_ok_at', last_ok_at)), '[]'::jsonb) FROM public.ai_provider_health),
    'ai_24h', (SELECT jsonb_build_object('calls', count(*), 'failed', count(*) FILTER (WHERE NOT ok AND coalesce(failure, '') <> 'paused'), 'cost_usd', round(coalesce(sum(cost_usd), 0)::numeric, 2))
        FROM public.ai_call_log WHERE at > now() - interval '24 hours' AND task <> 'probe'),
    'workers', (SELECT coalesce(jsonb_agg(jsonb_build_object('worker', worker_name, 'last_run', st, 'last_error', err)), '[]'::jsonb) FROM (
        SELECT DISTINCT ON (worker_name) worker_name, started_at st, CASE WHEN error IS NULL THEN NULL ELSE left(error, 120) END err
          FROM public.worker_runs ORDER BY worker_name, started_at DESC) q),
    'alerts_open', (SELECT count(*) FROM public.support_alerts WHERE status IN ('open', 'in_progress')),
    'alerts', (SELECT coalesce(jsonb_agg(jsonb_build_object('type', error_type, 'message', left(error_message, 160), 'since', created_at, 'updated_at', updated_at) ORDER BY updated_at DESC), '[]'::jsonb) FROM (
        SELECT error_type, error_message, created_at, updated_at FROM public.support_alerts
         WHERE status IN ('open', 'in_progress') AND (error_type LIKE 'system_%' OR error_type IN ('scheduled_jobs_failing') OR error_type LIKE 'ai_%')
         ORDER BY updated_at DESC LIMIT 12) q)
  ) INTO x;
  v := v || jsonb_build_object('services', x);

  -- the monitor's own history (system_health_samples), daily
  SELECT jsonb_build_object('samples', coalesce(jsonb_agg(jsonb_build_object('day', d, 'db_ms_p50', dbm, 'db_bytes', dbb, 'storage_bytes', sb, 'worst', w) ORDER BY d), '[]'::jsonb)) INTO x FROM (
    SELECT (at AT TIME ZONE 'America/Winnipeg')::date d, round(percentile_cont(0.5) WITHIN GROUP (ORDER BY db_ms)) dbm,
           max(db_bytes) dbb, max(storage_bytes) sb,
           CASE WHEN bool_or(overall = 'critical') THEN 'critical' WHEN bool_or(overall = 'warning') THEN 'warning' ELSE 'ok' END w
      FROM public.system_health_samples WHERE at > now() - interval '30 days' GROUP BY 1) q;
  v := v || jsonb_build_object('history', x);

  RETURN v || jsonb_build_object('at', now());
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.system_health_snapshot() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.system_health_snapshot() TO service_role;
