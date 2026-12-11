-- Read-only checks after migrations 0042-0048 (docs/migration-ledger.md §16, step 5).
-- Every row should read ok = true. Compare the hash columns with
-- docs/migration/hook-repoint-before-2026-12-09.json.

-- 1. Ledger: 51 rows (the 7 new ones exactly as journaled + Lovable's 0049 SELECT 1 marker).
SELECT 'ledger count = 51' AS item, count(*) = 51 AS ok, count(*)::text AS detail FROM drizzle.__drizzle_migrations
UNION ALL
SELECT 'ledger rows 44-50', bool_and(ok), string_agg(detail, ', ' ORDER BY w) FROM (
  SELECT e.w, m.hash = e.h AS ok, e.w || CASE WHEN m.hash = e.h THEN ' ok' ELSE ' MISMATCH' END AS detail
  FROM (VALUES
    ('1796669214555', '1d5067c0ac211a7f8d942de1bc2e3fc62abd7f7b186a26520ad8148a9c71ae07'),
    ('1796669214556', '594d6736dc458dd019531d6033ffdda400d5e12f62233cf6c76bb0d3076e3d6f'),
    ('1796669214557', 'cfc73c407a8c0ff225f85e3ae971ac70b26b6997fed3eb068fa27a091de0bbd1'),
    ('1796669214558', '3727cb0952787a19a5e55221d614b93d9c1fbb9d5255719f2413e9d73f129eec'),
    ('1796669214559', 'dbc1e85d4aca2f14bca35d736846d15ebfbcd7c9eb90a61959fa872a408694b1'),
    ('1796669214560', 'aaa7235135d7b26676343f4876730ae0419229243363b5f91c2c4b7c9a605f3f'),
    ('1796669214561', '01fe6b45dc8f0899bcd6405fd38d2eb3eafacd5e9db7ec86272ce4bed2ec9ce6')
  ) AS e(w, h)
  LEFT JOIN drizzle.__drizzle_migrations m ON m.created_at::text = e.w
) x
UNION ALL
-- 2. Each feature's objects exist.
SELECT '0042 coach_pov_prepare_client', exists(SELECT 1 FROM pg_proc WHERE proname = 'coach_pov_prepare_client'), null
UNION ALL SELECT '0043 cleo_config', to_regclass('public.cleo_config') IS NOT NULL, null
UNION ALL SELECT '0043 cleo_config_versions', to_regclass('public.cleo_config_versions') IS NOT NULL, null
UNION ALL SELECT '0043 cleo_memories', to_regclass('public.cleo_memories') IS NOT NULL, null
UNION ALL SELECT '0043 cleo_config_save', exists(SELECT 1 FROM pg_proc WHERE proname = 'cleo_config_save'), null
UNION ALL SELECT '0044 activity_feed', exists(SELECT 1 FROM pg_proc WHERE proname = 'activity_feed'), null
UNION ALL SELECT '0045 chat_staff_direct_start(uuid,text,uuid)', to_regprocedure('public.chat_staff_direct_start(uuid,text,uuid)') IS NOT NULL, null
UNION ALL SELECT '0045 chat_staff_recipient_ok', exists(SELECT 1 FROM pg_proc WHERE proname = 'chat_staff_recipient_ok'), null
UNION ALL SELECT '0046 coach_meeting_settings', to_regclass('public.coach_meeting_settings') IS NOT NULL, null
UNION ALL SELECT '0046 coaching_session_forms', to_regclass('public.coaching_session_forms') IS NOT NULL, null
UNION ALL SELECT '0046 meeting_suggestions', to_regclass('public.meeting_suggestions') IS NOT NULL, null
UNION ALL SELECT '0046 coaching_sessions.deck', exists(SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'coaching_sessions' AND column_name = 'deck'), null
UNION ALL SELECT '0046 tg_pt_sessions_host_guard', exists(SELECT 1 FROM pg_proc WHERE proname = 'tg_pt_sessions_host_guard'), null
UNION ALL SELECT '0047 meeting-suggestions-tick job', exists(SELECT 1 FROM cron.job WHERE jobname = 'meeting-suggestions-tick'), null
UNION ALL
-- 3. Hook repoint: nothing left on the Lovable host; 41 jobs + 16 functions backed up.
SELECT 'no job on Lovable host', count(*) = 0, count(*)::text FROM cron.job WHERE strpos(command, 'lovable.app') > 0
UNION ALL SELECT 'no function on Lovable host', count(*) = 0, count(*)::text
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND strpos(p.prosrc, 'lovable.app') > 0
UNION ALL SELECT 'backup = 41 jobs', count(*) = 41, count(*)::text FROM public.hook_host_repoint_backup WHERE kind = 'cron'
UNION ALL SELECT 'backup = 16 functions', count(*) = 16, count(*)::text FROM public.hook_host_repoint_backup WHERE kind = 'function'
UNION ALL SELECT 'backup not readable by clients', NOT has_table_privilege('authenticated', 'public.hook_host_repoint_backup', 'SELECT'), null
UNION ALL
-- 4. Velocity functions unchanged (body hashes taken 2026-12-09; two compared without comments/whitespace).
SELECT 'velocity functions unchanged', count(*) = 3, string_agg(proname, ', ')
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND (
       (proname = 'velocity_worker_claim' AND md5(prosrc) = '14e182163bd126abbe8d8a2807111eff')
    OR (proname, md5(btrim(regexp_replace(regexp_replace(prosrc, '--[^\n]*', '', 'g'), '\s+', ' ', 'g')))) IN (
         ('_apply_video_velocity', '3393a0a27dca599285588dad73c4eac7'),
         ('velocity_worker_watch', '0eadf79f24ca0d83f6d8ab6701774ea9')));

-- 5. Per-object comparison with the before-snapshot (run separately):
-- SELECT 'cron' kind, coalesce(jobname, jobid::text) name,
--        md5(schedule||'|'||active::text||'|'||username||'|'||database) meta, md5(command) now
--   FROM cron.job WHERE strpos(command, 'https://jfeffect.com/') > 0
-- UNION ALL
-- SELECT 'function', p.oid::regprocedure::text,
--        md5(pg_get_userbyid(p.proowner)||'|'||p.prosecdef::text||'|'||coalesce(array_to_string(p.proconfig,','),'')||'|'||coalesce(p.proacl::text,'')),
--        md5(p.prosrc)
--   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--  WHERE n.nspname = 'public' AND strpos(p.prosrc, 'https://jfeffect.com/') > 0 ORDER BY 1, 2;
-- Every snapshot row: meta = meta_md5 and now = expected_after_md5.

-- 6. Jobs succeed after the switch (wait 15-30 min, then):
-- SELECT status, count(*) FROM cron.job_run_details WHERE start_time > now() - interval '30 minutes' GROUP BY 1;
-- SELECT status_code, count(*) FROM net._http_response WHERE created > now() - interval '30 minutes' GROUP BY 1;
