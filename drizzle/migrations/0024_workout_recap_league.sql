-- Prospective Performance League habits and the workout recap's read of the same award steps.
-- The migration runner owns the transaction. No history is replayed.
create table public.league_scoring_activation (
  singleton boolean primary key default true check (singleton),
  starts_on date not null check (extract(day from starts_on) = 1)
);
alter table public.league_scoring_activation enable row level security;
revoke all on public.league_scoring_activation from public, anon, authenticated;
insert into public.league_scoring_activation (starts_on)
select (date_trunc('month', public.instant_to_local(now(), public.league_tz())) + interval '1 month')::date;

create function public.league_scoring_starts()
returns date language sql stable security definer set search_path = public as $$
  select starts_on from public.league_scoring_activation where singleton
$$;
revoke all on function public.league_scoring_starts() from public, anon, authenticated;

-- Keep the existing historical bounds and use the project's Winnipeg clock
-- for the new scoring period, including the hour at the month boundary.
create or replace function public.league_month_bounds(_month date default null, _now timestamptz default now())
returns table(month_start date, month_end date, start_at timestamptz, end_at timestamptz,
              final_week_start date, freeze_at timestamptz, days_in_month integer)
language sql stable security definer set search_path = public as $$
  with dates as (
    select date_trunc('month', coalesce(_month, public.instant_to_local(_now, public.league_tz())::date))::date local_month,
           date_trunc('month', coalesce(_month, (_now at time zone public.league_tz())::date))::date legacy_month
  ), bounds as (
    select case when local_month >= public.league_scoring_starts() then local_month else legacy_month end ms,
           local_month >= public.league_scoring_starts() next_rules
    from dates
  ), days as (
    select *, (ms + interval '1 month')::date end_day from bounds
  )
  select ms, end_day - 1,
    case when next_rules then public.local_to_instant(ms::timestamp, public.league_tz())
         else ms::timestamp at time zone public.league_tz() end,
    case when end_day >= public.league_scoring_starts() then public.local_to_instant(end_day::timestamp, public.league_tz())
         else end_day::timestamp at time zone public.league_tz() end,
    end_day - 7,
    case when next_rules then public.local_to_instant((end_day - 7)::timestamp, public.league_tz())
         else (end_day - 7)::timestamp at time zone public.league_tz() end,
    end_day - ms
  from days
$$;

-- Athletes without a due coaching check-in can record a private weekly reflection.
-- The answers are never sent to coaching, public rankings, analytics or an AI service.
create table public.league_personal_checkins (
  client_id uuid not null references public.clients(id) on delete cascade,
  week_start date not null,
  submitted_at timestamptz not null default now(),
  training smallint not null check (training between 1 and 5),
  recovery smallint not null check (recovery between 1 and 5),
  focus text not null check (focus in ('training','recovery','nutrition','consistency')),
  primary key (client_id, week_start)
);
alter table public.league_personal_checkins enable row level security;
revoke all on public.league_personal_checkins from public, anon, authenticated;

create function public.league_checkin_steps(_from date, _to date, _now timestamptz, _client uuid)
returns table(client_id uuid, week_start date, awarded_at timestamptz)
language sql stable security definer set search_path = public as $$
  with candidates as (
    select m.client_id,
      coalesce(date_trunc('week', o.due_local_date::timestamp)::date, public.league_week_of(m.submitted_at)) week_start,
      m.submitted_at awarded_at
    from public.messenger_checkins m
    left join public.client_task_occurrences o on o.id = m.occurrence_id and o.client_id = m.client_id
    where m.task_type = 'weekly_checkin' and m.status = 'completed'
      and m.submitted_at between public.local_to_instant((_from - 10)::timestamp, public.league_tz()) and _now
      and (_client is null or m.client_id = _client)
      and m.answers->>'week_rating' ~ '^[1-5]$' and m.answers->>'training_rating' ~ '^[1-5]$'
      and m.answers->>'nutrition_rating' ~ '^[1-5]$'
      and (o.id is null or public.instant_to_local(m.submitted_at, public.league_tz())::date
            between o.due_local_date - 6 and o.due_local_date + 3)
    union all
    select p.client_id, p.week_start, p.submitted_at
    from public.league_personal_checkins p
    where p.week_start >= _from - 14 and p.submitted_at <= _now
      and (_client is null or p.client_id = _client)
  ), firsts as (
    select c.client_id, c.week_start, min(c.awarded_at) awarded_at
    from candidates c
    where c.awarded_at >= public.local_to_instant(public.league_scoring_starts()::timestamp, public.league_tz())
    group by c.client_id, c.week_start
  )
  select f.client_id, f.week_start, f.awarded_at from firsts f
  where f.awarded_at >= public.local_to_instant(_from::timestamp, public.league_tz())
    and f.awarded_at < public.local_to_instant(_to::timestamp, public.league_tz())
$$;
revoke all on function public.league_checkin_steps(date, date, timestamptz, uuid) from public, anon, authenticated;

-- The current due coaching occurrence, if any. A future or old occurrence
-- does not deny someone their own check-in this week.
create function public.league_due_checkin(_client uuid, _week date)
returns uuid language sql stable security definer set search_path = public as $$
  select m.id
  from public.messenger_checkins m
  join public.client_task_occurrences o on o.id = m.occurrence_id and o.client_id = m.client_id
  where m.client_id = _client and m.task_type = 'weekly_checkin' and m.status = 'pending'
    and o.status not in ('completed','skipped') and o.due_local_date between _week and _week + 6
  order by o.due_local_date, m.id limit 1
$$;
revoke all on function public.league_due_checkin(uuid, date) from public, anon, authenticated;

