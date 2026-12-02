-- 20271206090000_calls_and_meetings.sql: what the triggers do, who reads what.
\set ON_ERROR_STOP 1

-- A booking's host defaults to the client's coach; a named host is kept.
insert into pt_sessions (id, client_id, starts_at) values
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000c1', now() + interval '2 days');
insert into pt_sessions (id, client_id, starts_at, host_coach_id) values
  ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000c1', now() + interval '3 days', '00000000-0000-0000-0000-0000000000b1');
do $$ begin
  assert (select host_coach_id from pt_sessions where id = '00000000-0000-0000-0000-0000000000e1') = '00000000-0000-0000-0000-0000000000a1', 'host defaults to the assigned coach';
  assert (select host_coach_id from pt_sessions where id = '00000000-0000-0000-0000-0000000000e2') = '00000000-0000-0000-0000-0000000000b1', 'a named host is kept';
end $$;
select 'ok: host default' as result;

-- How the call happens: only the known methods, a custom link only over https.
do $$ begin
  begin
    update pt_sessions set meeting_method = 'zoom' where id = '00000000-0000-0000-0000-0000000000e1';
    assert false, 'an unknown method is refused';
  exception when check_violation then null; end;
  begin
    update pt_sessions set join_url = 'http://example.com/x' where id = '00000000-0000-0000-0000-0000000000e1';
    assert false, 'a link that is not https is refused';
  exception when check_violation then null; end;
  update pt_sessions set meeting_method = 'custom', join_url = 'https://zoom.us/j/123' where id = '00000000-0000-0000-0000-0000000000e1';
end $$;
select 'ok: method checks' as result;

-- A moved booking moves its meeting; a cancelled one cancels it; a finished meeting is never touched.
insert into coaching_sessions (id, client_id, pt_session_id, status, scheduled_at) values
  ('00000000-0000-0000-0000-0000000005e1', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1', 'ready',
   (select starts_at from pt_sessions where id = '00000000-0000-0000-0000-0000000000e1'));
insert into coaching_sessions (id, client_id, pt_session_id, status, scheduled_at) values
  ('00000000-0000-0000-0000-0000000005e2', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2', 'done',
   (select starts_at from pt_sessions where id = '00000000-0000-0000-0000-0000000000e2'));
