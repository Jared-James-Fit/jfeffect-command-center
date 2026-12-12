-- Every custom-exercise rule, as each person (set role authenticated + t_as)
-- and as the server (t_as_service + service_role).
\set ON_ERROR_STOP 1
reset role;
create or replace function ok(_cond boolean, _label text) returns void language plpgsql as $$
begin
  if _cond is not true then raise exception 'ASSERT failed: %', _label; end if;
  raise notice 'ok: %', _label;
end $$;
-- Runs _sql and checks it fails with _code (a SQLSTATE).
create or replace function refused(_sql text, _code text, _label text) returns void language plpgsql as $$
begin
  begin
    execute _sql;
  exception when others then
    if sqlstate = _code then raise notice 'ok: %', _label; return; end if;
    raise exception 'ASSERT failed: % (got % %)', _label, sqlstate, sqlerrm;
  end;
  raise exception 'ASSERT failed: % (no error)', _label;
end $$;
grant execute on function ok(boolean, text), refused(text, text, text) to authenticated, service_role;
set client_min_messages = notice;

\set jo     '''00000000-0000-0000-0000-00000000000a'''
\set ana    '''00000000-0000-0000-0000-0000000000a1'''
\set ben    '''00000000-0000-0000-0000-0000000000b1'''
\set marc   '''00000000-0000-0000-0000-00000000000c'''
\set nico   '''00000000-0000-0000-0000-00000000000d'''
\set fay    '''00000000-0000-0000-0000-00000000000f'''
\set marcday '''60000000-0000-0000-0000-00000000000c'''
\set nicoday '''60000000-0000-0000-0000-00000000000d'''

-- ── Creating ────────────────────────────────────────────────────────────────
set role authenticated;
select t_as(:marc);
insert into exercises (name, owner_user_id, library) values ('Pin Squat', :ana, 'app');  -- asks for someone else's / the app's
select ok((select library = 'user' and owner_user_id = :marc from exercises where name = 'Pin Squat'),
  'a client''s exercise is theirs, in My exercises, whatever they ask for');
select refused($$insert into exercises (name) values ('back squat')$$, '23505', 'a custom exercise can''t repeat an App Library one');
select refused($$insert into exercises (name) values ('Pin  Squat!')$$, '23505', 'or one of their own');

select t_as(:ana);
insert into exercises (name) values ('Tempo Bench');
select ok((select library = 'coach' and owner_user_id = :ana from exercises where name = 'Tempo Bench'),
  'a coach''s exercise goes to their Coach exercises');

select t_as(:marc);
select refused($$insert into exercises (name) values ('tempo bench')$$, '23505', 'a client can''t repeat their coach''s exercise');

select t_as(:nico);
insert into exercises (name) values ('Pin Squat');
select ok((select count(*) = 1 from exercises where name = 'Pin Squat'), 'another person may have their own Pin Squat (and sees only theirs)');

select t_as(:fay);
insert into exercises (name) values ('Pin Squat');
select ok((select library = 'user' from exercises where name = 'Pin Squat'), 'a free member makes their own too');

select t_as(:jo);
insert into exercises (name) values ('Zercher Squat');
select ok((select library = 'app' and owner_user_id is null from exercises where name = 'Zercher Squat'),
  'an admin''s new exercise is in the App Library');

-- ── Seeing ──────────────────────────────────────────────────────────────────
select t_as(:marc);
select ok((select array_agg(name order by name) = '{Back Squat,Bench Press,Pin Squat,Tempo Bench,Zercher Squat}' from exercises),
  'a client sees the App Library, their own and their coach''s');
select t_as(:ana);
select ok((select array_agg(name order by name) = '{Back Squat,Bench Press,Pin Squat,Tempo Bench,Zercher Squat}' from exercises)
  and (select owner_user_id = :marc from exercises where name = 'Pin Squat'),
  'a coach sees the App Library, their own and their clients''');
select t_as(:ben);
select ok((select array_agg(name order by name) = '{Back Squat,Bench Press,Pin Squat,Zercher Squat}' from exercises)
  and (select owner_user_id = :nico from exercises where name = 'Pin Squat'),
  'another coach sees only their own client''s, never Ana''s or Marc''s');
select t_as(:fay);
select ok((select count(*) = 4 from exercises), 'a free member sees the App Library and their own');
select t_as(:jo);
select ok((select count(*) = 3 from exercises), 'an admin who coaches no one sees only the App Library');

-- ── Editing ─────────────────────────────────────────────────────────────────
select t_as(:ana);
update exercises set name = 'Hijacked' where owner_user_id = :marc;
select ok((select name = 'Pin Squat' from exercises where owner_user_id = :marc), 'a coach can''t edit their client''s exercise');
update exercises set name = 'Hijacked' where library = 'app';
select ok((select count(*) = 0 from exercises where name = 'Hijacked'), 'nor the App Library');
select t_as(:marc);
update exercises set equipment = 'Barbell', library = 'app', owner_user_id = null where name = 'Pin Squat';
select ok((select equipment = 'Barbell' and library = 'user' and owner_user_id = :marc from exercises where name = 'Pin Squat'),
  'an owner edits their own, but it stays theirs and private');
delete from exercises where name = 'Pin Squat';
select ok((select count(*) = 1 from exercises where name = 'Pin Squat'), 'nobody deletes directly (the delete RPC does)');