create function public.save_league_personal_checkin(_training smallint, _recovery smallint, _focus text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  athlete uuid;
  week_of date := public.league_week_of(now());
begin
  select c.id into athlete from public.clients c
    where c.user_id = auth.uid() and not coalesce(c.archived, false)
      and c.archived_at is null and coalesce(c.status, '') not in ('Archived', 'Deactivated', 'Pending deletion')
    order by c.id limit 1;
  if athlete is null or public.instant_to_local(now(), public.league_tz())::date < public.league_scoring_starts() then
    raise exception 'Weekly reflection is unavailable' using errcode = '42501';
  end if;
  if public.league_due_checkin(athlete, week_of) is not null then
    raise exception 'Use the weekly check-in in your coach chat';
  end if;
  insert into public.league_personal_checkins (client_id, week_start, training, recovery, focus)
  select athlete, week_of, _training, _recovery, _focus
  where not exists (
    select 1 from public.league_checkin_steps(week_of - 7, week_of + 7, now(), athlete) s where s.week_start = week_of
  ) on conflict do nothing;
  return exists (
    select 1 from public.league_checkin_steps(week_of - 7, week_of + 7, now(), athlete) s where s.week_start = week_of
  );
end
$$;
revoke all on function public.save_league_personal_checkin(smallint, smallint, text) from public, anon;
grant execute on function public.save_league_personal_checkin(smallint, smallint, text) to authenticated;

-- One replay for standings, rank tiebreaks and point attribution in the recap.
-- Record rows with zero net new points still carry their tier for the record breakdown.
create function public.league_award_steps(_month date, _now timestamptz, _client uuid default null)
returns table(client_id uuid, awarded_at timestamptz, kind text, points integer,
              source_key text, lift_key text, tier integer)
language sql stable security definer set search_path = public as $$
with bounds as (
  select b.*, b.month_start >= public.league_scoring_starts() habits
  from public.league_month_bounds(_month, _now) b
),
events as (
  select e.*, coalesce(dc.day_id, e.source_id) unit_id,
    (e.occurred_at at time zone public.league_tz())::date log_day
  from public.athlete_xp_events e cross join bounds b
  left join public.pl_day_completions dc on dc.id = e.source_id and e.event_type in ('workout_completed','workout_fully_logged')
  where e.occurred_at >= b.start_at and e.occurred_at < b.end_at
    and (_client is null or e.client_id = _client)
    and (case when b.habits and e.event_type in ('bodyweight','water_logged') then
      e.created_at <= _now and e.created_at < b.end_at
      and public.instant_to_local(e.created_at, public.league_tz())::date =
          (e.occurred_at at time zone public.league_tz())::date
      and (e.event_type = 'water_logged' or e.source_table = 'progress_bodyweight')
    else e.occurred_at <= _now end)
    and (e.event_type in ('workout_completed','workout_fully_logged','bodyweight','community_post')
      or (b.habits and e.event_type = 'water_logged'))
),
posts as (
  select e.*, row_number() over (partition by e.client_id,
    case when b.habits then public.league_week_of(e.occurred_at)
         else date_trunc('week', e.occurred_at at time zone public.league_tz())::date end
    order by e.occurred_at, e.id) position
  from public.athlete_xp_events e cross join bounds b
  where e.event_type = 'community_post' and (_client is null or e.client_id = _client)
    and e.occurred_at >= b.start_at - case when b.habits then interval '7 days' else interval '0 days' end
    and e.occurred_at < b.end_at and e.occurred_at <= _now
),
record_rows as (
  select c.id client_id, r.exercise_key, r.workout_at, r.workout_key,
    case when r.is_atpr then 3 when r.is_program_pr then 2 when r.is_block_pr then 1 else 0 end tier
  from public.clients c cross join bounds b
  cross join lateral (
    select x.exercise_key, x.workout_key, x.completed, x.workout_at, x.is_atpr, x.is_program_pr, x.is_block_pr
      from public.client_rep_records(c.id) x
    union all
    select x.exercise_key, x.workout_key, x.completed, x.workout_at, x.is_atpr, x.is_program_pr, x.is_block_pr
      from public.client_load_records(c.id) x
  ) r
  where b.month_start >= public.league_records_start_month()
    and (_client is null or c.id = _client)
    and not coalesce(c.archived,false) and c.archived_at is null and coalesce(c.status,'') <> 'Archived'
    and r.completed and r.workout_at >= b.start_at and r.workout_at < b.end_at and r.workout_at <= _now
),
ordered_records as (
  select r.*, row_number() over (partition by r.client_id order by r.workout_at, r.exercise_key, r.tier, r.workout_key) ord,
    max(case r.tier when 3 then 10 when 2 then 5 when 1 then 3 else 0 end)
      over (partition by r.client_id, r.exercise_key order by r.workout_at, r.tier, r.workout_key rows unbounded preceding) best
  from record_rows r
),
upgrades as (
  select r.*, r.best - coalesce(lag(r.best) over (partition by r.client_id, r.exercise_key order by r.ord), 0) inc
  from ordered_records r
),
capped as (
  select r.*, least(40, sum(r.inc) over (partition by r.client_id order by r.ord rows unbounded preceding)) capped
  from upgrades r
)
select e.client_id, min(e.occurred_at), e.event_type,
  case e.event_type when 'workout_completed' then 10 else 5 end,
  (array_agg(e.source_id::text order by e.occurred_at, e.id))[1], null::text, null::integer
from events e where e.event_type in ('workout_completed','workout_fully_logged') and e.unit_id is not null
group by e.client_id, e.event_type, e.unit_id
union all
select e.client_id, min(case when b.habits then e.created_at else e.occurred_at end), e.event_type,
  case when e.event_type = 'bodyweight' and b.habits then 10 else 5 end, e.log_day::text, null, null
from events e cross join bounds b where e.event_type in ('bodyweight','water_logged')
group by e.client_id, e.event_type, e.log_day, b.habits
union all
select e.client_id, e.occurred_at, e.event_type, 15, e.source_id::text, null, null
from posts e cross join bounds b where e.position <= 2 and e.occurred_at >= b.start_at
union all
select r.client_id, r.workout_at, 'record',
  (r.capped - coalesce(lag(r.capped) over (partition by r.client_id order by r.ord), 0))::int, r.workout_key, r.exercise_key, r.tier
from capped r
union all
select s.client_id, s.awarded_at, 'weekly_checkin', 15, s.week_start::text, null, null
from bounds b cross join lateral public.league_checkin_steps(b.month_start, b.month_end + 1, _now, _client) s
where b.habits
$$;
revoke all on function public.league_award_steps(date, timestamptz, uuid) from public, anon, authenticated;

create function public.league_month_scores_with_habits(_month date default null, _now timestamptz default now())
returns table(
  client_id uuid,
  user_id uuid,
  display_name text,
  avatar_url text,
  qualified boolean,
  bodyweight_value numeric,
  bodyweight_unit text,
  bodyweight_logged_at date,
  workouts_completed integer,
  fully_logged integer,
  bodyweight_logs integer,
  improved_exercises integer,
  workout_points integer,
  logging_points integer,
  bodyweight_points integer,
  improvement_points integer,
  atpr_lifts integer,
  program_pr_lifts integer,
  block_pr_lifts integer,
  last_record_at timestamptz,
  base_total integer,
  match_points integer,
  total_points integer,
  rank integer,
  eligible_workouts integer,
  completed_eligible integer,
  adherence_pct numeric,
  needed_workouts integer,
  open_workouts integer,
  boost_possible boolean,
  boost_qualified boolean,
  legit_workout_points integer,
  ceiling_points integer,
  coverage numeric,
  match_target integer,
  projected_match integer,
  projected_total integer,
  boost_status text,
  boost_reason text,
  finalized boolean,
  month_start date,
  final_week_start date,
  is_final_week boolean,
  month_closed boolean,
  community_posts integer,
  community_points integer,
  water_points integer,
  checkin_points integer
)
language sql stable security definer set search_path to 'public' as $function$
with bounds as (select * from public.league_month_bounds(_month, _now)),
flags as (
  select b.*,
    (_now >= b.end_at) month_closed,
    (_now >= b.freeze_at and _now < b.end_at) is_final_week,
    exists (select 1 from public.league_month_awards a where a.league_month = b.month_start) finalized
  from bounds b
),
base as (
  select c.id client_id, c.user_id,
    coalesce(nullif(trim(coalesce(c.first_name,'')||' '||left(coalesce(c.last_name,''),1)),''),split_part(coalesce(c.full_name,'Athlete'),' ',1)) display_name,
    public.community_avatar(p.id) as avatar_url,
    (c.created_at at time zone public.league_tz())::date joined_on
  from public.clients c left join public.profiles p on p.id = c.user_id
  where coalesce(c.archived,false) = false and c.archived_at is null and coalesce(c.status,'') <> 'Archived'
),
bodyweight_sources as (
  select pb.user_id, pb.weight_value, pb.weight_unit, pb.logged_date, pb.created_at
  from public.progress_bodyweight pb where pb.weight_value is not null and pb.weight_value > 0
  union all
  select c.user_id, pm.bodyweight, coalesce(pm.bodyweight_unit,'lb'), pm.entry_date, pm.created_at
  from public.progress_metrics pm join public.clients c on c.id = pm.client_id
  where pm.bodyweight is not null and pm.bodyweight > 0
),
current_bw as (
  select distinct on (bs.user_id) bs.user_id, bs.weight_value, bs.weight_unit, bs.logged_date
  from bodyweight_sources bs order by bs.user_id, bs.logged_date desc, bs.created_at desc
),
steps as materialized (
  select s.* from flags f cross join lateral public.league_award_steps(f.month_start, _now) s
),
event_counts as (
  select s.client_id,
    count(*) filter (where s.kind = 'workout_completed')::int workouts_completed,
    count(*) filter (where s.kind = 'workout_fully_logged')::int fully_logged,
    count(*) filter (where s.kind = 'bodyweight')::int bodyweight_logs,
    sum(s.points) filter (where s.kind = 'bodyweight')::int bodyweight_points,
    sum(s.points) filter (where s.kind = 'water_logged')::int water_points,
    sum(s.points) filter (where s.kind = 'weekly_checkin')::int checkin_points,
    count(*) filter (where s.kind = 'community_post')::int community_posts
  from steps s group by s.client_id
),
valid_sets as (
  select r.client_id, er.exercise_id, r.completed_at,
    (coalesce(r.normalized_kg, r.actual_load_kg,
      case when lower(coalesce(r.actual_load_unit, r.entered_unit)) = 'lb'
        then coalesce(r.actual_load, r.entered_value) * 0.45359237
        else coalesce(r.actual_load, r.entered_value) end)
      * 36.0 / (37.0 - r.actual_reps)) e1rm_kg
  from public.pl_row_results r join public.pl_exercise_rows er on er.id = r.row_id
  where er.exercise_id is not null and coalesce(r.is_working_set,true) = true
    and coalesce(r.load_type,'external') = 'external' and r.actual_reps between 1 and 12
    and r.completed_at is not null and r.completed_at <= _now
    and coalesce(r.normalized_kg, r.actual_load_kg, r.actual_load, r.entered_value) > 0
),
improvements as (
  select cur.client_id, count(*)::int improved_exercises
  from (select s.client_id, s.exercise_id, max(s.e1rm_kg) e1rm from valid_sets s, flags f
        where s.completed_at >= f.start_at and s.completed_at < f.end_at group by 1,2) cur
  join (select s.client_id, s.exercise_id, max(s.e1rm_kg) e1rm from valid_sets s, flags f
        where s.completed_at < f.start_at group by 1,2) pri using (client_id, exercise_id)
  where pri.e1rm > 0 and cur.e1rm > pri.e1rm + 0.05
  group by cur.client_id
),
record_lifts as (
  select s.client_id, s.lift_key, max(s.tier) tier, sum(s.points) points,
    max(s.awarded_at) filter (where s.tier > 0) record_at
  from steps s where s.kind = 'record' group by s.client_id, s.lift_key
),
records as (
  select r.client_id,
    count(*) filter (where r.tier = 3)::int atpr_lifts,
    count(*) filter (where r.tier = 2)::int program_pr_lifts,
    count(*) filter (where r.tier = 1)::int block_pr_lifts,
    sum(r.points)::int record_points,
    count(*) filter (where r.tier > 0)::int record_lift_count,
    max(r.record_at) last_record_at
  from record_lifts r group by r.client_id
),
-- Adherence ledger for the month.
ledger as (
  select s.client_id, s.day_id,
    (s.excused_at is not null) excused,
    (s.removed_at is not null) removed,
    exists (
      select 1 from public.pl_day_completions dc
      where dc.day_id = s.day_id and dc.client_id = s.client_id
        and dc.completed_at is not null and dc.completed_at < f.end_at and dc.completed_at <= _now
    ) done,
    exists (
      select 1 from public.pl_day_completions dc
      where dc.day_id = s.day_id and dc.client_id = s.client_id
        and dc.completed_at >= f.start_at and dc.completed_at < f.end_at and dc.completed_at <= _now
    ) done_in_month
  from public.league_prescription_snapshots s cross join flags f
  where s.league_month = f.month_start
    and s.first_seen_at < f.freeze_at
    and (s.removed_at is null or (s.locked_at is not null and s.locked_at <= s.removed_at))
),
adherence as (
  select l.client_id,
    count(*) filter (where not l.excused or l.done)::int eligible_workouts,
    count(*) filter (where l.done)::int completed_eligible,
    count(*) filter (where l.done_in_month)::int legit_completed,
    -- Still completable this month: not done, not excused, still on the program.
    count(*) filter (where not l.done and not l.excused and not l.removed)::int open_workouts
  from ledger l group by l.client_id
),
assembled as (
  select b.client_id, b.user_id, b.display_name, b.avatar_url, b.joined_on,
    (cb.logged_date is not null) qualified,
    cb.weight_value, cb.weight_unit, cb.logged_date,
    coalesce(ec.workouts_completed,0) workouts_completed,
    coalesce(ec.fully_logged,0) fully_logged,
    coalesce(ec.bodyweight_logs,0) bodyweight_logs,
    case when f.month_start >= public.league_records_start_month()
      then coalesce(rec.record_lift_count,0) else coalesce(i.improved_exercises,0) end improved_exercises,
    case when f.month_start >= public.league_records_start_month()
      then coalesce(rec.record_points,0) else coalesce(i.improved_exercises,0) * 5 end record_or_improvement_points,
    coalesce(rec.atpr_lifts,0) atpr_lifts,
    coalesce(rec.program_pr_lifts,0) program_pr_lifts,
    coalesce(rec.block_pr_lifts,0) block_pr_lifts,
    rec.last_record_at,
    coalesce(a.eligible_workouts,0) eligible_workouts,
    coalesce(a.completed_eligible,0) completed_eligible,
    coalesce(a.legit_completed,0) legit_completed,
    coalesce(a.open_workouts,0) open_workouts,
    coalesce(ec.community_posts,0) community_posts,
    coalesce(ec.bodyweight_points,0) logged_bodyweight_points,
    coalesce(ec.water_points,0) water_points,
    coalesce(ec.checkin_points,0) checkin_points
  from base b
  left join current_bw cb on cb.user_id = b.user_id
  left join event_counts ec on ec.client_id = b.client_id
  left join improvements i on i.client_id = b.client_id
  left join records rec on rec.client_id = b.client_id
  left join adherence a on a.client_id = b.client_id
  cross join flags f
),
pointed as (
  select x.*,
    x.workouts_completed * 10 workout_points,
    x.fully_logged * 5 logging_points,
    x.logged_bodyweight_points bodyweight_points,
    x.record_or_improvement_points improvement_points,
    x.community_posts * 15 community_points,
    least(x.workouts_completed, x.legit_completed) * 10 legit_workout_points,
    -- 90% target, integer math: ceil(eligible * 0.9)
    greatest(0, (x.eligible_workouts * 9 + 9) / 10 - x.completed_eligible) needed_workouts
  from assembled x
),
ceiling as (
  -- Highest legitimate workout total among athletes on the board.
  select coalesce(max(p.legit_workout_points) filter (where p.qualified), 0) ceiling_points from pointed p
),
boosted as (
  select p.*, c.ceiling_points, f.*,
    case when p.joined_on > f.month_start
      then round(greatest(0, f.month_end - p.joined_on + 1)::numeric / f.days_in_month, 4)
      else 1::numeric end coverage,
    greatest(1, ceil(public.league_min_prescribed() *
      case when p.joined_on > f.month_start
        then greatest(0, f.month_end - p.joined_on + 1)::numeric / f.days_in_month else 1 end))::int min_prescribed
  from pointed p cross join ceiling c cross join flags f
),
eligibility as (
  select bo.*,
    (bo.eligible_workouts >= bo.min_prescribed and bo.needed_workouts = 0) boost_qualified,
    (bo.eligible_workouts >= bo.min_prescribed and bo.needed_workouts = 0)
      or (bo.eligible_workouts >= bo.min_prescribed and not bo.month_closed and bo.needed_workouts <= bo.open_workouts) boost_possible
  from boosted bo
),
targeted as (
  select bo.*,
    -- Mid-month joiners match a prorated ceiling (whole multiple of 5).
    (floor(bo.ceiling_points * bo.coverage / 5) * 5)::int match_target,
    bo.workout_points + bo.logging_points + bo.bodyweight_points + bo.improvement_points + bo.community_points + bo.water_points + bo.checkin_points base_total
  from eligibility bo
),
finalized_awards as (
  select a.client_id, a.match_points from public.league_month_awards a, flags f where a.league_month = f.month_start
),
final as (
  select t.*,
    coalesce(fa.match_points, 0) awarded_match,
    case when t.boost_possible
      then greatest(0, t.match_target - (t.workout_points + 10 * t.needed_workouts)) else 0 end projected_match
  from targeted t left join finalized_awards fa on fa.client_id = t.client_id
),
scored as (
  select fi.*,
    fi.base_total + fi.awarded_match total_points,
    case when fi.boost_possible
      then fi.base_total + 10 * fi.needed_workouts + fi.projected_match end projected_total,
    case
      when fi.eligible_workouts < fi.min_prescribed then 'none'
      when fi.boost_qualified then 'ready'
      when not fi.boost_possible then 'out'
      else 'chasing' end boost_status,
    case
      when fi.eligible_workouts = 0 then 'No prescribed workouts recorded for this month'
      when fi.eligible_workouts < fi.min_prescribed then 'Fewer than ' || fi.min_prescribed || ' prescribed workouts this month'
      when fi.boost_qualified and fi.workout_points >= fi.match_target then 'Qualified — already at or above the highest workout points'
      when fi.boost_qualified then 'Qualified — 90%+ of prescribed workouts completed'
      when not fi.boost_possible and fi.month_closed then 'Finished below 90% of prescribed workouts'
      when not fi.boost_possible then 'Can no longer reach 90% this month'
      else 'Needs ' || fi.needed_workouts || ' more prescribed workout' || case when fi.needed_workouts = 1 then '' else 's' end end boost_reason
  from final fi
),
point_steps as (
  select s.client_id, s.awarded_at at, s.points pts from steps s
  union all
  select fi.client_id, f.end_at, fi.awarded_match from final fi cross join flags f where fi.awarded_match > 0
),
point_running as (
  select ps.client_id, ps.at,
    sum(ps.pts) over (partition by ps.client_id order by ps.at, ps.pts rows unbounded preceding) running
  from point_steps ps where ps.pts > 0
),
reached as (
  select pr.client_id, min(pr.at) reached_at
  from point_running pr join scored s on s.client_id = pr.client_id
  where s.total_points > 0 and pr.running >= s.total_points
    and s.month_start >= public.league_records_start_month()
  group by pr.client_id
)
select s.client_id, s.user_id,
  coalesce((select public.community_format_name(c.first_name, c.last_name, c.full_name)
    from public.clients c where c.id = s.client_id and c.user_id = s.user_id), s.display_name),
  s.avatar_url, s.qualified,
  s.weight_value, s.weight_unit, s.logged_date,
  s.workouts_completed, s.fully_logged, s.bodyweight_logs, s.improved_exercises,
  s.workout_points, s.logging_points, s.bodyweight_points, s.improvement_points,
  s.atpr_lifts, s.program_pr_lifts, s.block_pr_lifts, s.last_record_at,
  s.base_total, s.awarded_match, s.total_points,
  (case when s.qualified then row_number() over (
      partition by s.qualified
      order by s.total_points desc, rc.reached_at asc nulls last, s.improvement_points desc, s.workout_points desc,
               s.logging_points desc, s.bodyweight_points desc, s.display_name, s.client_id) end)::int,
  s.eligible_workouts, s.completed_eligible,
  case when s.eligible_workouts > 0 then round(100.0 * s.completed_eligible / s.eligible_workouts, 1) else 0 end,
  s.needed_workouts, s.open_workouts, s.boost_possible, s.boost_qualified,
  s.legit_workout_points, s.ceiling_points, s.coverage, s.match_target,
  s.projected_match, s.projected_total, s.boost_status, s.boost_reason,
  s.finalized, s.month_start, s.final_week_start, s.is_final_week, s.month_closed,
  s.community_points, s.community_points, s.water_points, s.checkin_points
from scored s
left join reached rc on rc.client_id = s.client_id
$function$;
revoke all on function public.league_month_scores_with_habits(date, timestamptz) from public, anon, authenticated;
grant execute on function public.league_month_scores_with_habits(date, timestamptz) to service_role;

-- Preserve the installed scorer signature for rankings, snapshots, finalization and old clients.
create or replace function public.league_month_scores(_month date default null, _now timestamptz default now())
returns table(
  client_id uuid,
  user_id uuid,
  display_name text,
  avatar_url text,
  qualified boolean,
  bodyweight_value numeric,
  bodyweight_unit text,
  bodyweight_logged_at date,
  workouts_completed integer,
  fully_logged integer,
  bodyweight_logs integer,
  improved_exercises integer,
  workout_points integer,
  logging_points integer,
  bodyweight_points integer,
  improvement_points integer,
  atpr_lifts integer,
  program_pr_lifts integer,
  block_pr_lifts integer,
  last_record_at timestamptz,
  base_total integer,
  match_points integer,
  total_points integer,
  rank integer,
  eligible_workouts integer,
  completed_eligible integer,
  adherence_pct numeric,
  needed_workouts integer,
  open_workouts integer,
  boost_possible boolean,
  boost_qualified boolean,
  legit_workout_points integer,
  ceiling_points integer,
  coverage numeric,
  match_target integer,
  projected_match integer,
  projected_total integer,
  boost_status text,
  boost_reason text,
  finalized boolean,
  month_start date,
  final_week_start date,
  is_final_week boolean,
  month_closed boolean,
  community_posts integer,
  community_points integer
)
language sql stable security definer set search_path to 'public' as $function$
  select s.client_id, s.user_id, s.display_name, s.avatar_url, s.qualified,
    s.bodyweight_value, s.bodyweight_unit, s.bodyweight_logged_at, s.workouts_completed, s.fully_logged,
    s.bodyweight_logs, s.improved_exercises, s.workout_points, s.logging_points, s.bodyweight_points,
    s.improvement_points, s.atpr_lifts, s.program_pr_lifts, s.block_pr_lifts, s.last_record_at,
    s.base_total, s.match_points, s.total_points, s.rank, s.eligible_workouts,
    s.completed_eligible, s.adherence_pct, s.needed_workouts, s.open_workouts, s.boost_possible,
    s.boost_qualified, s.legit_workout_points, s.ceiling_points, s.coverage, s.match_target,
    s.projected_match, s.projected_total, s.boost_status, s.boost_reason, s.finalized,
    s.month_start, s.final_week_start, s.is_final_week, s.month_closed, s.community_posts,
    s.community_points
  from public.league_month_scores_with_habits(_month, _now) s
$function$;

create or replace function public.get_performance_league_v2(_month date default null, _as_user uuid default null, _audience text default 'community', _recap boolean default false)
returns table(client_id uuid, display_name text, avatar_url text, rank integer, is_me boolean, qualified boolean, bodyweight_value numeric, bodyweight_unit text, total_points integer, workout_points integer, logging_points integer, bodyweight_points integer, improvement_points integer, match_points integer, workouts_completed integer, fully_logged integer, boost_status text, needed_workouts integer, projected_total integer, eligible_workouts integer, completed_eligible integer, adherence_pct numeric, open_workouts integer, match_target integer, projected_match integer, month_start date, final_week_start date, is_final_week boolean, month_closed boolean, finalized boolean, atpr_lifts integer, program_pr_lifts integer, block_pr_lifts integer, last_record_at timestamp with time zone, is_coach boolean, community_posts integer, community_points integer,
  water_points integer, checkin_points integer, ranked_population integer, scoring_starts date)
language sql
stable
security definer
set search_path to 'public'
as $function$
  with viewer as (select public.portal_viewer_uid(_as_user) uid),
  -- the board's people: everyone (Community), or only active coaching clients (JF Effect Athletes), re-ranked among themselves in the same order
  scored as (
    select x.*,
      (case when public.league_audience_is_all(_audience) then x.rank
            when x.qualified and x.rank is not null then row_number() over (partition by (x.qualified and x.rank is not null) order by x.rank) end)::int arank
    from public.league_month_scores_with_habits(_month, now()) x
    where public.league_audience_is_all(_audience) or public.league_in_audience(x.client_id, _audience)
  ), own as (
    select s.arank from scored s, viewer v where s.user_id = v.uid limit 1
  )
  select s.client_id, s.display_name, s.avatar_url, s.arank, (s.user_id = v.uid), s.qualified,
    s.bodyweight_value, s.bodyweight_unit,
    s.total_points, s.workout_points, s.logging_points, s.bodyweight_points, s.improvement_points, s.match_points,
    s.workouts_completed, s.fully_logged,
    s.boost_status, s.needed_workouts, s.projected_total,
    case when s.user_id = v.uid then s.eligible_workouts end,
    case when s.user_id = v.uid then s.completed_eligible end,
    case when s.user_id = v.uid then s.adherence_pct end,
    case when s.user_id = v.uid then s.open_workouts end,
    case when s.user_id = v.uid then s.match_target end,
    case when s.user_id = v.uid then s.projected_match end,
    s.month_start, s.final_week_start, s.is_final_week, s.month_closed, s.finalized,
    s.atpr_lifts, s.program_pr_lifts, s.block_pr_lifts, s.last_record_at,
    public.community_is_coach(s.user_id),
    s.community_posts, s.community_points, s.water_points, s.checkin_points,
    (select count(*)::int from scored x where x.arank is not null), public.league_scoring_starts()
  from scored s, viewer v
  where v.uid is not null
    and s.client_id not in (select public.community_blocked_client_ids())
    and (s.user_id = v.uid or (s.qualified and (
      (not _recap and s.arank <= 50) or
      (_recap and (s.arank <= 3 or abs(s.arank - (select arank from own)) <= 4))
    )))
  order by s.qualified desc, s.arank nulls last, s.display_name
$function$;

revoke all on function public.get_performance_league_v2(date, uuid, text, boolean) from public, anon;
grant execute on function public.get_performance_league_v2(date, uuid, text, boolean) to authenticated, service_role;


create or replace function public.get_league_month_recap(_month date default null, _as_user uuid default null)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $function$
with viewer as (select public.portal_viewer_uid(_as_user) uid),
target as (
  select coalesce(_month, (b.month_start - interval '1 month')::date) m
  from public.league_month_bounds(null, now()) b
),
s as (select x.* from target t cross join lateral public.league_month_scores_with_habits(t.m, now()) x),
me as (select s.* from s, viewer v where s.user_id = v.uid limit 1),
board as (select * from s where s.qualified),
prev as (
  select p.rank, p.total_points, p.qualified
  from target t cross join lateral public.league_month_scores((t.m - interval '1 month')::date, now()) p, viewer v
  where p.user_id = v.uid limit 1
),
rivals as (
  select b.*, row_number() over (order by abs(b.total_points - me.total_points), abs(coalesce(b.rank, 999) - coalesce(me.rank, 999)), b.rank) rn
  from board b cross join me
  where b.client_id <> me.client_id
),
stats as (
  select count(*)::int athletes,
    round(avg(total_points))::int avg_points,
    max(total_points)::int top_points,
    sum(workouts_completed)::int total_workouts,
    sum(atpr_lifts)::int total_atprs
  from board
)
select case
  when not exists (select 1 from me) then null
  when (select not qualified and base_total = 0 and total_points = 0 from me) then null
  else jsonb_build_object(
    'month_start', (select m from target),
    'me', (select jsonb_build_object(
      'display_name', me.display_name, 'avatar_url', me.avatar_url,
      'qualified', me.qualified, 'rank', me.rank, 'total_points', me.total_points,
      'workout_points', me.workout_points, 'logging_points', me.logging_points,
      'bodyweight_points', me.bodyweight_points, 'water_points', me.water_points, 'checkin_points', me.checkin_points, 'community_points', me.community_points, 'improvement_points', me.improvement_points,
      'match_points', me.match_points,
      'workouts_completed', me.workouts_completed, 'fully_logged', me.fully_logged,
      'bodyweight_logs', me.bodyweight_logs, 'improved_exercises', me.improved_exercises,
      'atpr_lifts', me.atpr_lifts, 'program_pr_lifts', me.program_pr_lifts, 'block_pr_lifts', me.block_pr_lifts,
      'adherence_pct', me.adherence_pct, 'boost_qualified', me.boost_qualified,
      'beat_pct', case when (select athletes from stats) > 1 and me.rank is not null
        then round(100.0 * ((select athletes from stats) - me.rank) / ((select athletes from stats) - 1))::int end
    ) from me),
    'previous', (select jsonb_build_object('rank', prev.rank, 'total_points', prev.total_points, 'qualified', prev.qualified) from prev),
    'league', (select to_jsonb(stats) from stats),
    'podium', coalesce((select jsonb_agg(jsonb_build_object(
        'display_name', b.display_name, 'avatar_url', b.avatar_url, 'rank', b.rank, 'total_points', b.total_points,
        'is_me', b.user_id = (select uid from viewer), 'atpr_lifts', b.atpr_lifts,
        'is_coach', public.community_is_coach(b.user_id)) order by b.rank)
      from board b where b.rank <= 3), '[]'::jsonb),
    'rivals', coalesce((select jsonb_agg(jsonb_build_object(
        'display_name', r.display_name, 'avatar_url', r.avatar_url, 'rank', r.rank, 'total_points', r.total_points,
        'gap', r.total_points - (select total_points from me),
        'workouts_completed', r.workouts_completed, 'atpr_lifts', r.atpr_lifts,
        'program_pr_lifts', r.program_pr_lifts, 'improved_exercises', r.improved_exercises,
        'is_coach', public.community_is_coach(r.user_id)) order by r.rn)
      from rivals r where r.rn <= 3), '[]'::jsonb)
  )
end
$function$;

revoke all on function public.get_league_month_recap(date, uuid) from public, anon;
grant execute on function public.get_league_month_recap(date, uuid) to authenticated, service_role;

-- The existing workout details and the story use the same awarded steps.
CREATE OR REPLACE FUNCTION public.workout_points_summary(_client_id uuid, _scheduled_workout_id uuid DEFAULT NULL::uuid, _day_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  k text;
  comp record;
  b record;
  completed_pts int := 0;
  logged_pts int := 0;
  record_pts int := 0;
  month_record_points int := 0;
  lifts jsonb := '[]'::jsonb;
  level jsonb := '[]'::jsonb;
  level_total int := 0;
BEGIN
  IF NOT public.can_view_client_training(_client_id) THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  k := CASE WHEN _scheduled_workout_id IS NOT NULL THEN 'sw:' || _scheduled_workout_id ELSE 'day:' || _day_id END;

  SELECT pc.* INTO comp FROM public.pl_day_completions pc
   WHERE pc.client_id = _client_id AND pc.completed_at IS NOT NULL
     AND (pc.scheduled_workout_id = _scheduled_workout_id
       OR (pc.day_id = _day_id AND public.completion_workout_key(pc.id) = k))
    ORDER BY pc.completed_at, pc.id LIMIT 1;
  IF comp.id IS NULL THEN RETURN NULL; END IF;
  -- Records live under the key of the sets actually logged for this completion.
  k := public.completion_workout_key(comp.id);

  SELECT * INTO b FROM public.league_month_bounds(null, comp.completed_at);

  with steps as materialized (select * from public.league_award_steps(b.month_start, now(), _client_id)),
  earned as (
    select coalesce(sum(s.points) filter (where s.kind = 'workout_completed'), 0) completed,
         coalesce(sum(s.points) filter (where s.kind = 'workout_fully_logged'), 0) logged,
         coalesce(sum(s.points) filter (where s.kind = 'record'), 0) records
    from steps s
   where (s.kind in ('workout_completed','workout_fully_logged') and s.source_key = comp.id::text)
      or (s.kind = 'record' and s.source_key = k)
  ), tier_by_lift as (
    select s.lift_key, max(s.tier) tier, sum(s.points)::int points
    from steps s
    where s.kind = 'record' and s.source_key = k and s.tier > 0
    group by s.lift_key
  ), labels as (
    select r.exercise_key, min(r.exercise_name) exercise_name
    from (
      select x.exercise_key, x.exercise_name from public.client_rep_records(_client_id) x where x.workout_key = k
      union all
      select x.exercise_key, x.exercise_name from public.client_load_records(_client_id) x where x.workout_key = k
    ) r group by r.exercise_key
  )
  select e.completed, e.logged, e.records,
    (select coalesce(jsonb_agg(jsonb_build_object('exercise_name', l.exercise_name,
      'scope', case t.tier when 3 then 'atpr' when 2 then 'program_pr' else 'block_pr' end,
      'points', t.points) order by t.points desc, l.exercise_name) filter (where t.points > 0), '[]'::jsonb)
      from tier_by_lift t join labels l on l.exercise_key = t.lift_key),
    (select coalesce(sum(s.points), 0) from steps s where s.kind = 'record' and s.awarded_at <= comp.completed_at)
    into completed_pts, logged_pts, record_pts, lifts, month_record_points
  from earned e;

  -- Logging Level points for this workout.
  SELECT coalesce(jsonb_agg(jsonb_build_object('label', e.label, 'event_type', e.event_type, 'xp', e.xp) ORDER BY e.occurred_at), '[]'::jsonb),
         coalesce(sum(e.xp), 0)::int
    INTO level, level_total
    FROM public.athlete_xp_events e
   WHERE e.client_id = _client_id
     AND ((e.source_table = 'pl_day_completions' AND e.source_id = comp.id)
       OR (e.source_table = 'pl_workout_feedback' AND e.source_id IN (SELECT f.id FROM public.pl_workout_feedback f WHERE f.completion_id = comp.id)));

  RETURN jsonb_build_object(
    'month_start', b.month_start,
    'league', jsonb_build_object(
      'completed', completed_pts,
      'fully_logged', logged_pts,
      'records', record_pts,
      'record_lifts', lifts,
      'record_cap_hit', month_record_points >= 40,
      'total', completed_pts + logged_pts + record_pts),
    'level', jsonb_build_object('events', level, 'total', level_total));
END;
$function$;

-- Keep the Crew composer's eligibility read tied to the same week as the board.
create or replace function public.community_post_points_status()
returns jsonb language sql stable security definer set search_path = public as $$
  with actor as (
    select public.xp_client_for_user(auth.uid()) client_id,
      public.instant_to_local(now(), public.league_tz())::date today,
      public.league_week_of(now()) week_start
  )
  select case when a.client_id is null then null else jsonb_build_object(
    'points', 15,
    'week_cap', 2,
    'today_earned', exists (
      select 1 from public.athlete_xp_events e where e.client_id = a.client_id and e.event_type = 'community_post'
        and public.instant_to_local(e.occurred_at, public.league_tz())::date = a.today
    ),
    'week_count', (
      select count(*) from public.athlete_xp_events e
      where e.client_id = a.client_id and e.event_type = 'community_post'
        and e.occurred_at >= case when b.month_start >= public.league_scoring_starts()
          then public.local_to_instant(a.week_start::timestamp, public.league_tz()) else b.start_at end
        and e.occurred_at <= now() and public.league_week_of(e.occurred_at) = a.week_start
    )
  ) end from actor a cross join public.league_month_bounds(null, now()) b
$$;

-- Access to the same weekly check-in from Rankings, even without a workout.
create function public.get_league_weekly_checkin()
returns jsonb language sql stable security definer set search_path = public as $$
  with athlete as (
    select c.id, public.league_week_of(now()) week_start from public.clients c
    where c.user_id = auth.uid() and not coalesce(c.archived,false) and c.archived_at is null
      and coalesce(c.status,'') not in ('Archived','Deactivated','Pending deletion')
    order by c.id limit 1
  )
  select jsonb_build_object('clientId', a.id, 'checkinId', public.league_due_checkin(a.id, a.week_start),
    'earned', exists (select 1 from public.league_checkin_steps(a.week_start - 7, a.week_start + 7, now(), a.id) s
      where s.week_start = a.week_start))
  from athlete a
  where public.instant_to_local(now(), public.league_tz())::date >= public.league_scoring_starts()
$$;
revoke all on function public.get_league_weekly_checkin() from public, anon;
grant execute on function public.get_league_weekly_checkin() to authenticated;

-- One private, workout-scoped read. No competitor food, check-in or weight
-- history leaves its underlying tables.
create function public.get_workout_recap_league(_completion uuid)
returns jsonb language sql stable security definer set search_path = public as $$
with session as (
  select d.id, d.client_id, d.completed_at, d.day_id, c.user_id, d.scheduled_workout_id,
    public.completion_workout_key(d.id) workout_key
  from public.pl_day_completions d join public.clients c on c.id = d.client_id
  where d.id = _completion and d.completed_at is not null and c.user_id = auth.uid()
    and not coalesce(c.archived,false) and c.archived_at is null
    and coalesce(c.status,'') not in ('Archived','Deactivated','Pending deletion')
),
dates as (
  select s.*, public.instant_to_local(now(), public.league_tz())::date today,
    public.league_week_of(now()) week_start,
    (select b.month_start from public.league_month_bounds(null, s.completed_at) b) session_month,
    (select max(d.completed_at) from public.pl_day_completions d
      where d.client_id = s.client_id and d.completed_at < s.completed_at) previous_at
  from session s
),
scope as (
  select d.*, date_trunc('month', d.today::timestamp)::date current_month,
    public.local_to_instant(d.today::timestamp, public.league_tz()) today_at,
    public.local_to_instant(d.week_start::timestamp, public.league_tz()) week_at
  from dates d
),
steps as materialized (
  select a.*, a.source_key is not null and
    ((a.kind in ('workout_completed','workout_fully_logged') and a.source_key = s.id::text)
      or (a.kind = 'record' and a.source_key = s.workout_key)) this_workout
  from scope s
  cross join lateral (
    select * from public.league_award_steps(s.session_month, now(), s.client_id)
    union all
    select * from public.league_award_steps((s.session_month - interval '1 month')::date, now(), s.client_id)
      where s.session_month = s.current_month
        and (s.week_start < s.current_month or s.previous_at >= public.local_to_instant(
          (s.current_month - interval '1 month')::timestamp, public.league_tz()))
  ) a where a.points > 0
),
by_kind as (
  select a.kind,
    sum(a.points) filter (where a.this_workout)::int workout,
    sum(a.points) filter (where not a.this_workout and a.awarded_at >= s.today_at)::int other_today,
    sum(a.points) filter (where not a.this_workout and a.awarded_at > s.previous_at)::int since_previous,
    sum(a.points) filter (where a.awarded_at >= s.week_at)::int this_week
  from steps a cross join scope s group by a.kind
),
due as (
  select s.*,
    public.league_due_checkin(s.client_id, s.week_start) checkin_id,
    public.community_post_points_status() crew,
    exists (select 1 from public.league_checkin_steps(s.week_start - 7, s.week_start + 7, now(), s.client_id) x
            where x.week_start = s.week_start) checked_in,
    exists (
      select 1 from public.league_prescription_snapshots p
      join public.pl_days d on d.id = p.day_id
      where p.client_id = s.client_id and p.league_month = s.current_month
        and p.removed_at is null and p.excused_at is null
        and d.archived = false and d.deleted_at is null
        and d.scheduled_date between s.today and (s.current_month + interval '1 month - 1 day')::date
        and not exists (select 1 from public.pl_day_completions c
          where c.client_id = s.client_id and c.day_id = p.day_id and c.completed_at is not null)
    ) open_plan
  from scope s
)
select jsonb_build_object(
  'month', d.session_month,
  'current', d.session_month = d.current_month and d.completed_at >= d.today_at,
  'previousKnown', d.previous_at is not null and d.previous_at >= public.local_to_instant(
    (d.session_month - interval '1 month')::timestamp, public.league_tz()),
  'sources', coalesce((select jsonb_object_agg(b.kind, to_jsonb(b) - 'kind') from by_kind b), '{}'::jsonb),
  'opportunities', case when d.session_month = d.current_month and d.completed_at >= d.today_at then
    jsonb_build_object(
      'bodyweight', case when not exists (select 1 from steps a where a.kind = 'bodyweight' and a.source_key = d.today::text)
        then case when d.current_month >= public.league_scoring_starts() then 10 else 5 end else 0 end,
      'water', case when d.current_month >= public.league_scoring_starts() and not exists (
        select 1 from steps a where a.kind = 'water_logged' and a.source_key = d.today::text) then 5 else 0 end,
      'checkin', case when d.current_month >= public.league_scoring_starts() and not d.checked_in then 15 else 0 end,
      'checkinId', d.checkin_id,
      'crew', case when not coalesce((d.crew->>'today_earned')::boolean, true)
        and (d.crew->>'week_count')::int < 2
        and not exists (select 1 from public.community_posts p where p.completion_id = d.id and p.kind = 'workout' and p.archived_at is null)
        and not exists (select 1 from public.community_profiles p where p.user_id = d.user_id and p.is_private)
        then 15 else 0 end,
      'workout', case when d.open_plan then 10 else 0 end
    ) end
)
from due d
$$;
revoke all on function public.get_workout_recap_league(uuid) from public, anon;
grant execute on function public.get_workout_recap_league(uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.get_league_week_spotlight(_as_user uuid DEFAULT NULL, _audience text DEFAULT 'community')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v uuid := public.portal_viewer_uid(_as_user);
  w date;            -- this week's Monday: last week's standings as it began
  prev date;         -- last week's Monday
  m date;
  me public.league_week_snapshots;
  me_prev public.league_week_snapshots;
  w_at timestamptz;
  prev_at timestamptz;
  prs jsonb;
  result jsonb;
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  w := public.league_week_of(now());
  prev := w - 7;
  -- the first week of a month: the monthly recap says it (and last week was mostly last month)
  IF extract(day FROM w) <= 7 THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.league_week_snapshots s WHERE s.week_start = w) THEN
    PERFORM public.league_week_snapshots_ensure();
  END IF;
  SELECT * INTO me FROM public.league_week_audience_rows(w, _audience) s WHERE s.week_start = w AND s.user_id = v LIMIT 1;
  IF me.client_id IS NULL THEN RETURN NULL; END IF;
  m := me.month_start;
  SELECT * INTO me_prev FROM public.league_week_audience_rows(prev, _audience) s
   WHERE s.week_start = prev AND s.client_id = me.client_id AND s.month_start = m;

  w_at := public.local_to_instant(w::timestamp, public.league_tz());
  prev_at := public.local_to_instant(prev::timestamp, public.league_tz());

  -- your all-time PRs last week (finished workouts, 10 reps or fewer), heaviest first
  SELECT coalesce(jsonb_agg(jsonb_build_object('exercise', r.exercise_name, 'reps', r.reps, 'load_kg', r.load_kg)
                            ORDER BY r.load_kg DESC NULLS LAST), '[]'::jsonb)
    INTO prs
    FROM (
      SELECT DISTINCT ON (x.exercise_key) x.exercise_key, x.exercise_name, x.reps, x.load_kg
        FROM (SELECT * FROM public.client_rep_records(me.client_id)
              UNION ALL
              SELECT * FROM public.client_load_records(me.client_id)) x
       WHERE x.completed AND x.is_atpr AND x.reps BETWEEN 1 AND 10
         AND x.workout_at >= prev_at AND x.workout_at < w_at
       ORDER BY x.exercise_key, x.load_kg DESC NULLS LAST
    ) r;

  WITH now_s AS (
    SELECT s.* FROM public.league_week_audience_rows(w, _audience) s WHERE s.week_start = w AND s.month_start = m
  ), was AS (
    SELECT s.* FROM public.league_week_audience_rows(prev, _audience) s WHERE s.week_start = prev AND s.month_start = m
  ), wk AS (
    SELECT n.client_id, n.user_id = v AS is_me, n.display_name, n.avatar_url, n.rank, n.qualified,
           o.rank AS prev_rank,
           n.total_points,
           n.total_points - coalesce(o.total_points, 0) AS week_points
      FROM now_s n LEFT JOIN was o ON o.client_id = n.client_id
     WHERE n.qualified AND n.rank <= 50
  )
  SELECT jsonb_build_object(
    'week_start', prev,
    'week_end', w - 1,
    'month_start', m,
    -- the week of the League month it was (1, 2, 3…)
    'week_of_month', ((extract(day FROM prev)::int - 1) / 7) + 1,
    'athletes', (SELECT count(*) FROM wk),
    'me', jsonb_build_object(
      'client_id', me.client_id,
      'qualified', me.qualified,
      'rank', me.rank,
      'prev_rank', CASE WHEN me_prev.qualified THEN me_prev.rank END,
      'total_points', me.total_points,
      'week_points', me.total_points - coalesce(me_prev.total_points, 0),
      'workouts', me.workouts_completed - coalesce(me_prev.workouts_completed, 0),
      'fully_logged', me.fully_logged - coalesce(me_prev.fully_logged, 0),
      'bodyweight_logs', me.bodyweight_logs - coalesce(me_prev.bodyweight_logs, 0),
      'posts', me.community_posts - coalesce(me_prev.community_posts, 0),
      'water_days', (
        select count(*) from public.league_award_steps(m, w_at - interval '1 microsecond', me.client_id) a
        where a.kind = 'water_logged' and a.awarded_at >= prev_at
      ),
      'checkins', (
        select count(*) from public.league_checkin_steps(prev, w, w_at - interval '1 microsecond', me.client_id)
      ),
      'prs', prs),
    -- who moved up the most spots (both weeks ranked)
    'climbers', coalesce((
      SELECT jsonb_agg(jsonb_build_object('client_id', c.client_id, 'name', c.display_name, 'avatar_url', c.avatar_url,
                                          'rank', c.rank, 'prev_rank', c.prev_rank, 'is_me', c.is_me)
                       ORDER BY c.prev_rank - c.rank DESC, c.rank)
        FROM (SELECT * FROM wk WHERE prev_rank IS NOT NULL AND prev_rank > rank
               ORDER BY prev_rank - c.rank DESC, rank LIMIT 3) c), '[]'::jsonb),
    -- who earned the most points last week
    'top_week', coalesce((
      SELECT jsonb_agg(jsonb_build_object('client_id', t.client_id, 'name', t.display_name, 'avatar_url', t.avatar_url,
                                          'rank', t.rank, 'week_points', t.week_points, 'is_me', t.is_me)
                       ORDER BY t.week_points DESC, t.rank)
        FROM (SELECT * FROM wk WHERE week_points > 0 ORDER BY t.week_points DESC, t.rank LIMIT 3) t), '[]'::jsonb),
    -- the crew's week, in two numbers
    'crew', (SELECT jsonb_build_object(
               'workouts', coalesce(sum(n.workouts_completed - coalesce(o.workouts_completed, 0)), 0),
               'records', coalesce(sum(greatest(0, n.record_lifts - coalesce(o.record_lifts, 0))), 0))
               FROM now_s n LEFT JOIN was o ON o.client_id = n.client_id)
  ) INTO result;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.get_league_week_spotlight(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_league_week_spotlight(uuid, text) TO authenticated;

create or replace function public.bi_event_names()
returns text[] language sql immutable
as $$ select array['web_vital', 'js_error', 'request_failed', 'page_not_found', 'workout_recap']::text[] $$;

alter table public.analytics_events drop constraint analytics_events_name_check;
alter table public.analytics_events add constraint analytics_events_name_check
  check (name = any(public.bi_event_names()));
