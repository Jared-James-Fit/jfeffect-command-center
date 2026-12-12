\set ON_ERROR_STOP 1
-- Jo admin …0a · Ana coach …a1 (Marc …0c) · Ben coach …b1 (Nico …0d) · Fay free member …0f
create function expect_error(_sql text, _code text, _what text) returns void language plpgsql as $$
begin
  begin
    execute _sql;
  exception when others then
    if sqlstate <> _code then raise exception 'ASSERT % : expected %, got % (%)', _what, _code, sqlstate, sqlerrm; end if;
    raise notice 'ok: %', _what;
    return;
  end;
  raise exception 'ASSERT % : expected error %, none raised', _what, _code;
end $$;
create function ok(_cond boolean, _what text) returns void language plpgsql as $$
begin
  if not coalesce(_cond, false) then raise exception 'ASSERT %', _what; end if;
  raise notice 'ok: %', _what;
end $$;
grant execute on function expect_error(text, text, text), ok(boolean, text) to authenticated;

set role authenticated;

-- reading the library: every non-admin login, with or without a coach
select t_as('00000000-0000-0000-0000-00000000000f');
select ok((select count(*) from exercises where owner_user_id is null and name in ('Back Squat', 'Bench Press')) = 2, 'a free member reads the global library');
select t_as('00000000-0000-0000-0000-00000000000c');
select ok((select count(*) from exercises where owner_user_id is null and name in ('Back Squat', 'Bench Press')) = 2, 'a coached client reads the global library');
select t_as('00000000-0000-0000-0000-0000000000b1');
select ok((select count(*) from exercises where owner_user_id is null and name in ('Back Squat', 'Bench Press')) = 2, 'a coach reads the global library');

-- creating
select t_as('00000000-0000-0000-0000-00000000000f');
insert into exercises (id, name) values ('70000000-0000-0000-0000-0000000000f1', 'Fay Curl');
select ok((select owner_user_id from exercises where id = '70000000-0000-0000-0000-0000000000f1') = '00000000-0000-0000-0000-00000000000f', 'a free member adds an exercise, owned by them');
insert into exercises (id, name) values ('70000000-0000-0000-0000-0000000000f2', 'Tempo Bench');
select t_as('00000000-0000-0000-0000-00000000000c');
insert into exercises (id, name) values ('70000000-0000-0000-0000-0000000000c1', 'Tempo Bench');
select ok(true, 'a client adds the same name as someone else''s own (separate libraries)');
select expect_error($$insert into exercises (name) values ('Bench Press')$$, '23505', 'nobody re-creates a global exercise');
select expect_error($$insert into exercises (name, owner_user_id) values ('Sneaky', '00000000-0000-0000-0000-00000000000f')$$, '42501', 'nobody adds into someone else''s library');

-- seeing
select ok(not exists (select 1 from exercises where id = '70000000-0000-0000-0000-0000000000f1'), 'another client can''t see a member''s exercise');
select t_as('00000000-0000-0000-0000-0000000000a1');
select ok(exists (select 1 from exercises where id = '70000000-0000-0000-0000-0000000000c1'), 'a coach reads their client''s exercise');

-- editing
select t_as('00000000-0000-0000-0000-00000000000f');
update exercises set name = 'Fay Hammer Curl' where id = '70000000-0000-0000-0000-0000000000f1';
select ok((select name from exercises where id = '70000000-0000-0000-0000-0000000000f1') = 'Fay Hammer Curl', 'the owner renames their own');
select expect_error($$update exercises set owner_user_id = null where id = '70000000-0000-0000-0000-0000000000f1'$$, '42501', 'only an admin makes one global');
select t_as('00000000-0000-0000-0000-00000000000d');
update exercises set name = 'Hacked' where id = '70000000-0000-0000-0000-0000000000f1';
select t_as('00000000-0000-0000-0000-00000000000f');
select ok((select name from exercises where id = '70000000-0000-0000-0000-0000000000f1') = 'Fay Hammer Curl', 'nobody else edits it');
update exercises set archived = true where id = '70000000-0000-0000-0000-0000000000f1';
update exercises set archived = false where id = '70000000-0000-0000-0000-0000000000f1';
select ok(not (select archived from exercises where id = '70000000-0000-0000-0000-0000000000f1'), 'the owner archives and restores');

-- coaches and admins as before
select t_as('00000000-0000-0000-0000-0000000000a1');
insert into exercises (name) values ('Ana Spoto Press');
select ok((select owner_user_id from exercises where name = 'Ana Spoto Press') = '00000000-0000-0000-0000-0000000000a1', 'a coach still adds to their own');
select t_as('00000000-0000-0000-0000-00000000000a');
insert into exercises (name) values ('Pendlay Row');
select ok((select owner_user_id from exercises where name = 'Pendlay Row') is null, 'an admin still adds to the global library');

-- deleting
select t_as('00000000-0000-0000-0000-00000000000d');
select expect_error($$select delete_own_exercise('70000000-0000-0000-0000-0000000000f2')$$, '42501', 'nobody deletes someone else''s');
select t_as('00000000-0000-0000-0000-00000000000f');
select expect_error($$select delete_own_exercise('30000000-0000-0000-0000-000000000002')$$, '42501', 'nobody deletes a global one this way');
reset role;
insert into member_set_logs (exercise_id) values ('70000000-0000-0000-0000-0000000000f1');
set role authenticated;
select ok(delete_own_exercise('70000000-0000-0000-0000-0000000000f1') = 'archived', 'one with logged sets is archived, not deleted');
select ok((select archived from exercises where id = '70000000-0000-0000-0000-0000000000f1'), 'and stays, archived');
select ok(delete_own_exercise('70000000-0000-0000-0000-0000000000f2') = 'deleted', 'an unused one is deleted');
reset role;
select ok(not exists (select 1 from exercises where id = '70000000-0000-0000-0000-0000000000f2'), 'and is gone');
select ok(exists (select 1 from member_set_logs where exercise_id = '70000000-0000-0000-0000-0000000000f1'), 'history still points at the archived one');

select 'member-exercises: all assertions passed';
