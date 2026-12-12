-- League: one workout a day (Dec 12 2026).
--
-- A member could earn a workout's league points (10 completed + 5 fully
-- logged) several times a day by finishing several workouts: one member logged
-- each exercise as its own workout, 6 on one day. From December 2026 on, a
-- client's workout points count once per day: the first workout finished for a
-- day takes them. A workout's day is the earlier of the day it was started and
-- the day it was scheduled (a self-logged one: the date it was logged for), so
-- a session split into several workouts, or future workouts done early, share
-- a day, while a workout finished days late or back-filled keeps its own (a
-- Dec 7 session entered on Dec 10 is Dec 7's). A workout whose finish has
-- since been deleted (the workout removed, or merged into another by 0056)
-- no longer scores: its league event outlived it. Earlier months keep their
-- own rule (each workout once), so finished standings never change.
--
-- Only league_award_steps changes (same signature, grants and return type);
-- league_month_scores, the recap's workout_points_summary and every read of
-- the steps pick it up. No data is written.
create or replace function public.league_award_steps(_month date, _now timestamptz, _client uuid default null)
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
-- One workout a day (from December 2026): each workout once, then one a day.
-- A workout's day is the earlier of the day it was started and the day it was
-- scheduled (a workout they logged themselves: the date it was logged for), so
-- one session split into several workouts, or tomorrow's done today, shares a
-- day, while one finished late or back-filled keeps its own.
workouts as (
  select e.client_id, e.event_type, e.unit_id, min(e.occurred_at) awarded_at,
    (array_agg(e.source_id order by e.occurred_at, e.id))[1] source_id
  from events e where e.event_type in ('workout_completed','workout_fully_logged') and e.unit_id is not null
  group by e.client_id, e.event_type, e.unit_id
),
workout_days as (
  select w.client_id, w.event_type, w.awarded_at, w.source_id::text source_key,
    case when b.month_start >= date '2026-12-01' then null else w.unit_id end unit_id,
    least(
      (coalesce(c.started_at, c.completed_at, w.awarded_at) at time zone public.league_tz())::date,
      coalesce(sw.scheduled_date, d.scheduled_date)) train_day
  from workouts w cross join bounds b
  left join public.pl_day_completions c on c.id = w.source_id
  left join public.pl_scheduled_workouts sw on sw.id = c.scheduled_workout_id
  left join public.pl_days d on d.id = w.unit_id
  -- a finish since deleted (the workout removed, or merged into another) no longer scores
  where b.month_start < date '2026-12-01' or c.id is not null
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
select w.client_id, min(w.awarded_at), w.event_type,
  case w.event_type when 'workout_completed' then 10 else 5 end,
  (array_agg(w.source_key order by w.awarded_at, w.source_key))[1], null::text, null::integer
from workout_days w cross join bounds b
group by w.client_id, w.event_type, w.unit_id,
  case when b.month_start >= date '2026-12-01' then w.train_day end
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

--> statement-breakpoint
revoke all on function public.league_award_steps(date, timestamptz, uuid) from public, anon, authenticated;
