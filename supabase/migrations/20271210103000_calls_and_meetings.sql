-- Calls & Meetings (Dec 2 2026, docs/COACHING_SESSIONS.md "Calls & Meetings").
--
-- One meeting record (coaching_sessions) that a booking, a presentation and
-- forms all attach to, instead of three systems:
--   * coaching_sessions grows the presentation (deck: slides the coach edits,
--     coach edits protected from refreshes and Cleo), what the meeting is for
--     (purpose), when a linked form changed after the plan was made
--     (form_updates_at) and the suggestion it came from (suggestion_id).
--   * coaching_session_forms: forms linked to a meeting (sent from it, or a
--     prior submission or check-in linked to it), with status and reminders.
--     A submission marks its link and the meeting (a trigger), so the plan is
--     refreshed (merged, coach edits kept) and the coach told.
--   * meeting_suggestions: Cleo's suggested meetings, written by the server,
--     with the coach's answer (snooze, dismiss, prepared, booked) kept so the
--     same suggestion never nags twice.
--   * coach_meeting_settings: each coach's own way of meeting (method, length,
--     business phone, who calls, location, link, hours, time zone, reminders).
--   * pt_sessions: the host coach (filled from the assigned coach), how the
--     call happens (meet / phone / in person / custom link), a custom link,
--     who dials and which Google account holds its event (gcal_account), all
--     set only by the server or an admin (pt_sessions_host_guard); a move or
--     cancel of the booking moves or cancels its meeting at once (a trigger),
--     not at the next refresh, and a cancel undone reopens it.
--
-- Clients read none of the new tables. Staff read their own clients' rows
-- (coached_client_ids()), admins all; every write is the server's.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1. Suggestions first (coaching_sessions points at them) ---------------------
CREATE TABLE IF NOT EXISTS public.meeting_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  coach_user_id uuid,
  kind text NOT NULL CHECK (kind IN (
    'included_calls', 'competition', 'onboarding', 'cadence', 'program_end',
    'concern', 'followup', 'handling', 'nutrition_review', 'lifestyle')),
  -- one open suggestion per key (client + kind + what it's about)
  dedupe_key text NOT NULL CHECK (char_length(dedupe_key) BETWEEN 3 AND 200),
  -- what triggered it, hashed: the same inputs never re-suggest after a dismissal
  fingerprint text CHECK (fingerprint IS NULL OR char_length(fingerprint) <= 80),
  level text NOT NULL DEFAULT 'call' CHECK (level IN ('touch_base', 'call')),
  purpose text NOT NULL CHECK (char_length(btrim(purpose)) BETWEEN 2 AND 200),
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(reasons) = 'array'),
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(evidence) = 'array'),
  minutes integer CHECK (minutes IS NULL OR minutes BETWEEN 5 AND 120),
  window_from date,
  window_to date,
  timing text CHECK (timing IS NULL OR char_length(timing) <= 200),
  form_id uuid REFERENCES public.nf_forms(id) ON DELETE SET NULL,
  form_reason text CHECK (form_reason IS NULL OR char_length(form_reason) <= 300),
  priority integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'snoozed', 'dismissed', 'prepared', 'booked', 'expired')),
  snooze_until date,
  -- the pre-built meeting (a coaching_sessions row with its plan and presentation)
  session_id uuid,
  decided_by uuid,
  decided_at timestamptz,
  dismiss_reason text CHECK (dismiss_reason IS NULL OR char_length(dismiss_reason) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS meeting_suggestions_open_key
  ON public.meeting_suggestions (dedupe_key) WHERE status IN ('open', 'snoozed');
CREATE INDEX IF NOT EXISTS meeting_suggestions_coach_idx
  ON public.meeting_suggestions (coach_user_id, status);
CREATE INDEX IF NOT EXISTS meeting_suggestions_client_idx
  ON public.meeting_suggestions (client_id, status, created_at DESC);

-- 2. The meeting record --------------------------------------------------------
ALTER TABLE public.coaching_sessions
  ADD COLUMN IF NOT EXISTS deck jsonb,
  ADD COLUMN IF NOT EXISTS deck_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS purpose text,
  ADD COLUMN IF NOT EXISTS form_updates_at timestamptz,
  ADD COLUMN IF NOT EXISTS suggestion_id uuid;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'coaching_sessions_purpose_len') THEN
    ALTER TABLE public.coaching_sessions
      ADD CONSTRAINT coaching_sessions_purpose_len CHECK (purpose IS NULL OR char_length(purpose) <= 200);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'coaching_sessions_deck_object') THEN
    ALTER TABLE public.coaching_sessions
      ADD CONSTRAINT coaching_sessions_deck_object CHECK (deck IS NULL OR jsonb_typeof(deck) = 'object');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'coaching_sessions_suggestion_fk') THEN
    ALTER TABLE public.coaching_sessions
      ADD CONSTRAINT coaching_sessions_suggestion_fk FOREIGN KEY (suggestion_id)
      REFERENCES public.meeting_suggestions(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'meeting_suggestions_session_fk') THEN
    ALTER TABLE public.meeting_suggestions
      ADD CONSTRAINT meeting_suggestions_session_fk FOREIGN KEY (session_id)
      REFERENCES public.coaching_sessions(id) ON DELETE SET NULL;
  END IF;
