-- 20271210103000_calls_and_meetings.sql: what the triggers do, who reads what.
\set ON_ERROR_STOP 1

-- Existing history remains in place, and saves round-trip through the new schema.
do $$
begin
  assert (select count(*) from public.coaching_sessions where id = '00000000-0000-0000-0000-000000009001'
    and status = 'done' and purpose is null and deck is null) = 1, 'the migration preserves pre-existing meetings';
  assert not has_table_privilege('anon', 'public.coaching_sessions', 'SELECT'), 'anonymous cannot read meetings';
  assert not has_table_privilege('authenticated', 'public.coaching_sessions', 'TRUNCATE'), 'RLS cannot be bypassed with truncate';
  assert not has_table_privilege('authenticated', 'public.coaching_sessions', 'UPDATE'), 'writes are server-only';
  assert has_table_privilege('service_role', 'public.coaching_sessions', 'UPDATE'), 'server can persist meetings';
end $$;
set role service_role;
update public.coaching_sessions
  set purpose = 'Review training', deck = '{"v":1,"slides":[]}'::jsonb
  where id = '00000000-0000-0000-0000-000000009001';
reset role;
do $$
begin
  assert exists(select 1 from public.coaching_sessions where id = '00000000-0000-0000-0000-000000009001'
    and purpose = 'Review training' and deck->'slides' = '[]'::jsonb), 'purpose and deck persist';
end $$;
select 'ok: existing meeting, permissions and round-trip' as result;

