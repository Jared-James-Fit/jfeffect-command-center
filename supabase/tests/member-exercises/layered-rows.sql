\set ON_ERROR_STOP 1
-- Rows made while 0059_custom_exercises was live: a coach's and a member's own, and
-- one that model "deleted" (hidden) because history used it.
set role authenticated;
select t_as('00000000-0000-0000-0000-0000000000a1');
insert into exercises (id, name) values ('80000000-0000-0000-0000-0000000000a1', 'Ana Pin Squat');
select t_as('00000000-0000-0000-0000-00000000000f');
insert into exercises (id, name) values ('80000000-0000-0000-0000-0000000000f1', 'Fay Cable Fly');
insert into exercises (id, name) values ('80000000-0000-0000-0000-0000000000f2', 'Fay Old Move');
reset role;
insert into member_set_logs (exercise_id) values ('80000000-0000-0000-0000-0000000000f2');
set role authenticated;
select t_as('00000000-0000-0000-0000-00000000000f');
select delete_own_exercise('80000000-0000-0000-0000-0000000000f2');
reset role;
select t_as('00000000-0000-0000-0000-00000000000f');
set role authenticated;
do $$ begin
  if (select count(*) from exercises where owner_user_id is null) < 2 then raise exception 'ASSERT member reads global while both models are live'; end if;
end $$;
reset role;
select 'layered rows: ok' as "ok:";