END $$;
-- the workspace's lists: upcoming by time, everything by status
CREATE INDEX IF NOT EXISTS coaching_sessions_schedule_idx
  ON public.coaching_sessions (status, scheduled_at);
CREATE INDEX IF NOT EXISTS coaching_sessions_coach_idx
  ON public.coaching_sessions (coach_user_id, status, created_at DESC);

-- 3. Forms linked to a meeting -------------------------------------------------
CREATE TABLE IF NOT EXISTS public.coaching_session_forms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.coaching_sessions(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  form_id uuid REFERENCES public.nf_forms(id) ON DELETE SET NULL,
  -- native: an nf form; checkin: a weekly check-in (messenger_checkins)
  source text NOT NULL DEFAULT 'native' CHECK (source IN ('native', 'checkin')),
  -- sent: asked from this meeting; prior: an answer already on file, linked
  kind text NOT NULL DEFAULT 'sent' CHECK (kind IN ('sent', 'prior')),
  status text NOT NULL DEFAULT 'sent'
    CHECK (status IN ('sent', 'in_progress', 'submitted', 'reviewed', 'cancelled')),
  required boolean NOT NULL DEFAULT false,
  submission_id uuid REFERENCES public.nf_submissions(id) ON DELETE SET NULL,
  checkin_id uuid REFERENCES public.messenger_checkins(id) ON DELETE SET NULL,
  note text CHECK (note IS NULL OR char_length(note) <= 600),
  sent_at timestamptz,
  sent_by uuid,
  message_id uuid,
  reminders_enabled boolean NOT NULL DEFAULT true,
  reminder_count integer NOT NULL DEFAULT 0,
  last_reminded_at timestamptz,
  submitted_at timestamptz,
  answers_updated_at timestamptz,
  answers_seen_at timestamptz,
  -- answers arrived (or changed) after the plan was made: the coach is told once
  updates_available boolean NOT NULL DEFAULT false,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (source <> 'native' OR form_id IS NOT NULL OR status = 'cancelled'),
  CHECK (source <> 'checkin' OR checkin_id IS NOT NULL OR status = 'cancelled')
);
CREATE UNIQUE INDEX IF NOT EXISTS coaching_session_forms_one_form
  ON public.coaching_session_forms (session_id, form_id)
  WHERE source = 'native' AND status <> 'cancelled';
CREATE UNIQUE INDEX IF NOT EXISTS coaching_session_forms_one_checkin
  ON public.coaching_session_forms (session_id, checkin_id)
  WHERE source = 'checkin' AND status <> 'cancelled';
CREATE INDEX IF NOT EXISTS coaching_session_forms_open_idx
  ON public.coaching_session_forms (client_id, form_id)
  WHERE status IN ('sent', 'in_progress', 'submitted');
CREATE INDEX IF NOT EXISTS coaching_session_forms_session_idx
  ON public.coaching_session_forms (session_id);

