\set ON_ERROR_STOP 1
SELECT t_as_service();
UPDATE coaches SET status='Active' WHERE id='00000000-0000-0000-0000-00000000c0b2';
INSERT INTO coaches(id,user_id,full_name,status) VALUES
 ('00000000-0000-0000-0000-00000000c0a9','00000000-0000-0000-0000-0000000000a1','Jared Owner','Active');
DO $$
DECLARE
  owner_id uuid := '00000000-0000-0000-0000-0000000000a1';
  ana uuid := '00000000-0000-0000-0000-0000000000c1';
  ben uuid := '00000000-0000-0000-0000-0000000000c2';
  fin uuid := '00000000-0000-0000-0000-0000000000f1';
  ana_coach uuid := '00000000-0000-0000-0000-00000000c0a1';
  ben_coach uuid := '00000000-0000-0000-0000-00000000c0b2';
  marc uuid := '00000000-0000-0000-0000-0000000c1e01';
  nico uuid := '00000000-0000-0000-0000-0000000c1e02';
  new_client uuid := '00000000-0000-0000-0000-0000000c1e04';
  req uuid;
  board jsonb;
BEGIN
  PERFORM t_assert(NOT has_function_privilege('authenticated','public.jf_roster_request(uuid,uuid,uuid)','EXECUTE'),'no direct browser transfer RPC');
  PERFORM t_assert(NOT has_function_privilege('anon','public.jf_roster_board(uuid)','EXECUTE'),'anonymous board denied');
  PERFORM t_assert(NOT has_table_privilege('authenticated','public.coach_roster_handoffs','SELECT'),'request table hidden');
  board := jf_roster_board(ana);
  PERFORM t_assert(board->>'teamName'='JF Effect','uses existing organization');
  PERFORM t_assert(jsonb_array_length(board->'coaches')=3,'shows active team coaches');
  PERFORM t_assert(jsonb_array_length(board->'clients')=1,'coach only sees own roster');
  PERFORM t_assert(jsonb_array_length(jf_roster_board(ben)->'clients')=0,'other coach cannot see roster');
  BEGIN
    PERFORM jf_roster_board(fin);
    RAISE EXCEPTION 'ASSERT FAILED: finance saw coaching board';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM jf_roster_create_client(ana,jsonb_build_object('id',new_client,'name','New client','email','new@example.test','coachId',ben_coach,'coachingType','Powerlifting','callAccess',true));
  PERFORM t_assert((SELECT assigned_coach_id=ana_coach FROM clients WHERE id=new_client),'new client belongs only to actor, ignores injected coach');
  BEGIN
    PERFORM jf_roster_create_client(ben,jsonb_build_object('id',gen_random_uuid(),'name','Other duplicate','email','new@example.test','coachingType','Powerlifting'));
    RAISE EXCEPTION 'ASSERT FAILED: duplicate moved';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'ASSERT FAILED%' THEN RAISE; END IF; END;
  BEGIN
    PERFORM jf_roster_request(ben,marc,ana_coach);
    RAISE EXCEPTION 'ASSERT FAILED: foreign client request';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  req := (jf_roster_request(ana,marc,ben_coach)->>'id')::uuid;
  PERFORM t_assert((SELECT assigned_coach_id=ana_coach FROM clients WHERE id=marc),'pending retains source coach');
  PERFORM t_assert(jsonb_array_length(jf_roster_board(ben)->'clients')=0,'pending grants no roster access');
  PERFORM t_assert(jsonb_array_length(jf_roster_board(ben)->'requests')=1,'recipient sees request');
  BEGIN
    PERFORM jf_roster_decide(owner_id,req,'accept');
    RAISE EXCEPTION 'ASSERT FAILED: owner accepted for recipient';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM t_assert(jf_roster_decide(ben,req,'decline')->>'status'='declined','recipient can decline');
  PERFORM t_assert((SELECT assigned_coach_id=ana_coach FROM clients WHERE id=marc),'decline keeps assignment');
  req := (jf_roster_request(ana,marc,ben_coach)->>'id')::uuid;
  PERFORM t_assert((jf_roster_request(ana,marc,ben_coach)->>'id')::uuid=req,'repeat request is idempotent');
  PERFORM t_assert(jf_roster_decide(ben,req,'accept')->>'status'='accepted','recipient accepts');
  PERFORM t_assert((SELECT assigned_coach_id=ben_coach FROM clients WHERE id=marc),'accept changes only existing assignment');
  PERFORM t_assert(jf_roster_decide(ben,req,'accept')->>'status'='accepted','replayed accept is idempotent');
  PERFORM t_assert(jsonb_array_length(jf_roster_board(ana)->'clients')=1,'old coach loses roster visibility');
  PERFORM t_assert(jsonb_array_length(jf_roster_board(ben)->'clients')=1,'new coach sees client');
  PERFORM t_assert(EXISTS(SELECT 1 FROM organization_audit_log WHERE action='client.handoff_accepted' AND actor_user_id=ben AND target_id=marc),'decision audited with real actor');
  req := (jf_roster_request(owner_id,nico,ana_coach)->>'id')::uuid;
  UPDATE clients SET assigned_coach_id=ben_coach WHERE id=nico;
  UPDATE clients SET assigned_coach_id=NULL WHERE id=nico;
  PERFORM t_assert(jf_roster_decide(ana,req,'accept')->>'status'='expired','A-B-A reassignment expires request');
  req := (jf_roster_request(owner_id,nico,ana_coach)->>'id')::uuid;
  PERFORM t_assert(jf_roster_decide(owner_id,req,'cancel')->>'status'='cancelled','requester can cancel');
  req := (jf_roster_request(owner_id,nico,ana_coach)->>'id')::uuid;
  UPDATE coaches SET status='Suspended' WHERE id=ana_coach;
  BEGIN
    PERFORM jf_roster_decide(ana,req,'accept');
    RAISE EXCEPTION 'ASSERT FAILED: suspended coach accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM t_assert((SELECT assigned_coach_id IS NULL FROM clients WHERE id=nico),'suspended coach cannot claim assignment');
END $$;
\echo 'coaching roster: all assertions passed'
