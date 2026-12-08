-- Independent gym leaderboard; existing meet and mixed RPCs remain intact.
-- Total = sum of best e1RMs for eligible sets of 1–10 reps.
-- Exposes only ranking facts, not private workout IDs or notes.
begin;
CREATE OR REPLACE FUNCTION public.get_strength_board_gym(_as_user uuid DEFAULT NULL::uuid, _audience text DEFAULT 'community'::text)
 RETURNS TABLE(person text, client_id uuid, athlete_id uuid, display_name text, avatar_url text, is_me boolean, is_coach boolean, is_alumni boolean, sex text, lift text, kg numeric, reps integer, source text, lifted_on date, meet_name text, federation text, bw_kg numeric, bw_multiple numeric, abs_rank integer, p4p_rank integer, all_rank integer, abs_count integer, p4p_count integer, all_count integer, squat_kg numeric, bench_kg numeric, deadlift_kg numeric, squat_reps integer, bench_reps integer, deadlift_reps integer, gl_points numeric, gym_details jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with viewer as (select public.portal_viewer_uid(_as_user) uid),
  valid as materialized (
    select s.*, jsonb_build_object('lift',s.lift,'exercise',e.name,'day',s.lift_day,
        'load_kg',s.load_kg,'reps',s.reps,'estimated_kg',s.e1rm_kg) detail
    from public.strength_board_sets() s
    join public.pl_row_results r on r.id = s.result_id
    join public.pl_exercise_rows er on er.id = r.row_id
    join public.exercises e on e.id = er.exercise_id
    where coalesce(s.review, '') <> 'excluded' and (s.flag is null or s.review = 'approved')
      and (public.league_audience_is_all(_audience) or public.league_in_audience(s.client_id, _audience))
  ),
  best as (
    select distinct on (v.client_id, v.lift) v.*
    from valid v
    order by v.client_id, v.lift, v.load_kg desc, v.reps desc, v.lifted_at, v.result_id
  ),
  estimate_best as (
    select distinct on (v.client_id, v.lift) v.*
    from valid v
    where v.reps between 1 and 10 and v.e1rm_kg > 0
    order by v.client_id, v.lift, v.e1rm_kg desc, v.load_kg desc, v.lifted_at, v.result_id
  ),
  training as (
    select 'c:' || b.client_id person, b.lift, b.load_kg kg, b.reps, b.lift_day d, b.bw_kg, 'training'::text source,
      null::text meet_name, null::text federation, b.client_id::text || b.lift cand,
      null::numeric squat_kg, null::numeric bench_kg, null::numeric deadlift_kg,
      null::int squat_reps, null::int bench_reps, null::int deadlift_reps,
      null::numeric gl_points, jsonb_build_array(b.detail) gym_details
    from best b
    union all
    select 'c:' || b.client_id, 'total', sum(b.e1rm_kg), null::int, max(b.lift_day),
      case when count(b.bw_kg) = 3 then (array_agg(b.bw_kg order by b.lifted_at desc, b.result_id))[1] end,
      'training', null, null, b.client_id::text || 'total',
      max(b.e1rm_kg) filter (where b.lift = 'squat'), max(b.e1rm_kg) filter (where b.lift = 'bench'), max(b.e1rm_kg) filter (where b.lift = 'deadlift'),
      max(b.reps) filter (where b.lift = 'squat'), max(b.reps) filter (where b.lift = 'bench'), max(b.reps) filter (where b.lift = 'deadlift'),
      null::numeric, jsonb_agg(b.detail order by case b.lift when 'squat' then 1 when 'bench' then 2 else 3 end)
    from estimate_best b
    group by b.client_id
    having count(*) = 3
  ),
  meet_athletes as materialized (
    select a.id, a.client_id, a.athlete_name, a.sex, lower(coalesce(a.status, 'active')) = 'retired' retired,
      case when a.client_id is not null then 'c:' || a.client_id else 'a:' || a.id end person
    from public.powerlifting_athletes a
  ),
  cands as materialized (
    select * from training
  ),
  people as materialized (
    select p.person, c.id client_id, ma.id athlete_id, c.user_id,
      case when c.id is not null then
        coalesce(
        CASE WHEN c.user_id IS NOT NULL AND coalesce(c.archived, false) = false AND c.archived_at IS NULL
                   AND coalesce(c.status, '') NOT IN ('Archived', 'Deactivated', 'Deleted')
                   AND coalesce(c.portal_access_disabled, false) = false
             THEN public.community_format_name(c.first_name, c.last_name, c.full_name) END,
        coalesce(nullif(trim(trim(coalesce(c.first_name, '')) || ' ' || left(trim(coalesce(c.last_name, '')), 1)), ''),
          split_part(coalesce(c.full_name, 'Athlete'), ' ', 1)))
      else
        trim(split_part(trim(ma.athlete_name), ' ', 1) || ' ' || left(regexp_replace(trim(ma.athlete_name), '^.*\s', ''), 1))
      end display_name,
      public.community_avatar(pr.id) AS avatar_url,
      case when c.id is not null
        then coalesce(c.archived, false) or c.archived_at is not null or coalesce(c.status, '') = 'Archived'
        else coalesce(ma.retired, false) end is_alumni,
      case
        when lower(coalesce(c.sex, ma.sex, pa.sex, '')) like 'f%' then 'female'
        when lower(coalesce(c.sex, ma.sex, pa.sex, '')) like 'm%' then 'male'
      end sex
    from (select distinct person from cands) p
    left join public.clients c on c.id = case when p.person like 'c:%' then substr(p.person, 3)::uuid end
    left join lateral (
      select m.* from meet_athletes m where m.person = p.person order by (m.client_id is not null) desc limit 1
    ) ma on true
    left join lateral (
      select a.sex from public.powerlifting_athletes a where a.client_id = c.id order by a.created_at limit 1
    ) pa on true
    left join public.profiles pr on pr.id = c.user_id
  ),
  abs_best as (
    select distinct on (x.person, x.lift) x.person, x.lift, x.cand
    from cands x
    order by x.person, x.lift, x.kg desc, (x.source = 'meet') desc, x.d
  ),
  p4p_best as (
    select distinct on (x.person, x.lift) x.person, x.lift, x.cand, x.kg / x.bw_kg ratio
    from cands x
    where x.bw_kg is not null
    order by x.person, x.lift, x.kg / x.bw_kg desc, x.kg desc, (x.source = 'meet') desc, x.d
  ),
  abs_ranked as (
    select b.person, b.lift, b.cand,
      (row_number() over (partition by b.lift order by x.kg desc, (x.source = 'meet') desc, x.d))::int all_rank,
      (count(*) over (partition by b.lift))::int all_count,
      case when pe.sex is not null then (row_number() over (
        partition by b.lift, pe.sex is not null, pe.sex order by x.kg desc, (x.source = 'meet') desc, x.d))::int end abs_rank,
      case when pe.sex is not null then (count(*) over (partition by b.lift, pe.sex is not null, pe.sex))::int end abs_count
    from abs_best b
    join cands x on x.cand = b.cand
    join people pe on pe.person = b.person
  ),
  p4p_ranked as (
    select b.person, b.lift, b.cand,
      (row_number() over (partition by b.lift order by b.ratio desc, x.kg desc, (x.source = 'meet') desc, x.d))::int p4p_rank,
      (count(*) over (partition by b.lift))::int p4p_count
    from p4p_best b
    join cands x on x.cand = b.cand
  ),
  picked as (
    select coalesce(ar.person, pr.person) person, coalesce(ar.lift, pr.lift) lift, coalesce(ar.cand, pr.cand) cand,
      ar.abs_rank, pr.p4p_rank, ar.all_rank, ar.abs_count, pr.p4p_count, ar.all_count
    from abs_ranked ar
    full join p4p_ranked pr on pr.person = ar.person and pr.lift = ar.lift and pr.cand = ar.cand
  )
  select pe.person, pe.client_id, pe.athlete_id, pe.display_name, pe.avatar_url,
    coalesce(pe.user_id = v.uid, false), coalesce(public.community_is_coach(pe.user_id), false), pe.is_alumni,
    pe.sex, p.lift, round(x.kg, 1), x.reps, x.source, x.d, x.meet_name, x.federation,
    round(x.bw_kg, 1), round(x.kg / x.bw_kg, 2),
    p.abs_rank, p.p4p_rank, p.all_rank,
    max(p.abs_count) over (partition by p.lift, pe.sex), max(p.p4p_count) over (partition by p.lift), max(p.all_count) over (partition by p.lift),
    round(x.squat_kg, 1), round(x.bench_kg, 1), round(x.deadlift_kg, 1),
    x.squat_reps, x.bench_reps, x.deadlift_reps, round(x.gl_points, 2), x.gym_details
  from picked p
  join cands x on x.cand = p.cand
  join people pe on pe.person = p.person
  cross join viewer v
  where v.uid is not null
  order by p.lift, p.all_rank nulls last, p.p4p_rank
$function$;
revoke all on function public.get_strength_board_gym(uuid, text) from public, anon;
grant execute on function public.get_strength_board_gym(uuid, text) to authenticated, service_role;
commit;
