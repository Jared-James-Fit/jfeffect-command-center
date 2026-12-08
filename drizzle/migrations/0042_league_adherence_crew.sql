-- Prospective League scoring: independent training/logging matches, prescribed cardio,
-- and capped giving-side Crew engagement. Existing months retain their rules.
CREATE TABLE public.league_adherence_activation(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 starts_on date NOT NULL CHECK(extract(day FROM starts_on)=1)
);
--> statement-breakpoint
ALTER TABLE public.league_adherence_activation ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.league_adherence_activation FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
INSERT INTO public.league_adherence_activation(starts_on)
SELECT greatest(public.league_scoring_starts(),
 (date_trunc('month',public.instant_to_local(now(),public.league_tz()))+interval '1 month')::date);
--> statement-breakpoint
CREATE FUNCTION public.league_adherence_starts() RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT starts_on FROM public.league_adherence_activation WHERE singleton
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.league_adherence_starts() FROM PUBLIC,anon,authenticated;
--> statement-breakpoint

-- Snapshot coach-prescribed cardio once on the first day of the scoring week.
-- Midweek program edits cannot shrink the denominator.
CREATE TABLE public.league_cardio_capture(week_start date PRIMARY KEY,captured_at timestamptz NOT NULL);
--> statement-breakpoint
CREATE TABLE public.league_cardio_week_targets(
 week_start date NOT NULL REFERENCES public.league_cardio_capture(week_start),
 client_id uuid NOT NULL,target_id uuid NOT NULL,from_day date NOT NULL,through_day date NOT NULL,
 weekdays text[] NOT NULL,expected integer NOT NULL CHECK(expected BETWEEN 1 AND 7),
 PRIMARY KEY(week_start,client_id,target_id)
);
--> statement-breakpoint
ALTER TABLE public.league_cardio_capture ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.league_cardio_week_targets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.league_cardio_capture,public.league_cardio_week_targets FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
CREATE FUNCTION public.capture_league_cardio_week(_now timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
 today date := public.instant_to_local(_now,public.league_tz())::date;
 wk date := public.league_week_of(_now);
 first_day date := greatest(wk,public.league_adherence_starts());
 written integer := 0;
BEGIN
 IF today<public.league_adherence_starts() OR today<>first_day THEN RETURN 0; END IF;
 INSERT INTO public.league_cardio_capture VALUES(wk,_now) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN 0; END IF;
 INSERT INTO public.league_cardio_week_targets(week_start,client_id,target_id,from_day,through_day,weekdays,expected)
 WITH candidates AS (
  SELECT t.id,t.client_id,greatest(first_day,coalesce(t.start_date,first_day)) lo,
   least(wk+6,coalesce(t.end_date,wk+6)) hi,
   ARRAY(SELECT lower(trim(u.day_name)) FROM unnest(coalesce(t.scheduled_weekdays,ARRAY[]::text[])) AS u(day_name)) days,
   least(7,greatest(0,coalesce(t.frequency_per_week,0))) freq
  FROM public.cardio_targets t JOIN public.clients c ON c.id=t.client_id
  WHERE coalesce(t.enabled,true) AND coalesce(t.visible_to_client,false)
   AND lower(coalesce(t.status,'active')) IN ('active','ending soon','ending_soon')
   AND NOT coalesce(c.archived,false) AND c.archived_at IS NULL AND c.deactivated_at IS NULL
   AND t.created_at<=_now
 ), expected AS (
  SELECT x.*,CASE WHEN cardinality(x.days)>0 THEN
   least(x.freq,(SELECT count(*)::int FROM generate_series(x.lo::timestamp,x.hi::timestamp,interval '1 day') g(d)
    WHERE lower(trim(to_char(g.d,'Day')))=ANY(x.days)))
   ELSE round(x.freq*(x.hi-x.lo+1)::numeric/7)::int END n
  FROM candidates x WHERE x.lo<=x.hi AND x.freq>0
 )
 SELECT wk,e.client_id,e.id,e.lo,e.hi,e.days,e.n FROM expected e WHERE e.n>0;
 GET DIAGNOSTICS written=ROW_COUNT;
 RETURN written;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.capture_league_cardio_week(timestamptz) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint

-- Freeze new category awards at close; later edits/unlikes cannot alter a closed season.
CREATE TABLE public.league_adherence_archived_months(league_month date PRIMARY KEY);
--> statement-breakpoint
CREATE TABLE public.league_adherence_award_archive(
 league_month date NOT NULL,client_id uuid NOT NULL,awarded_at timestamptz NOT NULL,
 kind text NOT NULL CHECK(kind IN ('cardio_adherence','crew_like','crew_comment')),
 points integer NOT NULL CHECK(points>0),source_key text NOT NULL,
 PRIMARY KEY(league_month,client_id,kind,source_key)
);
--> statement-breakpoint
ALTER TABLE public.league_adherence_archived_months ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.league_adherence_award_archive ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.league_adherence_archived_months,public.league_adherence_award_archive FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
CREATE FUNCTION public.league_adherence_live_steps(_month date,_now timestamptz,_client uuid DEFAULT NULL)
RETURNS TABLE(client_id uuid,awarded_at timestamptz,kind text,points integer,source_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
WITH bounds AS (
 SELECT b.* FROM public.league_month_bounds(_month,_now) b WHERE b.month_start>=public.league_adherence_starts()
), people AS MATERIALIZED (
 SELECT DISTINCT ON(public.community_main_account(c.user_id)) c.id client_id,
  public.community_main_account(c.user_id) person_id
 FROM public.clients c WHERE c.user_id IS NOT NULL AND NOT coalesce(c.archived,false)
  AND c.archived_at IS NULL AND c.deactivated_at IS NULL
  AND coalesce(c.status,'') NOT IN ('Archived','Deactivated','Pending deletion')
 ORDER BY public.community_main_account(c.user_id),(c.user_id=public.community_main_account(c.user_id)) DESC,c.created_at,c.id
), posts AS (
 SELECT p.id,public.community_main_account(p.author_user_id) author_id,p.created_at
 FROM public.community_posts p
 JOIN people member ON member.person_id=public.community_main_account(p.author_user_id)
 LEFT JOIN public.community_profiles cp ON cp.user_id=public.community_main_account(p.author_user_id)
 CROSS JOIN bounds b
 WHERE p.visibility='community' AND p.archived_at IS NULL AND NOT coalesce(p.story_only,false)
  AND p.series IS NULL AND NOT coalesce(cp.is_private,false)
  AND p.created_at>=b.start_at-interval '14 days' AND p.created_at<=_now
), raw_actions AS (
 SELECT pc.client_id,pc.person_id,p.author_id,p.id post_id,'crew_like'::text kind,min(r.created_at) at
 FROM public.community_reactions r JOIN people pc ON pc.person_id=public.community_main_account(r.user_id)
 JOIN posts p ON p.id=r.post_id CROSS JOIN bounds b
 WHERE (_client IS NULL OR pc.client_id=_client)
  AND r.created_at>=greatest(b.start_at-interval '7 days',public.local_to_instant(public.league_adherence_starts()::timestamp,public.league_tz()))
  AND r.created_at<b.end_at AND r.created_at<=_now
  AND (r.created_at>=b.start_at OR NOT EXISTS(SELECT 1 FROM public.league_adherence_archived_months m WHERE m.league_month=(b.month_start-interval '1 month')::date))
  AND NOT EXISTS(SELECT 1 FROM public.league_adherence_award_archive a WHERE a.client_id=pc.client_id AND a.kind='crew_like' AND a.source_key=p.id::text AND a.league_month<b.month_start)
  AND r.created_at BETWEEN p.created_at AND p.created_at+interval '7 days' AND pc.person_id<>p.author_id
 GROUP BY pc.client_id,pc.person_id,p.author_id,p.id
 UNION ALL
 SELECT pc.client_id,pc.person_id,p.author_id,p.id,'crew_comment',min(c.created_at)
 FROM public.community_comments c JOIN people pc ON pc.person_id=public.community_main_account(c.author_user_id)
 JOIN posts p ON p.id=c.post_id CROSS JOIN bounds b
 WHERE (_client IS NULL OR pc.client_id=_client) AND c.hidden_at IS NULL AND c.held_reason IS NULL
  AND (length(trim(coalesce(c.body,'')))>=8 OR c.media_path IS NOT NULL)
  AND c.created_at>=greatest(b.start_at-interval '7 days',public.local_to_instant(public.league_adherence_starts()::timestamp,public.league_tz()))
  AND c.created_at<b.end_at AND c.created_at<=_now
  AND (c.created_at>=b.start_at OR NOT EXISTS(SELECT 1 FROM public.league_adherence_archived_months m WHERE m.league_month=(b.month_start-interval '1 month')::date))
  AND NOT EXISTS(SELECT 1 FROM public.league_adherence_award_archive a WHERE a.client_id=pc.client_id AND a.kind='crew_comment' AND a.source_key=p.id::text AND a.league_month<b.month_start)
  AND c.created_at BETWEEN p.created_at AND p.created_at+interval '7 days' AND pc.person_id<>p.author_id
 GROUP BY pc.client_id,pc.person_id,p.author_id,p.id
), daily AS (
 SELECT a.*,row_number() OVER(PARTITION BY a.client_id,a.kind,public.instant_to_local(a.at,public.league_tz())::date ORDER BY a.at,a.post_id) day_position
 FROM raw_actions a WHERE NOT EXISTS(
  SELECT 1 FROM public.chat_user_blocks x WHERE
   (public.community_main_account(x.user_id)=a.person_id AND public.community_main_account(x.blocked_user_id)=a.author_id)
   OR (public.community_main_account(x.user_id)=a.author_id AND public.community_main_account(x.blocked_user_id)=a.person_id))
), weekly AS (
 SELECT d.*,row_number() OVER(PARTITION BY d.client_id,d.kind,public.league_week_of(d.at) ORDER BY d.at,d.post_id) week_position
 FROM daily d WHERE d.day_position<=CASE d.kind WHEN 'crew_like' THEN 3 ELSE 1 END
), crew AS (
 SELECT w.client_id,w.at,w.kind,CASE w.kind WHEN 'crew_like' THEN 1 ELSE 3 END points,w.post_id::text source_key
 FROM weekly w CROSS JOIN bounds b WHERE w.at>=b.start_at
  AND w.week_position+(SELECT count(*) FROM public.league_adherence_award_archive a
    WHERE a.client_id=w.client_id AND a.kind=w.kind AND a.league_month<b.month_start
      AND public.league_week_of(a.awarded_at)=public.league_week_of(w.at))
    <=CASE w.kind WHEN 'crew_like' THEN 15 ELSE 5 END
), cardio_counts AS (
 SELECT s.week_start,s.client_id,s.target_id,s.expected,least(s.expected,count(DISTINCT c.completed_date)::int) done
 FROM public.league_cardio_week_targets s CROSS JOIN bounds b
 LEFT JOIN public.cardio_completions c ON c.client_id=s.client_id AND c.cardio_target_id=s.target_id
  AND c.completed IS TRUE AND NOT coalesce(c.skipped,false)
  AND c.completed_date BETWEEN s.from_day AND s.through_day
  AND (cardinality(s.weekdays)=0 OR lower(trim(to_char(c.completed_date,'Day')))=ANY(s.weekdays))
  AND c.created_at<public.local_to_instant((s.week_start+7)::timestamp,public.league_tz())
  AND coalesce(c.updated_at,c.created_at)<public.local_to_instant((s.week_start+7)::timestamp,public.league_tz())
 WHERE (_client IS NULL OR s.client_id=_client) AND s.week_start+6 BETWEEN b.month_start AND b.month_end
  AND _now>=public.local_to_instant((s.week_start+7)::timestamp,public.league_tz())-interval '1 microsecond'
 GROUP BY s.week_start,s.client_id,s.target_id,s.expected
), cardio AS (
 SELECT c.client_id,public.local_to_instant((c.week_start+7)::timestamp,public.league_tz())-interval '1 microsecond' AS awarded_at,
  'cardio_adherence'::text kind,15 points,c.week_start::text source_key
 FROM cardio_counts c GROUP BY c.client_id,c.week_start
 HAVING sum(c.expected)>0 AND sum(c.done)*10>=sum(c.expected)*9
)
SELECT c.client_id,c.at,c.kind,c.points,c.source_key FROM crew c
UNION ALL SELECT c.client_id,c.awarded_at,c.kind,c.points,c.source_key FROM cardio c
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.league_adherence_live_steps(date,timestamptz,uuid) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
CREATE FUNCTION public.league_adherence_award_steps(_month date,_now timestamptz,_client uuid DEFAULT NULL)
RETURNS TABLE(client_id uuid,awarded_at timestamptz,kind text,points integer,source_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT a.client_id,a.awarded_at,a.kind,a.points,a.source_key
 FROM public.league_adherence_award_archive a
 WHERE a.league_month=_month AND a.awarded_at<=_now AND (_client IS NULL OR a.client_id=_client)
  AND EXISTS(SELECT 1 FROM public.league_adherence_archived_months m WHERE m.league_month=_month)
 UNION ALL SELECT s.* FROM public.league_adherence_live_steps(_month,_now,_client) s
 WHERE NOT EXISTS(SELECT 1 FROM public.league_adherence_archived_months m WHERE m.league_month=_month)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.league_adherence_award_steps(date,timestamptz,uuid) FROM PUBLIC,anon,authenticated;
--> statement-breakpoint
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
union all
select a.client_id,a.awarded_at,a.kind,a.points,a.source_key,null::text,null::integer
from bounds b cross join lateral public.league_adherence_award_steps(b.month_start,_now,_client) a
$;
--> statement-breakpoint
create or replace function public.league_month_scores_with_habits(_month date default null, _now timestamptz default now())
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
    count(*) filter (where s.kind = 'community_post')::int community_posts,
    sum(s.points) filter (where s.kind in ('crew_like','crew_comment'))::int crew_engagement_points,
    sum(s.points) filter (where s.kind = 'cardio_adherence')::int cardio_points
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
    ) done_in_month,
    exists (
      select 1 from public.pl_day_completions dc
      join steps e on e.client_id=dc.client_id AND e.kind='workout_fully_logged' AND e.source_key=dc.id::text
      where dc.day_id=s.day_id AND dc.client_id=s.client_id
        AND dc.completed_at>=f.start_at AND dc.completed_at<f.end_at AND dc.completed_at<=_now
    ) logged_in_month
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
    count(*) filter (where l.logged_in_month)::int legit_logged,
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
    coalesce(a.legit_logged,0) legit_logged,
    coalesce(a.open_workouts,0) open_workouts,
    coalesce(ec.community_posts,0) community_posts,
    coalesce(ec.crew_engagement_points,0) crew_engagement_points,
    coalesce(ec.cardio_points,0) cardio_points,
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
    x.community_posts * 15 + x.crew_engagement_points community_points,
    least(x.workouts_completed, x.legit_completed) * 10 legit_workout_points,
    least(x.fully_logged,x.legit_logged)*5 legit_logging_points,
    -- 90% target, integer math: ceil(eligible * 0.9)
    greatest(0, (x.eligible_workouts * 9 + 9) / 10 - x.completed_eligible) needed_workouts
  from assembled x
),
ceiling as (
  -- Highest legitimate workout total among athletes on the board.
  select coalesce(max(p.legit_workout_points) filter (where p.qualified), 0) ceiling_points,
    coalesce(max(p.legit_logging_points) filter (where p.qualified),0) logging_ceiling_points from pointed p
),
boosted as (
  select p.*, c.ceiling_points,c.logging_ceiling_points, f.*,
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
    (floor(bo.logging_ceiling_points*bo.coverage/5)*5)::int logging_match_target,
    (bo.month_start>=public.league_adherence_starts() AND bo.boost_qualified AND bo.legit_logged >= (bo.eligible_workouts*9+9)/10) logging_match_qualified,
    bo.workout_points + bo.logging_points + bo.bodyweight_points + bo.improvement_points + bo.community_points + bo.water_points + bo.checkin_points + bo.cardio_points base_total
  from eligibility bo
),
finalized_awards as (
  select a.client_id, a.match_points from public.league_month_awards a, flags f where a.league_month = f.month_start
),
final as (
  select t.*,
    coalesce(fa.match_points, 0) awarded_match,
    case when t.boost_possible
      then greatest(0, t.match_target - (t.workout_points + 10 * t.needed_workouts))
        + case when t.logging_match_qualified then greatest(0,t.logging_match_target-t.logging_points) else 0 end
      else 0 end projected_match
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
  s.community_posts, s.community_points, s.water_points, s.checkin_points
from scored s
left join reached rc on rc.client_id = s.client_id
$function$;
--> statement-breakpoint
create or replace function public.finalize_league_month(_month date default null, _now timestamptz default now())
returns integer
language plpgsql security definer set search_path to 'public' as $$
declare
  target date := coalesce(_month, (date_trunc('month', (_now at time zone public.league_tz())::date) - interval '1 month')::date);
  b record;
  written integer := 0;
begin
  select * into b from public.league_month_bounds(target, _now);
  if _now < b.end_at then
    raise exception 'League month % has not ended yet', b.month_start;
  end if;
  if b.month_start < public.league_boost_start_month() then
    return 0;
  end if;
  if exists (select 1 from public.league_month_awards where league_month = b.month_start) then
    return 0;
  end if;

  if b.month_start >= public.league_adherence_starts() then
    insert into public.league_adherence_award_archive(league_month,client_id,awarded_at,kind,points,source_key)
    select b.month_start,s.client_id,s.awarded_at,s.kind,s.points,s.source_key
    from public.league_adherence_live_steps(b.month_start,b.end_at,null) s
    on conflict do nothing;
    insert into public.league_adherence_archived_months(league_month) values(b.month_start) on conflict do nothing;
  end if;
  insert into public.league_month_awards (
    client_id, league_month, eligible_workouts, completed_workouts, adherence_pct, qualified,
    workout_points, ceiling_points, coverage, match_points, reason, final_total, finalized_at)
  select s.client_id, b.month_start, s.eligible_workouts, s.completed_eligible, s.adherence_pct, s.boost_qualified,
    s.workout_points, s.ceiling_points, s.coverage,
    case when s.boost_qualified then s.projected_match else 0 end,
    s.boost_reason,
    s.base_total + case when s.boost_qualified then s.projected_match else 0 end,
    _now
  from public.league_month_scores(b.month_start, b.end_at) s
  where s.eligible_workouts > 0 or s.base_total > 0
  on conflict (client_id, league_month) do nothing;
  get diagnostics written = row_count;
  return written;
end;
$$;
--> statement-breakpoint
create or replace function public.run_league_automation()
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  captured integer;
  finalized integer := 0;
  prev date := (date_trunc('month', public.instant_to_local(now(),public.league_tz())::date) - interval '1 month')::date;
begin
  captured := public.capture_league_prescriptions(now());
  perform public.capture_league_cardio_week(now());
  if prev >= public.league_boost_start_month()
     and not exists (select 1 from public.league_month_awards where league_month = prev) then
    finalized := public.finalize_league_month(prev, now());
  end if;
  return jsonb_build_object('captured', captured, 'finalized', finalized);
end;
$$;
--> statement-breakpoint
CREATE FUNCTION public.get_performance_league_v3(_month date DEFAULT NULL,_as_user uuid DEFAULT NULL,_audience text DEFAULT 'community',_recap boolean DEFAULT false)
RETURNS TABLE(client_id uuid, display_name text, avatar_url text, rank integer, is_me boolean, qualified boolean, bodyweight_value numeric, bodyweight_unit text, total_points integer, workout_points integer, logging_points integer, bodyweight_points integer, improvement_points integer, match_points integer, workouts_completed integer, fully_logged integer, boost_status text, needed_workouts integer, projected_total integer, eligible_workouts integer, completed_eligible integer, adherence_pct numeric, open_workouts integer, match_target integer, projected_match integer, month_start date, final_week_start date, is_final_week boolean, month_closed boolean, finalized boolean, atpr_lifts integer, program_pr_lifts integer, block_pr_lifts integer, last_record_at timestamp with time zone, is_coach boolean, community_posts integer, community_points integer,
  water_points integer, checkin_points integer, ranked_population integer, scoring_starts date,cardio_points integer,crew_engagement_points integer,adherence_starts date,eligible_fully_logged integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT s.*,
  greatest(0,s.total_points-s.workout_points-s.logging_points-s.bodyweight_points-s.improvement_points-s.match_points-s.community_points-s.water_points-s.checkin_points)::int,
  greatest(0,s.community_points-15*s.community_posts)::int,
  public.league_adherence_starts(),
  CASE WHEN s.is_me THEN (
    SELECT count(DISTINCT p.day_id)::int
    FROM public.league_prescription_snapshots p
    CROSS JOIN LATERAL public.league_month_bounds(s.month_start,now()) b
    JOIN public.pl_day_completions dc ON dc.client_id=p.client_id AND dc.day_id=p.day_id
    WHERE p.client_id=s.client_id AND p.league_month=s.month_start AND p.first_seen_at<b.freeze_at
      AND (p.removed_at IS NULL OR (p.locked_at IS NOT NULL AND p.locked_at<=p.removed_at))
      AND dc.completed_at>=b.start_at AND dc.completed_at<b.end_at AND dc.completed_at<=now()
      AND EXISTS (SELECT 1 FROM public.athlete_xp_events e WHERE e.client_id=p.client_id
        AND e.event_type='workout_fully_logged' AND e.source_id=dc.id
        AND e.occurred_at>=b.start_at AND e.occurred_at<b.end_at AND e.occurred_at<=now())
  ) END
 FROM public.get_performance_league_v2(_month,_as_user,_audience,_recap) s
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.get_performance_league_v3(date,uuid,text,boolean) FROM PUBLIC,anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.get_performance_league_v3(date,uuid,text,boolean) TO authenticated,service_role;
--> statement-breakpoint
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
      'cardio_points', greatest(0,me.base_total-me.workout_points-me.logging_points-me.bodyweight_points-me.improvement_points-me.community_points-me.water_points-me.checkin_points),
      'crew_engagement_points',greatest(0,me.community_points-15*me.community_posts),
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
