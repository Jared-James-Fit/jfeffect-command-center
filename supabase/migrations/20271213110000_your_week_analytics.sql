-- The existing pulse stores only a controlled event label and duration.
CREATE OR REPLACE FUNCTION public.bi_event_names()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$ SELECT ARRAY['web_vital', 'js_error', 'request_failed', 'page_not_found', 'workout_recap', 'weekly_checkin']::text[] $$;