-- 4. Each coach's way of meeting ----------------------------------------------
CREATE TABLE IF NOT EXISTS public.coach_meeting_settings (
  coach_id uuid PRIMARY KEY REFERENCES public.coaches(id) ON DELETE CASCADE,
  preferred_method text NOT NULL DEFAULT 'meet'
    CHECK (preferred_method IN ('meet', 'phone', 'in_person', 'custom')),
  default_minutes integer NOT NULL DEFAULT 30 CHECK (default_minutes BETWEEN 10 AND 120),
  durations jsonb NOT NULL DEFAULT '[15, 30, 45, 60]'::jsonb CHECK (jsonb_typeof(durations) = 'array'),
  business_phone text CHECK (business_phone IS NULL OR char_length(business_phone) <= 40),
  phone_direction text NOT NULL DEFAULT 'coach_calls'
    CHECK (phone_direction IN ('coach_calls', 'client_calls')),
  in_person_location text CHECK (in_person_location IS NULL OR char_length(in_person_location) <= 300),
  custom_url text CHECK (custom_url IS NULL OR (char_length(custom_url) <= 500 AND custom_url ~* '^https://')),
  timezone text CHECK (timezone IS NULL OR char_length(timezone) <= 64),
  work_days jsonb NOT NULL DEFAULT '[1, 2, 3, 4, 5]'::jsonb CHECK (jsonb_typeof(work_days) = 'array'),
  day_start time NOT NULL DEFAULT '09:00',
  day_end time NOT NULL DEFAULT '17:00',
  buffer_minutes integer NOT NULL DEFAULT 10 CHECK (buffer_minutes BETWEEN 0 AND 120),
  reminder_minutes integer NOT NULL DEFAULT 15 CHECK (reminder_minutes BETWEEN 0 AND 1440),
  form_reminders boolean NOT NULL DEFAULT true,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (day_end > day_start)
);

