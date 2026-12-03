-- Who can read and write the catalogue, assignments, exemptions and history.
\set ON_ERROR_STOP 1
select t_as_service();
insert into requirement_assignments (rule_id, user_id, client_id) select id, '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000001d1' from requirement_rules where key = 'health_screening';
insert into requirement_assignments (rule_id, user_id, client_id) select id, '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000001d2' from requirement_rules where key = 'health_screening';
insert into requirement_exemptions (rule_id, user_id, kind, note) select id, '00000000-0000-0000-0000-0000000000f1', 'signed_elsewhere', 'Paper copy on file' from requirement_rules where key = 'team_agreement';

set role authenticated;

-- a client: nothing directly (the server shows a person their own requirements, without the admin's notes)
select t_as('00000000-0000-0000-0000-0000000000d1');
select t_assert((select count(*) from requirement_rules) = 0, 'a client reads no rules');
select t_assert((select count(*) from requirement_assignments) = 0, 'a client reads no assignments directly');
select t_assert((select count(*) from requirement_exemptions) = 0, 'a client reads no exemptions');
select t_assert((select count(*) from requirement_events) = 0, 'a client reads no history');
select t_assert((select count(*) from consent_preference_events) = 1, 'a client reads their own consent history');
do $$ begin
  insert into requirement_assignments (rule_id, user_id) select id, auth.uid() from requirement_rules limit 1;
  raise exception 'should have refused';
exception when insufficient_privilege then raise notice 'ok: a client cannot write assignments'; end $$;

-- a coach: client rules only, their own client's assignment, never a team exemption, no history, no writes
select t_as('00000000-0000-0000-0000-0000000000c1');
select t_assert((select count(*) from requirement_rules) = 9, 'a coach reads the client rules only');
select t_assert((select count(*) from requirement_rules where audience_kind = 'team') = 0, 'a coach never reads a team rule');
select t_assert((select count(*) from requirement_assignments) = 1, 'a coach reads only their own client''s assignment');
select t_assert((select count(*) from requirement_exemptions) = 0, 'a coach never reads a team member''s exemption');
select t_assert((select count(*) from requirement_events) = 0, 'a coach reads no history');
update requirement_rules set title = 'x' where key = 'privacy';
select t_assert((select title from requirement_rules where key = 'privacy') = 'Privacy Policy', 'a coach cannot change a rule');

-- the finance login (view-only admin): client rules and their records, never the team's, no history, no writes
select t_as('00000000-0000-0000-0000-0000000000f1');
select t_assert((select count(*) from requirement_rules) = 9, 'view-only reads client rules only');
select t_assert((select count(*) from requirement_assignments) = 2, 'view-only reads every client assignment');
select t_assert((select count(*) from requirement_exemptions) = 0, 'view-only never reads a team exemption');
select t_assert((select count(*) from requirement_events) = 0, 'view-only reads no history');
update requirement_rules set title = 'x' where key = 'privacy';
reset role;
select t_assert((select title from requirement_rules where key = 'privacy') = 'Privacy Policy', 'view-only cannot change a rule');
set role authenticated;

-- in its read-only admin view the finance login answers has_role(admin): the team's records stay hidden
reset role;
insert into user_roles values ('00000000-0000-0000-0000-0000000000f1', 'admin');
set role authenticated;
select t_as('00000000-0000-0000-0000-0000000000f1');
select t_assert((select count(*) from requirement_rules) = 9, 'admin view: still client rules only');
select t_assert((select count(*) from requirement_exemptions) = 0, 'admin view: still no team exemption');
select t_assert((select count(*) from requirement_events) = 0, 'admin view: still no history');
reset role;
delete from user_roles where user_id = '00000000-0000-0000-0000-0000000000f1' and role = 'admin';
set role authenticated;

-- the admin: reads and changes rules, but writes no assignment or exemption directly (server only)
select t_as('00000000-0000-0000-0000-0000000000a1');
select t_assert((select count(*) from requirement_rules) = 12, 'the admin reads every rule');
select t_assert((select count(*) from requirement_exemptions) = 1, 'the admin reads team exemptions');
update requirement_rules set description = 'Updated by the owner' where key = 'privacy';
select t_assert((select description from requirement_rules where key = 'privacy') = 'Updated by the owner', 'the admin changes a rule');
select t_assert((select actor_user_id from requirement_events where kind = 'rule_updated' order by created_at desc limit 1) = '00000000-0000-0000-0000-0000000000a1', 'the change names the admin');
do $$ begin
  insert into requirement_exemptions (rule_id, user_id, kind, note) select id, '00000000-0000-0000-0000-0000000000d1', 'not_applicable', 'x' from requirement_rules limit 1;
  raise exception 'should have refused';
exception when insufficient_privilege then raise notice 'ok: exemptions are written by the server only'; end $$;
reset role;