-- ── Aliases ─────────────────────────────────────────────────────────────────
select t_as(:ana);
select refused(format($$insert into exercise_aliases (alias_name, exercise_id) select 'PS', id from exercises where owner_user_id = %L$$, :marc),
  '42501', 'an alias can''t point at a private exercise');

-- ── Programs ────────────────────────────────────────────────────────────────
select t_as(:ana);
insert into pl_exercise_rows (day_id, exercise_id, sets) select :marcday, id, 3 from exercises where name = 'Tempo Bench';
select ok((select exercise_name_override = 'Tempo Bench' from pl_exercise_rows r join exercises e on e.id = r.exercise_id where e.name = 'Tempo Bench'),
  'a coach programs their exercise for their client, and the row keeps its name');
insert into pl_exercise_rows (day_id, exercise_id, sets) select :marcday, id, 3 from exercises where owner_user_id = :marc;
select ok(true, 'a coach programs their client''s own exercise for them');

reset role; select t_as_service(); set role service_role;
select refused(format($$insert into pl_exercise_rows (day_id, exercise_id, sets) select %L, id, 3 from exercises where name = 'Tempo Bench'$$, :nicoday),
  '42501', 'even the server can''t put Ana''s exercise in another coach''s client''s program');
select refused(format($$insert into pl_exercise_rows (day_id, exercise_id, sets) select %L, id, 3 from exercises where owner_user_id = %L$$, :nicoday, :marc),
  '42501', 'or Marc''s exercise in Nico''s program');
insert into pl_exercise_rows (day_id, exercise_id, sets) select :nicoday, id, 3 from exercises where name = 'Bench Press';
select ok(true, 'App Library exercises go anywhere');
select ok(resolve_exercise_id('pin squat') is null, 'the server never resolves a name to someone''s private exercise');
select ok(resolve_exercise_id('squat') = '30000000-0000-0000-0000-000000000001', 'aliases still resolve');

reset role; set role authenticated;
select t_as(:nico);
insert into pl_exercise_rows (day_id, exercise_name_override, sets) values (:nicoday, 'pin squat', 3);
select ok((select e.owner_user_id = :nico from pl_exercise_rows r join exercises e on e.id = r.exercise_id
            where r.exercise_name_override = 'pin squat'), 'a typed name links to the athlete''s own exercise');
select t_as(:ben);
insert into pl_exercise_rows (day_id, exercise_name_override, sets) values (:nicoday, 'Tempo Bench', 3);
select ok((select exercise_id is null from pl_exercise_rows where exercise_name_override = 'Tempo Bench' and day_id = :nicoday),
  'but never to another coach''s');
select ok(resolve_exercise_id('back squat') = '30000000-0000-0000-0000-000000000001', 'the App Library resolves first');

select t_as(:marc);
insert into athlete_programs (owner_id, title, days)
  select :marc, 'Mine', jsonb_build_array(jsonb_build_object('exercises', jsonb_agg(jsonb_build_object('exercise_id', id))))
    from exercises where name in ('Pin Squat', 'Tempo Bench', 'Bench Press');
select ok(true, 'a saved program uses the App Library, your own and your coach''s');
select refused($$update athlete_programs set visibility = 'community' where title = 'Mine'$$, '42501',
  'a shared program can only use App Library exercises');
reset role;
select id as tempo from exercises where name = 'Tempo Bench' \gset
set role authenticated;
select t_as(:nico);
select refused(format($$insert into athlete_programs (owner_id, title, days) values (%L, 'Borrowed', jsonb_build_array(jsonb_build_object('exercises', jsonb_build_array(jsonb_build_object('exercise_id', %L::text)))))$$, :nico, :'tempo'),
  '42501', 'nobody saves a program with someone else''s private exercise (even knowing its id)');

-- ── Archive, restore, delete ────────────────────────────────────────────────
select t_as(:marc);
insert into exercises (name) values ('Spoto Press');
update exercises set archived = true where name = 'Spoto Press';
select ok((select archived from exercises where name = 'Spoto Press'), 'an owner archives their own');
update exercises set archived = false where name = 'Spoto Press';
select ok((select not archived from exercises where name = 'Spoto Press'), 'and restores it');

select ok(delete_own_exercise((select id from exercises where name = 'Spoto Press')) = 'deleted', 'an unused one is deleted');
select ok((select count(*) = 0 from exercises where name = 'Spoto Press'), '(gone)');
select ok(delete_own_exercise((select id from exercises where owner_user_id = :marc and name = 'Pin Squat')) = 'hidden',
  'one that history uses is hidden instead');
select ok((select archived and deleted_at is not null from exercises where owner_user_id = :marc and name = 'Pin Squat'),
  '(archived, deleted)');
update exercises set archived = false, deleted_at = null where owner_user_id = :marc and name = 'Pin Squat';
select ok((select archived and deleted_at is not null from exercises where owner_user_id = :marc and name = 'Pin Squat'),
  'a deleted one can''t be restored');
select ok((select count(*) = 2 from pl_exercise_rows r join exercises e on e.id = r.exercise_id where r.day_id = :marcday),
  'and every program row still has it');
select t_as(:nico);
select refused(format($$select delete_own_exercise(id) from exercises where name = 'Bench Press'$$), '42501', 'nobody deletes an App Library exercise this way');
reset role; select t_as_service();
select refused(format($$select delete_own_exercise(id) from exercises where owner_user_id = %L and name = 'Tempo Bench'$$, :ana), '42501',
  'or someone else''s');

reset role;
select 'custom-exercises: all assertions passed';