-- 5. How a booked call happens, and who hosts it -------------------------------
ALTER TABLE public.pt_sessions
  ADD COLUMN IF NOT EXISTS host_coach_id uuid,
  ADD COLUMN IF NOT EXISTS meeting_method text,
  ADD COLUMN IF NOT EXISTS join_url text,
  ADD COLUMN IF NOT EXISTS phone_direction text,
  -- which Google account holds the booking's event: 'workspace' (the business
  -- workspace connector) or 'own:<coaches.id>' (that coach's own Google). NULL
  -- with a google_event_id is 'workspace' (every event made before this). Only
  -- the sync (service role) and admins change it (pt_sessions_host_guard).
  ADD COLUMN IF NOT EXISTS gcal_account text;
-- a hard-deleted booking's event leaves the account that holds it
ALTER TABLE public.pt_session_gcal_deletes
  ADD COLUMN IF NOT EXISTS gcal_account text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pt_sessions_host_coach_fk') THEN
    ALTER TABLE public.pt_sessions
      ADD CONSTRAINT pt_sessions_host_coach_fk FOREIGN KEY (host_coach_id)
      REFERENCES public.coaches(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pt_sessions_meeting_method_check') THEN
    ALTER TABLE public.pt_sessions
      ADD CONSTRAINT pt_sessions_meeting_method_check
      CHECK (meeting_method IS NULL OR meeting_method IN ('meet', 'phone', 'in_person', 'custom'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pt_sessions_join_url_check') THEN
    ALTER TABLE public.pt_sessions
      ADD CONSTRAINT pt_sessions_join_url_check
      CHECK (join_url IS NULL OR (char_length(join_url) <= 500 AND join_url ~* '^https://'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pt_sessions_phone_direction_check') THEN
    ALTER TABLE public.pt_sessions
      ADD CONSTRAINT pt_sessions_phone_direction_check
      CHECK (phone_direction IS NULL OR phone_direction IN ('coach_calls', 'client_calls'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pt_sessions_gcal_account_check') THEN
    ALTER TABLE public.pt_sessions
      ADD CONSTRAINT pt_sessions_gcal_account_check
      CHECK (gcal_account IS NULL OR gcal_account = 'workspace' OR gcal_account ~ '^own:[0-9a-f-]{36}$');
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS pt_sessions_host_idx ON public.pt_sessions (host_coach_id, starts_at)
  WHERE host_coach_id IS NOT NULL;

-- a hard-deleted booking's event is queued with the Google account that holds it
CREATE OR REPLACE FUNCTION public.tg_pt_session_gcal_delete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF OLD.google_event_id IS NOT NULL THEN
    INSERT INTO public.pt_session_gcal_deletes (google_event_id, google_calendar_id, gcal_account)
    VALUES (OLD.google_event_id, OLD.google_calendar_id, OLD.gcal_account);
  END IF;
  RETURN OLD;
END;
$$;

-- a new booking's host is the client's coach unless the booking named one
-- (every insert path keeps working; nothing existing is rewritten)
CREATE OR REPLACE FUNCTION public.tg_pt_sessions_host_default()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.host_coach_id IS NULL AND NEW.client_id IS NOT NULL THEN
    SELECT c.assigned_coach_id INTO NEW.host_coach_id FROM public.clients c WHERE c.id = NEW.client_id;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS pt_sessions_host_default ON public.pt_sessions;
CREATE TRIGGER pt_sessions_host_default BEFORE INSERT ON public.pt_sessions
  FOR EACH ROW EXECUTE FUNCTION public.tg_pt_sessions_host_default();

-- Who hosts a call and how it happens are set only by the server (bookMeeting,
-- linkGoogleCall, the Google sync: the service role, auth.uid() NULL) or an
-- admin. The Google sync uses the host's own Google (their OAuth token) for a
-- call they host, so a coach writing a booking straight through the API (the
-- old "Coach manage assigned pt_sessions" policy) must never name another
-- coach as host, nor set the method, link, who dials or the Google account.
-- A coach's own booking keeps working: no host (filled from the client's
-- coach, pt_sessions_host_default, which fires first) or themselves, and
-- moves, cancels and notes never touch these columns.
CREATE OR REPLACE FUNCTION public.tg_pt_sessions_host_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  uid uuid := (SELECT auth.uid());
BEGIN
  IF uid IS NULL OR (SELECT public.has_role(uid, 'admin')) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.host_coach_id IS NOT NULL
       AND NEW.host_coach_id IS DISTINCT FROM (SELECT c.assigned_coach_id FROM public.clients c WHERE c.id = NEW.client_id)
       AND NEW.host_coach_id IS DISTINCT FROM (SELECT public.current_coach_id()) THEN
      RAISE EXCEPTION 'Only an admin can book a call another coach hosts.'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.meeting_method IS NOT NULL OR NEW.join_url IS NOT NULL
       OR NEW.phone_direction IS NOT NULL OR NEW.gcal_account IS NOT NULL THEN
      RAISE EXCEPTION 'How a call happens is set when it''s booked from Meetings.'
        USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.host_coach_id IS DISTINCT FROM OLD.host_coach_id
     OR NEW.meeting_method IS DISTINCT FROM OLD.meeting_method
     OR NEW.join_url IS DISTINCT FROM OLD.join_url
     OR NEW.phone_direction IS DISTINCT FROM OLD.phone_direction
     OR NEW.gcal_account IS DISTINCT FROM OLD.gcal_account
     -- an event in a coach's own Google is only ever pointed at by the sync
     OR (OLD.gcal_account LIKE 'own:%' AND (
           NEW.google_event_id IS DISTINCT FROM OLD.google_event_id
        OR NEW.google_calendar_id IS DISTINCT FROM OLD.google_calendar_id)) THEN
    RAISE EXCEPTION 'Only an admin can change who hosts a call or how it happens.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS pt_sessions_host_guard ON public.pt_sessions;
CREATE TRIGGER pt_sessions_host_guard BEFORE INSERT OR UPDATE ON public.pt_sessions
  FOR EACH ROW EXECUTE FUNCTION public.tg_pt_sessions_host_guard();

-- a moved or cancelled booking moves or cancels its meeting now (the refresh
-- used to catch it up to 3 hours later); a meeting that's live or done is never
-- touched. A cancel undone (back to Scheduled) reopens the meeting it cancelled,
-- the coach's plan, deck and notes with it, unless another meeting holds the call.
CREATE OR REPLACE FUNCTION public.tg_pt_sessions_meeting_follow()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  reopen uuid;
BEGIN
  IF NEW.status = 'Scheduled' AND OLD.status IN ('Cancelled', 'Rescheduled')
     AND NOT EXISTS (
       SELECT 1 FROM public.coaching_sessions
        WHERE pt_session_id = NEW.id AND status <> 'cancelled') THEN
    SELECT id INTO reopen
      FROM public.coaching_sessions
     WHERE pt_session_id = NEW.id AND status = 'cancelled'
     ORDER BY updated_at DESC, created_at DESC
     LIMIT 1;
    IF reopen IS NOT NULL THEN
      BEGIN
        UPDATE public.coaching_sessions
           SET status = 'ready', scheduled_at = NEW.starts_at, prep_refreshed_at = NULL
         WHERE id = reopen AND status = 'cancelled';
      EXCEPTION WHEN unique_violation THEN
        NULL; -- another meeting took the call meanwhile: the booking still goes back
      END;
    END IF;
  END IF;
  IF NEW.starts_at IS DISTINCT FROM OLD.starts_at THEN
    UPDATE public.coaching_sessions
       SET scheduled_at = NEW.starts_at
     WHERE pt_session_id = NEW.id
       AND status IN ('preparing', 'ready')
       AND scheduled_at IS DISTINCT FROM NEW.starts_at;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('Cancelled', 'Rescheduled') THEN
    UPDATE public.coaching_sessions
       SET status = 'cancelled'
     WHERE pt_session_id = NEW.id AND status IN ('preparing', 'ready');
  END IF;
  RETURN NULL;
END;
$$;
-- starts_at is worked out by tg_pt_session_compute_ts (a BEFORE trigger) from the
-- date, times and zone, which is all a move ever sets; a column list only sees
-- the columns in the UPDATE, so the inputs are listed too
DROP TRIGGER IF EXISTS pt_sessions_meeting_follow ON public.pt_sessions;
CREATE TRIGGER pt_sessions_meeting_follow
  AFTER UPDATE OF session_date, start_time, end_time, timezone, starts_at, status ON public.pt_sessions
  FOR EACH ROW EXECUTE FUNCTION public.tg_pt_sessions_meeting_follow();

-- 6. A linked form answered: its link, and the meeting, know at once ----------
-- The plan itself is refreshed by the server (refreshMeeting merges it, the
-- coach's edits kept): this only marks the link and wakes the refresh
-- (prep_refreshed_at = NULL makes coaching_sessions_due() true).
-- Only a real submit or a change to the answers counts: a coach reviewing it
-- (pending_review -> reviewed) changes nothing about the meeting. A one-off
-- answer is claimed only by the send it belongs to, the newest send of that
-- form at or before it came in (meeting-forms.ts ownerOf), so two meetings
-- never share one answer; a form the athlete keeps updating (allow_updates)
-- is one living copy every meeting that asked for it reads.
CREATE OR REPLACE FUNCTION public.tg_nf_submissions_meeting_forms()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  ids uuid[];
  keeps_updating boolean;
BEGIN
  IF NEW.submitted_at IS NULL OR NEW.status = 'in_progress' OR NEW.form_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.submitted_at IS NOT DISTINCT FROM OLD.submitted_at
     AND NEW.answers_updated_at IS NOT DISTINCT FROM OLD.answers_updated_at
     AND OLD.status IS DISTINCT FROM 'in_progress' THEN
    RETURN NULL;
  END IF;
  keeps_updating := coalesce((SELECT f.allow_updates FROM public.nf_forms f WHERE f.id = NEW.form_id), false);
  WITH hit AS (
    UPDATE public.coaching_session_forms l
       SET status = CASE WHEN l.status = 'reviewed' AND l.submission_id = NEW.id THEN 'reviewed' ELSE 'submitted' END,
           submission_id = NEW.id,
           submitted_at = NEW.submitted_at,
           answers_updated_at = coalesce(NEW.answers_updated_at, NEW.submitted_at),
           updates_available = true,
           updated_at = now()
      FROM public.coaching_sessions s
     WHERE s.id = l.session_id
       AND s.status IN ('preparing', 'ready', 'live')
       AND l.client_id = NEW.client_id
       AND l.form_id = NEW.form_id
       AND l.source = 'native'
       AND l.kind = 'sent'
       AND l.status IN ('sent', 'in_progress', 'submitted', 'reviewed')
       AND (l.submission_id IS NULL OR l.submission_id = NEW.id)
       AND (l.sent_at IS NULL OR l.sent_at <= NEW.submitted_at + interval '1 minute')
       AND (keeps_updating OR NOT EXISTS (
             SELECT 1 FROM public.coaching_session_forms o
              WHERE o.client_id = NEW.client_id
                AND o.form_id = NEW.form_id
                AND o.source = 'native'
                AND o.kind = 'sent'
                AND o.status <> 'cancelled'
                AND o.id <> l.id
                AND o.sent_at <= NEW.submitted_at + interval '1 minute'
                AND (o.sent_at > l.sent_at OR (o.sent_at = l.sent_at AND o.id < l.id))))
    RETURNING l.session_id
  )
  SELECT array_agg(DISTINCT session_id) INTO ids FROM hit;
  IF ids IS NOT NULL THEN
    UPDATE public.coaching_sessions
       SET form_updates_at = now(), prep_refreshed_at = NULL
     WHERE id = ANY (ids);
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS nf_submissions_meeting_forms ON public.nf_submissions;
CREATE TRIGGER nf_submissions_meeting_forms
  AFTER INSERT OR UPDATE OF submitted_at, answers_updated_at, status ON public.nf_submissions
  FOR EACH ROW EXECUTE FUNCTION public.tg_nf_submissions_meeting_forms();

-- 7. updated_at ----------------------------------------------------------------
DROP TRIGGER IF EXISTS meeting_suggestions_touch ON public.meeting_suggestions;
CREATE TRIGGER meeting_suggestions_touch BEFORE UPDATE ON public.meeting_suggestions
  FOR EACH ROW EXECUTE FUNCTION public.tg_coaching_sessions_touch();
DROP TRIGGER IF EXISTS coaching_session_forms_touch ON public.coaching_session_forms;
CREATE TRIGGER coaching_session_forms_touch BEFORE UPDATE ON public.coaching_session_forms
  FOR EACH ROW EXECUTE FUNCTION public.tg_coaching_sessions_touch();
DROP TRIGGER IF EXISTS coach_meeting_settings_touch ON public.coach_meeting_settings;
CREATE TRIGGER coach_meeting_settings_touch BEFORE UPDATE ON public.coach_meeting_settings
  FOR EACH ROW EXECUTE FUNCTION public.tg_coaching_sessions_touch();

-- 8. Access: staff read their own clients'; a coach reads their own settings ----
-- Supabase's default table grants include TRUNCATE, which bypasses row policies.
REVOKE ALL ON public.coaching_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.coaching_sessions TO authenticated;
GRANT ALL ON public.coaching_sessions TO service_role;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['meeting_suggestions', 'coaching_session_forms']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "Staff read their clients" ON public.%I', t);
    EXECUTE format(
      'CREATE POLICY "Staff read their clients" ON public.%I FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), ''admin'')) OR client_id IN (SELECT public.coached_client_ids()))',
      t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $$;

ALTER TABLE public.coach_meeting_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Coach reads own meeting settings" ON public.coach_meeting_settings;
CREATE POLICY "Coach reads own meeting settings" ON public.coach_meeting_settings
  FOR SELECT TO authenticated USING (
    (SELECT public.has_role((SELECT auth.uid()), 'admin'))
    OR coach_id = (SELECT public.current_coach_id())
  );
REVOKE ALL ON public.coach_meeting_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.coach_meeting_settings TO authenticated;
GRANT ALL ON public.coach_meeting_settings TO service_role;

-- 9. Suggestions and form reminders: an hourly sweep (:23, off the busy minutes) --
DO $$
BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'meeting-suggestions-tick';
  PERFORM cron.schedule(
    'meeting-suggestions-tick',
    '23 * * * *',
    $cmd$
    SELECT net.http_post(
      url := 'https://project--5f1f340c-5afa-4262-90c8-1f9406568c6c.lovable.app/api/public/hooks/meeting-suggestions-tick',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-hook-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_hook_secret')),
      body := '{}'::jsonb,
      timeout_milliseconds := 120000
    ) WHERE EXISTS (SELECT 1 FROM public.clients WHERE service_tier = 'coaching' AND coalesce(archived, false) = false);
    $cmd$
  );
END $$;

-- Release the new relations and columns to the API on commit.
NOTIFY pgrst, 'reload schema';
COMMIT;