-- A booking's host defaults to the client's coach; a named host is kept.
insert into pt_sessions (id, client_id, session_date, start_time, end_time) values
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000c1', current_date + 2, '10:00', '10:30');
insert into pt_sessions (id, client_id, session_date, start_time, end_time, host_coach_id) values
  ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000c1', current_date + 3, '11:00', '11:30', '00000000-0000-0000-0000-0000000000b1');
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
-- Every move sets the date or times only (starts_at is the compute trigger's), as the app's moves do.
insert into coaching_sessions (id, client_id, pt_session_id, status, scheduled_at) values
  ('00000000-0000-0000-0000-0000000005e1', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e1', 'ready',
   (select starts_at from pt_sessions where id = '00000000-0000-0000-0000-0000000000e1'));
insert into coaching_sessions (id, client_id, pt_session_id, status, scheduled_at) values
  ('00000000-0000-0000-0000-0000000005e2', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e2', 'done',
   (select starts_at from pt_sessions where id = '00000000-0000-0000-0000-0000000000e2'));
create temp table before_move as select starts_at from pt_sessions where id = '00000000-0000-0000-0000-0000000000e1';
-- answerSessionChange's approve: the date and times, never status or starts_at
update pt_sessions set session_date = current_date + 20, start_time = '14:00', end_time = '14:30'
 where id = '00000000-0000-0000-0000-0000000000e1';
update pt_sessions set session_date = current_date + 6 where id = '00000000-0000-0000-0000-0000000000e2';
do $$ begin
  assert (select starts_at from pt_sessions where id = '00000000-0000-0000-0000-0000000000e1') <> (select starts_at from before_move),
    'the compute trigger worked out the new start';
  assert (select scheduled_at from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e1')
       = (select starts_at from pt_sessions where id = '00000000-0000-0000-0000-0000000000e1'), 'the meeting moved with its booking (date and times only)';
  assert (select scheduled_at from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e2')
       <> (select starts_at from pt_sessions where id = '00000000-0000-0000-0000-0000000000e2'), 'a done meeting keeps its time';
end $$;
-- a start time on its own moves it too, and so does the zone
update pt_sessions set start_time = '15:00', end_time = '15:30' where id = '00000000-0000-0000-0000-0000000000e1';
do $$ begin
  assert (select scheduled_at from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e1')
       = (select starts_at from pt_sessions where id = '00000000-0000-0000-0000-0000000000e1'), 'a new start time moves the meeting';
end $$;
update pt_sessions set timezone = 'America/Edmonton' where id = '00000000-0000-0000-0000-0000000000e1';
do $$ begin
  assert (select scheduled_at from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e1')
       = (select starts_at from pt_sessions where id = '00000000-0000-0000-0000-0000000000e1'), 'a new zone moves the meeting';
end $$;
update pt_sessions set status = 'Cancelled' where id = '00000000-0000-0000-0000-0000000000e2';
do $$ begin
  assert (select status from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e2') = 'done', 'a done meeting is never cancelled';
end $$;
insert into pt_sessions (id, client_id, session_date, start_time, end_time) values
  ('00000000-0000-0000-0000-0000000000e3', '00000000-0000-0000-0000-0000000000c1', current_date + 7, '09:00', '09:30');
insert into coaching_sessions (id, client_id, pt_session_id, status, prep_refreshed_at) values
  ('00000000-0000-0000-0000-0000000005e6', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e3', 'ready', now());
update pt_sessions set status = 'Cancelled' where id = '00000000-0000-0000-0000-0000000000e3';
do $$ begin
  assert (select status from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e6') = 'cancelled', 'a cancelled booking cancels its upcoming meeting';
end $$;
select 'ok: booking follow' as result;

-- A cancel undone (SessionActionsSheet's Undo writes the status, date and times back)
-- reopens the meeting it cancelled, at the booking's time, due a refresh.
update pt_sessions set status = 'Scheduled', session_date = current_date + 8, start_time = '09:00', end_time = '09:30'
 where id = '00000000-0000-0000-0000-0000000000e3';
do $$ begin
  assert (select status from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e6') = 'ready', 'the undone cancel reopens its meeting';
  assert (select scheduled_at from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e6')
       = (select starts_at from pt_sessions where id = '00000000-0000-0000-0000-0000000000e3'), 'the reopened meeting is at the booking''s time';
  assert (select prep_refreshed_at is null from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e6'), 'the reopened meeting is due a refresh';
end $$;
-- Rescheduled and back reopens it too
update pt_sessions set status = 'Rescheduled' where id = '00000000-0000-0000-0000-0000000000e3';
update pt_sessions set status = 'Scheduled' where id = '00000000-0000-0000-0000-0000000000e3';
do $$ begin
  assert (select status from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e6') = 'ready', 'a reschedule undone reopens its meeting';
end $$;
-- only the most recent cancelled meeting comes back, and never beside one that holds the call
insert into pt_sessions (id, client_id, session_date, start_time, end_time) values
  ('00000000-0000-0000-0000-0000000000e4', '00000000-0000-0000-0000-0000000000c1', current_date + 9, '09:00', '09:30');
insert into coaching_sessions (id, client_id, pt_session_id, status, updated_at) values
  ('00000000-0000-0000-0000-0000000005f1', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e4', 'cancelled', now() - interval '2 days');
insert into coaching_sessions (id, client_id, pt_session_id, status) values
  ('00000000-0000-0000-0000-0000000005f2', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e4', 'ready');
update pt_sessions set status = 'Cancelled' where id = '00000000-0000-0000-0000-0000000000e4';
update pt_sessions set status = 'Scheduled' where id = '00000000-0000-0000-0000-0000000000e4';
do $$ begin
  assert (select status from coaching_sessions where id = '00000000-0000-0000-0000-0000000005f2') = 'ready', 'the most recently cancelled meeting is reopened';
  assert (select status from coaching_sessions where id = '00000000-0000-0000-0000-0000000005f1') = 'cancelled', 'an older cancelled meeting stays cancelled';
end $$;
update pt_sessions set status = 'Cancelled' where id = '00000000-0000-0000-0000-0000000000e4';
-- a new meeting made for the call meanwhile holds it: nothing reopens, and the booking still goes back
insert into coaching_sessions (id, client_id, pt_session_id, status) values
  ('00000000-0000-0000-0000-0000000005f3', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000e4', 'ready');
update pt_sessions set status = 'Scheduled' where id = '00000000-0000-0000-0000-0000000000e4';
do $$ begin
  assert (select status from pt_sessions where id = '00000000-0000-0000-0000-0000000000e4') = 'Scheduled', 'the booking is back';
  assert (select status from coaching_sessions where id = '00000000-0000-0000-0000-0000000005f2') = 'cancelled', 'no second meeting beside the one holding the call';
  assert (select status from coaching_sessions where id = '00000000-0000-0000-0000-0000000005f3') = 'ready', 'the meeting holding the call is kept';
end $$;
-- a done booking booked again is not a cancel undone
update pt_sessions set status = 'Completed' where id = '00000000-0000-0000-0000-0000000000e2';
update pt_sessions set status = 'Scheduled' where id = '00000000-0000-0000-0000-0000000000e2';
do $$ begin
  assert (select status from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e2') = 'done', 'a done meeting is never reopened';
end $$;
select 'ok: cancel undone' as result;

-- Who hosts a call, how it happens and which Google holds it: the server and an admin only.
-- The service role (auth.uid() null) sets them (bookMeeting, linkGoogleCall, the sync).
do $$ begin
  update pt_sessions set gcal_account = 'workspace' where id = '00000000-0000-0000-0000-0000000000e2';
  update pt_sessions set gcal_account = 'own:00000000-0000-0000-0000-0000000000b1' where id = '00000000-0000-0000-0000-0000000000e2';
  begin
    update pt_sessions set gcal_account = 'own:nope' where id = '00000000-0000-0000-0000-0000000000e2';
    assert false, 'a malformed Google account is refused';
  exception when check_violation then null; end;
  begin
    update pt_sessions set gcal_account = 'google' where id = '00000000-0000-0000-0000-0000000000e2';
    assert false, 'an unknown Google account is refused';
  exception when check_violation then null; end;
end $$;
set role service_role;
do $$ begin
  insert into pt_sessions (id, client_id, session_date, start_time, end_time, host_coach_id, meeting_method, phone_direction) values
    ('00000000-0000-0000-0000-0000000000e5', '00000000-0000-0000-0000-0000000000c1', current_date + 10, '10:00', '10:30',
     '00000000-0000-0000-0000-0000000000b1', 'phone', 'coach_calls');
  update pt_sessions set host_coach_id = '00000000-0000-0000-0000-0000000000a1', meeting_method = 'meet', phone_direction = null,
         gcal_account = 'workspace' where id = '00000000-0000-0000-0000-0000000000e5';
end $$;
reset role;
select 'ok: guard lets the service role through' as result;

-- Coach Ana, through the API with her own login.
set role authenticated;
update auth_ctx set uid = '00000000-0000-0000-0000-00000000a0a1';
do $$ begin
  -- her own bookings keep working: no host (her client's coach is filled in) or herself
  insert into pt_sessions (id, client_id, session_date, start_time, end_time) values
    ('00000000-0000-0000-0000-0000000000e6', '00000000-0000-0000-0000-0000000000c1', current_date + 11, '10:00', '10:30');
  insert into pt_sessions (id, client_id, session_date, start_time, end_time, host_coach_id, wants_meet) values
    ('00000000-0000-0000-0000-0000000000e7', '00000000-0000-0000-0000-0000000000c1', current_date + 12, '10:00', '10:30',
     '00000000-0000-0000-0000-0000000000a1', true);
  -- and never one hosted by another coach, or how it happens
  begin
    insert into pt_sessions (client_id, session_date, start_time, end_time, host_coach_id) values
      ('00000000-0000-0000-0000-0000000000c1', current_date + 13, '10:00', '10:30', '00000000-0000-0000-0000-0000000000b1');
    assert false, 'a coach can''t name another coach as host';
  exception when insufficient_privilege then null; end;
  begin
    insert into pt_sessions (client_id, session_date, start_time, end_time, meeting_method) values
      ('00000000-0000-0000-0000-0000000000c1', current_date + 13, '10:00', '10:30', 'meet');
    assert false, 'a coach can''t set how a call happens';
  exception when insufficient_privilege then null; end;
  begin
    insert into pt_sessions (client_id, session_date, start_time, end_time, join_url) values
      ('00000000-0000-0000-0000-0000000000c1', current_date + 13, '10:00', '10:30', 'https://zoom.us/j/1');
    assert false, 'a coach can''t set a join link';
  exception when insufficient_privilege then null; end;
  begin
    insert into pt_sessions (client_id, session_date, start_time, end_time, phone_direction) values
      ('00000000-0000-0000-0000-0000000000c1', current_date + 13, '10:00', '10:30', 'client_calls');
    assert false, 'a coach can''t set who dials';
  exception when insufficient_privilege then null; end;
  begin
    insert into pt_sessions (client_id, session_date, start_time, end_time, gcal_account) values
      ('00000000-0000-0000-0000-0000000000c1', current_date + 13, '10:00', '10:30', 'own:00000000-0000-0000-0000-0000000000b1');
    assert false, 'a coach can''t set the Google account';
  exception when insufficient_privilege then null; end;
  -- nor change them on a booking
  begin
    update pt_sessions set host_coach_id = '00000000-0000-0000-0000-0000000000b1' where id = '00000000-0000-0000-0000-0000000000e1';
    assert false, 'a coach can''t move a call to another host';
  exception when insufficient_privilege then null; end;
  begin
    update pt_sessions set host_coach_id = null where id = '00000000-0000-0000-0000-0000000000e1';
    assert false, 'a coach can''t clear the host';
  exception when insufficient_privilege then null; end;
  begin
    update pt_sessions set meeting_method = 'meet' where id = '00000000-0000-0000-0000-0000000000e1';
    assert false, 'a coach can''t change how a call happens';
  exception when insufficient_privilege then null; end;
  begin
    update pt_sessions set join_url = 'https://zoom.us/j/9' where id = '00000000-0000-0000-0000-0000000000e1';
    assert false, 'a coach can''t change the link';
  exception when insufficient_privilege then null; end;
  begin
    update pt_sessions set phone_direction = 'client_calls' where id = '00000000-0000-0000-0000-0000000000e5';
    assert false, 'a coach can''t change who dials';
  exception when insufficient_privilege then null; end;
  begin
    update pt_sessions set gcal_account = 'own:00000000-0000-0000-0000-0000000000b1' where id = '00000000-0000-0000-0000-0000000000e5';
    assert false, 'a coach can''t change the Google account';
  exception when insufficient_privilege then null; end;
  -- moves, cancels and notes never touch those columns, so they go through,
  -- even on a call an admin booked for another host
  update pt_sessions set session_date = current_date + 21, notes = 'moved' where id = '00000000-0000-0000-0000-0000000000e1';
  update pt_sessions set meeting_method = meeting_method, notes = 'same method' where id = '00000000-0000-0000-0000-0000000000e1';
  update pt_sessions set status = 'Cancelled' where id = '00000000-0000-0000-0000-0000000000e6';
  update pt_sessions set start_time = '11:00', end_time = '11:30' where id = '00000000-0000-0000-0000-0000000000e5';
end $$;
reset role;
do $$ begin
  assert (select host_coach_id from pt_sessions where id = '00000000-0000-0000-0000-0000000000e6') = '00000000-0000-0000-0000-0000000000a1', 'her booking is hosted by her';
  assert (select host_coach_id from pt_sessions where id = '00000000-0000-0000-0000-0000000000e1') = '00000000-0000-0000-0000-0000000000a1', 'the host is unchanged';
  assert (select meeting_method from pt_sessions where id = '00000000-0000-0000-0000-0000000000e1') = 'custom', 'the method is unchanged';
  assert (select gcal_account from pt_sessions where id = '00000000-0000-0000-0000-0000000000e5') = 'workspace', 'the Google account is unchanged';
  assert (select scheduled_at from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e1')
       = (select starts_at from pt_sessions where id = '00000000-0000-0000-0000-0000000000e1'), 'her move moved the meeting';
end $$;
-- the admin can do all of it
set role authenticated;
update auth_ctx set uid = '00000000-0000-0000-0000-0000000000ad';
do $$ begin
  insert into pt_sessions (id, client_id, session_date, start_time, end_time, host_coach_id, meeting_method, gcal_account) values
    ('00000000-0000-0000-0000-0000000000e8', '00000000-0000-0000-0000-0000000000c1', current_date + 14, '10:00', '10:30',
     '00000000-0000-0000-0000-0000000000b1', 'meet', 'own:00000000-0000-0000-0000-0000000000b1');
  update pt_sessions set host_coach_id = '00000000-0000-0000-0000-0000000000b1', meeting_method = 'phone',
         phone_direction = 'client_calls', join_url = null, gcal_account = 'workspace'
   where id = '00000000-0000-0000-0000-0000000000e1';
end $$;
update auth_ctx set uid = null;
reset role;
do $$ begin
  assert (select host_coach_id from pt_sessions where id = '00000000-0000-0000-0000-0000000000e1') = '00000000-0000-0000-0000-0000000000b1', 'the admin moved the host';
end $$;
select 'ok: host guard' as result;

-- A hard-deleted booking's event leaves the Google account that holds it.
update pt_sessions set google_event_id = 'evt-own', google_calendar_id = 'ben@example.com',
       gcal_account = 'own:00000000-0000-0000-0000-0000000000b1'
 where id = '00000000-0000-0000-0000-0000000000e8';
update pt_sessions set google_event_id = 'evt-ws', google_calendar_id = 'ws@example.com', gcal_account = null
 where id = '00000000-0000-0000-0000-0000000000e7';
delete from pt_sessions where id in ('00000000-0000-0000-0000-0000000000e8', '00000000-0000-0000-0000-0000000000e7', '00000000-0000-0000-0000-0000000000e6');
do $$ begin
  assert (select count(*) from pt_session_gcal_deletes) = 2, 'only bookings with an event are queued';
  assert (select gcal_account from pt_gcal_pop_deletes(25) where google_event_id = 'evt-own') = 'own:00000000-0000-0000-0000-0000000000b1',
    'the queued delete names the coach''s own Google';
end $$;
do $$ begin
  assert (select count(*) from pt_session_gcal_deletes) = 0, 'popped';
end $$;
select 'ok: gcal account on deletes' as result;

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

-- An answer belongs to one send: the newest one of that form at or before it came in.
-- Meeting M1 asked for the form three days ago, M2 yesterday; the answer is M2's alone.
insert into coaching_sessions (id, client_id, status, scheduled_at, prep_refreshed_at) values
  ('00000000-0000-0000-0000-0000000005e7', '00000000-0000-0000-0000-0000000000c1', 'ready', now() + interval '5 days', now()),
  ('00000000-0000-0000-0000-0000000005e8', '00000000-0000-0000-0000-0000000000c1', 'ready', now() + interval '6 days', now());
insert into coaching_session_forms (id, session_id, client_id, form_id, sent_at) values
  ('00000000-0000-0000-0000-00000000f111', '00000000-0000-0000-0000-0000000005e7', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000f002', now() - interval '3 days'),
  ('00000000-0000-0000-0000-00000000f112', '00000000-0000-0000-0000-0000000005e8', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000f002', now() - interval '1 day');
insert into nf_submissions (id, form_id, client_id, status, submitted_at) values
  ('00000000-0000-0000-0000-00000000f211', '00000000-0000-0000-0000-00000000f002', '00000000-0000-0000-0000-0000000000c1', 'pending_review', now());
do $$ begin
  assert (select status from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f112') = 'submitted', 'the newest send owns the answer';
  assert (select submission_id from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f112') = '00000000-0000-0000-0000-00000000f211', 'it names it';
  assert (select status from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f111') = 'sent', 'the older send is still waiting';
  assert (select submission_id is null and not updates_available from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f111'), 'and has no answer';
  assert (select prep_refreshed_at is not null and form_updates_at is null from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e7'), 'the older meeting is not woken';
  assert (select prep_refreshed_at is null from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e8'), 'the owning meeting is woken';
end $$;
-- the coach sees the answers (markMeetingFormsSeen), the plan is refreshed, then the
-- submission is reviewed in Forms: a status change on its own is not new answers
update coaching_session_forms set updates_available = false, answers_seen_at = now() where id = '00000000-0000-0000-0000-00000000f112';
update coaching_sessions set prep_refreshed_at = now(), form_updates_at = null where id = '00000000-0000-0000-0000-0000000005e8';
update nf_submissions set status = 'reviewed' where id = '00000000-0000-0000-0000-00000000f211';
update nf_submissions set status = 'pending_review' where id = '00000000-0000-0000-0000-00000000f211';
do $$ begin
  assert (select not updates_available from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f112'), 'a review is not new answers';
  assert (select status from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f112') = 'submitted', 'the link is as it was';
  assert (select prep_refreshed_at is not null and form_updates_at is null from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e8'), 'a review doesn''t wake the meeting';
  assert (select status from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f111') = 'sent', 'a review never claims the older send';
end $$;
-- changed answers are new answers, still only for the send that owns them
update nf_submissions set answers_updated_at = now() where id = '00000000-0000-0000-0000-00000000f211';
do $$ begin
  assert (select updates_available from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f112'), 'changed answers are new answers';
  assert (select prep_refreshed_at is null from coaching_sessions where id = '00000000-0000-0000-0000-0000000005e8'), 'and wake the meeting';
  assert (select status from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f111') = 'sent', 'never the older send';
end $$;
-- a real submit is still a submit when the time was stamped earlier (in_progress -> sent)
insert into nf_submissions (id, form_id, client_id, status, submitted_at) values
  ('00000000-0000-0000-0000-00000000f212', '00000000-0000-0000-0000-00000000f004', '00000000-0000-0000-0000-0000000000c1', 'in_progress', now());
insert into coaching_session_forms (id, session_id, client_id, form_id, sent_at) values
  ('00000000-0000-0000-0000-00000000f115', '00000000-0000-0000-0000-0000000005e7', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000f004', now() - interval '1 day');
update nf_submissions set status = 'pending_review' where id = '00000000-0000-0000-0000-00000000f212';
do $$ begin
  assert (select status from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f115') = 'submitted', 'a draft sent is a submit';
end $$;
-- two sends stamped at the same moment: one owner (the first by id), never both
insert into coaching_sessions (id, client_id, status, scheduled_at) values
  ('00000000-0000-0000-0000-0000000005e9', '00000000-0000-0000-0000-0000000000c2', 'ready', now() + interval '5 days'),
  ('00000000-0000-0000-0000-0000000005ea', '00000000-0000-0000-0000-0000000000c2', 'ready', now() + interval '6 days');
insert into coaching_session_forms (id, session_id, client_id, form_id, sent_at) values
  ('00000000-0000-0000-0000-00000000f116', '00000000-0000-0000-0000-0000000005e9', '00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-00000000f004', '2026-11-30 12:00+00'),
  ('00000000-0000-0000-0000-00000000f117', '00000000-0000-0000-0000-0000000005ea', '00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-00000000f004', '2026-11-30 12:00+00');
insert into nf_submissions (id, form_id, client_id, status, submitted_at) values
  ('00000000-0000-0000-0000-00000000f213', '00000000-0000-0000-0000-00000000f004', '00000000-0000-0000-0000-0000000000c2', 'pending_review', now());
do $$ begin
  assert (select status from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f116') = 'submitted', 'the first by id owns a tie';
  assert (select status from coaching_session_forms where id = '00000000-0000-0000-0000-00000000f117') = 'sent', 'the other does not';
end $$;
-- a form the athlete keeps updating is one living copy: every meeting that asked reads it
insert into coaching_session_forms (id, session_id, client_id, form_id, sent_at) values
  ('00000000-0000-0000-0000-00000000f113', '00000000-0000-0000-0000-0000000005e7', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000f003', now() - interval '3 days'),
  ('00000000-0000-0000-0000-00000000f114', '00000000-0000-0000-0000-0000000005e8', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000f003', now() - interval '1 day');
insert into nf_submissions (id, form_id, client_id, status, submitted_at) values
  ('00000000-0000-0000-0000-00000000f214', '00000000-0000-0000-0000-00000000f003', '00000000-0000-0000-0000-0000000000c1', 'pending_review', now());
do $$ begin
  assert (select count(*) from coaching_session_forms where form_id = '00000000-0000-0000-0000-00000000f003' and status = 'submitted') = 2,
    'both meetings read the living copy';
end $$;
select 'ok: one owner per answer' as result;

-- The hourly sweep is scheduled once, off the busy minutes, and asks first.
do $$ begin
  assert (select count(*) from cron.job where jobname = 'meeting-suggestions-tick') = 1, 'one schedule';
  assert (select schedule from cron.job where jobname = 'meeting-suggestions-tick') = '23 * * * *', 'at :23';
  assert (select command from cron.job where jobname = 'meeting-suggestions-tick') like '%timeout_milliseconds%', 'it says how long it waits';
end $$;
select 'ok: schedule' as result;
select 'passed' as result;
