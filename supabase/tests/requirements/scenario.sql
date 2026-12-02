-- What the migration seeds, what it leaves alone, and what its triggers refuse.
\set ON_ERROR_STOP 1
select t_as_service();

select t_assert((select count(*) from requirement_rules) = 12, 'twelve rules seeded');
select t_assert((select count(*) from requirement_rules where managed_by is not null) = 7, 'seven rules are enforced by their own flows');
select t_assert((select audiences from requirement_rules where key = 'terms') = array['athlete'], 'Terms are for athletes, never the team');
select t_assert((select excludes from requirement_rules where key = 'team_agreement') = array['owner'], 'the owner never signs the team agreement');
select t_assert((select grace_days from requirement_rules where key = 'team_agreement') = 14, 'the team gets 14 days once it is live');

-- nothing new is live: three drafts that need review, one switched-off form
select t_assert((select count(*) from legal_documents d join legal_document_versions v on v.document_id = d.id
   where d.slug in ('team-agreement','contractor-agreement-coaching','independent-coach-agreement') and v.status = 'draft' and v.needs_legal_review) = 3, 'three drafts, all needing review');
select t_assert((select count(*) from legal_documents where slug in ('team-agreement','contractor-agreement-coaching','independent-coach-agreement') and current_version_id is null and not public_read_allowed) = 3, 'drafts are not current and not public');
select t_assert((select not active and is_template from nf_forms where id = '7e57a6e1-0d0c-4e0a-8f00-00000000f001'), 'the health screening is a switched-off template');
select t_assert((select count(*) from nf_questions where form_id = '7e57a6e1-0d0c-4e0a-8f00-00000000f001') = 11, 'eleven screening questions');

-- no evidence written or changed
select t_assert((select count(*) from legal_acceptances) = 1, 'no acceptance created');

-- consolidation: the seven never-published drafts archived, with a record each
select t_assert((select count(*) from legal_documents where archived) = 7, 'seven June drafts archived');
select t_assert((select count(*) from requirement_events where kind = 'document_archived') = 7, 'each recorded');
select t_assert((select count(*) from requirement_events where kind = 'rule_created') = 12, 'each rule creation recorded');

-- idempotent
\i :migration
select t_assert((select count(*) from requirement_rules) = 12, 'a second run adds nothing');
select t_assert((select count(*) from requirement_events where kind = 'document_archived') = 7, 'a second run archives nothing more');
select t_assert((select count(*) from legal_document_versions v join legal_documents d on d.id = v.document_id where d.slug = 'team-agreement') = 1, 'a second run adds no version');

-- a managed rule keeps its flow's terms; only words change
do $$ begin
  update requirement_rules set enforcement = 'track' where key = 'terms';
  raise exception 'should have refused';
exception when check_violation then raise notice 'ok: a managed rule refuses a change to how it is enforced'; end $$;
update requirement_rules set title = 'Terms of Service (JF Effect)' where key = 'terms';
select t_assert((select title from requirement_rules where key = 'terms') = 'Terms of Service (JF Effect)', 'a managed rule can be retitled');
do $$ begin
  update requirement_rules set form_id = null, source = 'system', system_check = 'goals_setup' where key = 'health_screening';
  raise exception 'should have refused';
exception when check_violation then raise notice 'ok: what a rule points at never changes'; end $$;

-- widening who a rule is for restarts its grace
update requirement_rules set activated_at = '2026-01-01' where key = 'contractor_agreement';
select t_assert((select activated_at from requirement_rules where key = 'contractor_agreement') = '2026-01-01'::timestamptz, 'activated_at can be set');
update requirement_rules set audiences = array['team_contractor','team_employee'] where key = 'contractor_agreement';
select t_assert((select activated_at > now() - interval '1 minute' from requirement_rules where key = 'contractor_agreement'), 'a wider audience restarts the grace');
select t_assert((select count(*) from requirement_events where kind = 'rule_updated') >= 2, 'updates recorded');

-- unknown tags refused
do $$ begin
  update requirement_rules set audiences = array['everyone'] where key = 'contractor_agreement';
  raise exception 'should have refused';
exception when check_violation then raise notice 'ok: an unknown audience tag is refused'; end $$;

-- history is append-only
do $$ begin
  delete from requirement_events;
  raise exception 'should have refused';
exception when insufficient_privilege then raise notice 'ok: history cannot be deleted'; end $$;