update pt_sessions set starts_at = now() + interval '5 days' where id = '00000000-0000-0000-0000-0000000000e1';
update pt_sessions set starts_at = now() + interval '6 days' where id = '00000000-0000-0000-0000-0000000000e2';
do $$ begin
  assert (select scheduled_at from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e1')
       = (select starts_at from pt_sessions where id = '00000000-0000-0000-0000-0000000000e1'), 'the meeting moved with its booking';
  assert (select scheduled_at from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e2')
       <> (select starts_at from pt_sessions where id = '00000000-0000-0000-0000-0000000000e2'), 'a done meeting keeps its time';
end $$;
update pt_sessions set status = 'Cancelled' where id = '00000000-0000-0000-0000-0000000000e2';
do $$ begin
  assert (select status from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e2') = 'done', 'a done meeting is never cancelled';
end $$;
insert into pt_sessions (id, client_id, starts_at) values
  ('00000000-0000-0000-0000-0000000000e3', '00000000-0000-0000-0000-0000000000c1', now() + interval '7 days');
insert into coaching_sessions (id, client_id, pt_session_id, status) values
  ('00000000-0000-0000-0000-0000000005e6', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e3', 'ready');
update pt_sessions set status = 'Cancelled' where id = '00000000-0000-0000-0000-0000000000e3';
do $$ begin
  assert (select status from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e6') = 'cancelled', 'a cancelled booking cancels its upcoming meeting';
end $$;
select 'ok: booking follow' as result;

-- A linked form answered marks its link and wakes the meeting's refresh.
insert into coaching_sessions (id, client_id, status, scheduled_at, prep_refreshed_at) values
  ('00000000-0000-0000-0000-0000000005e3', '00000000-0000-0000-0000-0000000000c1', 'ready', now() + interval '4 days', now()),
  ('00000000-0000-0000-0000-0000000005e4', '00000000-0000-0000-0000-0000000000c1', 'done', now() - interval '1 day', now());
insert into coaching_session_forms (id, session_id, client_id, form_id, sent_at) values
  ('00000000-0000-0000-0000-00000000f101', '00000000-0000-0000-0000-0000000005e3', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000f001', now() - interval '1 hour'),
  ('00000000-0000-0000-0000-00000000f102', '00000000-0000-0000-0000-0000000005e4', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000f001', now() - interval '2 days');
-- a draft changes nothing
insert into nf_submissions (id, form_id, client_id, status) values
  ('00000000-0000-0000-0000-00000000f201', '00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-0000000000c1', 'in_progress');
do $$ begin
  assert (select status from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f101') = 'sent', 'a draft leaves the link as sent';
end $$;
update nf_submissions set status = 'pending_review', submitted_at = now() where id = '00000000-0000-0000-0000-00000000f201';
do $$ begin
  assert (select status from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f101') = 'submitted', 'the open meeting''s link is submitted';
  assert (select submission_id from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f101') = '00000000-0000-0000-0000-00000000f201', 'the link names its submission';
  assert (select updates_available from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f101'), 'the coach has updates to review';
  assert (select form_updates_at is not null and prep_refreshed_at is null from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e3'), 'the meeting is due a refresh';
  assert (select status from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f102') = 'sent', 'a finished meeting''s link is left alone';
  assert (select prep_refreshed_at is not null from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e4'), 'a finished meeting is not woken';
end $$;
-- a meeting that asked after the answer came in does not claim it
insert into coaching_sessions (id, client_id, status, scheduled_at) values
  ('00000000-0000-0000-0000-0000000005e5', '00000000-0000-0000-0000-0000000000c1', 'ready', now() + interval '9 days');
insert into coaching_session_forms (id, session_id, client_id, form_id, sent_at) values
  ('00000000-0000-0000-0000-00000000f103', '00000000-0000-0000-0000-0000000005e5', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000f001', now() + interval '1 hour');
update nf_submissions set answers_updated_at = now() where id = '00000000-0000-0000-0000-00000000f201';
do $$ begin
  assert (select status from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f103') = 'sent', 'a later ask is not answered by an earlier submission';
end $$;
-- one open link per form per meeting
do $$ begin
  begin
    insert into coaching_session_forms (session_id, client_id, form_id, sent_at) values
      ('00000000-0000-0000-0000-0000000005e3', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000f001', now());
    assert false, 'a second open link for the same form is refused';
  exception when unique_violation then null; end;
end $$;
select 'ok: form links' as result;

-- One open suggestion per key; a dismissed one frees the key.
insert into meeting_suggestions (client_id, kind, dedupe_key, purpose) values
  ('00000000-0000-0000-0000-0000000000c1', 'cadence', 'c1:cadence', 'Progress review');
do $$ begin
  begin
    insert into meeting_suggestions (client_id, kind, dedupe_key, purpose) values
      ('00000000-0000-0000-0000-0000000000c1', 'cadence', 'c1:cadence', 'Progress review');
    assert false, 'a duplicate open suggestion is refused';
  exception when unique_violation then null; end;
end $$;
update meeting_suggestions set status = 'dismissed' where dedupe_key = 'c1:cadence';
insert into meeting_suggestions (client_id, kind, dedupe_key, purpose) values
  ('00000000-0000-0000-0000-0000000000c2', 'cadence', 'c1:cadence', 'Progress review');
select 'ok: suggestions' as result;

insert into coach_meeting_settings (coach_id, business_phone) values
  ('00000000-0000-0000-0000-0000000000a1', '+1 204 555 0101'),
  ('00000000-0000-0000-0000-0000000000b1', '+1 204 555 0202');
do $$ begin
  begin
    insert into coach_meeting_settings (coach_id, custom_url) values ('00000000-0000-0000-0000-0000000000a1', 'ftp://x');
    assert false;
  exception when check_violation or unique_violation then null; end;
end $$;

-- Who reads what: a coach their own clients, the admin everyone, a client nothing.
set role authenticated;
update auth_ctx set uid = '00000000-0000-0000-0000-00000000a0a1';
do $$ begin
  assert (select count(*) from coaching_session_forms) = 3, 'Ana reads her client''s links';
  assert (select count(*) from meeting_suggestions) = 1, 'Ana reads her client''s suggestion only';
  assert (select count(*) from coach_meeting_settings) = 1, 'Ana reads her own settings only';
  begin
    insert into coaching_session_forms (session_id, client_id, form_id) values
      ('00000000-0000-0000-0000-0000000005e3', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000f001');
    assert false, 'staff never write links directly';
  exception when insufficient_privilege then null; end;
  begin
    update meeting_suggestions set status = 'dismissed';
    assert false, 'staff never write suggestions directly';
  exception when insufficient_privilege then null; end;
end $$;
update auth_ctx set uid = '00000000-0000-0000-0000-00000000b0b1';
do $$ begin
  assert (select count(*) from coaching_session_forms) = 0, 'Ben reads none of Ana''s client''s links';
  assert (select count(*) from meeting_suggestions) = 1, 'Ben reads his own client''s suggestion';
end $$;
update auth_ctx set uid = '00000000-0000-0000-0000-0000000000ad';
do $$ begin
  assert (select count(*) from coach_meeting_settings) = 2, 'the admin reads every coach''s settings';
  assert (select count(*) from meeting_suggestions) = 2, 'the admin reads every suggestion';
end $$;
update auth_ctx set uid = '00000000-0000-0000-0000-00000000c0c1';
do $$ begin
  assert (select count(*) from coaching_session_forms) = 0, 'a client reads no links';
  assert (select count(*) from meeting_suggestions) = 0, 'a client reads no suggestions';
  assert (select count(*) from coach_meeting_settings) = 0, 'a client reads no coach settings';
end $$;
-- a client's own submission still fires the trigger (it writes as the definer)
insert into nf_submissions (id, form_id, client_id, status, submitted_at) values
  ('00000000-0000-0000-0000-00000000f202', '00000000-0000-0000-0000-00000000f001', '00000000-0000-0000-0000-0000000000c1', 'pending_review', now() + interval '2 hours');
reset role;
do $$ begin
  assert (select status from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f103') = 'submitted', 'a client''s submission marks the link through the trigger';
end $$;
select 'ok: access' as result;

-- The hourly sweep is scheduled once, off the busy minutes, and asks first.
do $$ begin
  assert (select count(*) from cron.job where jobname = 'meeting-suggestions-tick') = 1, 'one schedule';
  assert (select schedule from cron.job where jobname = 'meeting-suggestions-tick') = '23 * * * *', 'at :23';
  assert (select command from cron.job where jobname = 'meeting-suggestions-tick') like '%timeout_milliseconds%', 'it says how long it waits';
end $$;
select 'ok: schedule' as result;
select 'passed' as result;