-- each rule knows whether it is for the team or for clients
select t_assert((select count(*) from requirement_rules where audience_kind = 'team') = 3, 'three team rules');
select t_assert((select audience_kind from requirement_rules where key = 'terms') = 'client', 'the Terms are a client rule');
select t_assert((select audience_kind from requirement_rules where key = 'contractor_agreement') = 'team', 'a wider team audience stays a team rule');
select t_assert((select (options->>'carryForward')::boolean from requirement_rules where key = 'privacy'), 'the Privacy Policy carries earlier acceptances forward unless a version asks again');
select t_assert((select (options->>'maxAgeDays')::int = 365 and jsonb_array_length(options->'flagWhen'->'questionIds') = 8 from requirement_rules where key = 'health_screening'), 'the screening is yearly and a Yes is flagged');

-- engagement is employee or contractor
insert into organization_members (org_id, user_id, role, status, engagement) values (jf_org_id(), '00000000-0000-0000-0000-0000000000c1', 'coach', 'active', 'contractor');
do $$ begin
  update organization_members set engagement = 'freelancer';
  raise exception 'should have refused';
exception when check_violation then raise notice 'ok: engagement is employee or contractor'; end $$;

-- acceptance evidence: who it was is kept on the row, and it outlives the login
select t_assert((select subject_name = 'Marc' and subject_email = 'marc@coaching.test' and subject_snapshot_at is not null from legal_acceptances limit 1), 'existing acceptances are backfilled with who gave them');
insert into legal_acceptances (user_id, document_id, version_id)
  select '00000000-0000-0000-0000-0000000000d2', d.id, d.current_version_id from legal_documents d where d.slug = 'privacy-policy';
select t_assert((select subject_name = 'Nico' and subject_email = 'nico@example.test' from legal_acceptances where user_id = '00000000-0000-0000-0000-0000000000d2'), 'a new acceptance is stamped with who gave it');
do $$ begin
  insert into legal_acceptances (user_id, document_id, version_id) select null, d.id, d.current_version_id from legal_documents d where d.slug = 'privacy-policy';
  raise exception 'should have refused';
exception when check_violation then raise notice 'ok: an acceptance needs a login'; end $$;
do $$ begin
  update legal_acceptances set subject_name = 'Someone else' where user_id = '00000000-0000-0000-0000-0000000000d2';
  raise exception 'should have refused';
exception when check_violation then raise notice 'ok: who accepted is written once'; end $$;
do $$ begin
  update legal_acceptances set user_id = '00000000-0000-0000-0000-0000000000d1' where user_id = '00000000-0000-0000-0000-0000000000d2';
  raise exception 'should have refused';
exception when check_violation then raise notice 'ok: an acceptance never moves to another login'; end $$;
do $$ begin
  delete from legal_acceptances where user_id = '00000000-0000-0000-0000-0000000000d2';
  raise exception 'should have refused';
exception when check_violation then raise notice 'ok: evidence is never deleted'; end $$;

-- every consent change is kept, starting from today's state
select t_assert((select count(*) from consent_preference_events where consent_key = 'marketing_email' and granted) = 1, 'today''s consent is where its history starts');

-- a login that leaves: its evidence and consent history stay, the live preference goes with it
insert into auth.users values ('00000000-0000-0000-0000-0000000000e1', 'leaver@example.test');
insert into profiles (id, full_name, email) values ('00000000-0000-0000-0000-0000000000e1', 'Lee Leaver', 'leaver@example.test');
insert into legal_acceptances (user_id, document_id, version_id)
  select '00000000-0000-0000-0000-0000000000e1', d.id, d.current_version_id from legal_documents d where d.slug = 'terms-of-service';
insert into legal_consent_preferences (user_id, consent_key, granted) values ('00000000-0000-0000-0000-0000000000e1', 'testimonials', true);
update legal_consent_preferences set granted = false where user_id = '00000000-0000-0000-0000-0000000000e1';
update legal_consent_preferences set updated_at = now() where user_id = '00000000-0000-0000-0000-0000000000e1';
select t_assert((select count(*) from consent_preference_events where user_id = '00000000-0000-0000-0000-0000000000e1') = 2, 'a grant and a withdrawal are recorded, an untouched save is not');
delete from auth.users where id = '00000000-0000-0000-0000-0000000000e1';
select t_assert((select count(*) from legal_acceptances where user_id is null and subject_name = 'Lee Leaver' and subject_email = 'leaver@example.test') = 1, 'the acceptance outlives the login, with who gave it');
select t_assert((select count(*) from legal_consent_preferences where consent_key = 'testimonials') = 0, 'the live preference goes with the login');
select t_assert((select count(*) from consent_preference_events where consent_key = 'testimonials') = 2, 'its history stays');
