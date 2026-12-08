import { boostLine, rankedRows, standingOf, standingText } from "@/lib/league-standing";
import { type LeagueRow } from "@/lib/league-boost";
import { formatLeaguePoints } from "@/lib/league-points";
import type { RankingsAudience } from "@/lib/rankings-audience";
import type { WeekBaseline } from "@/lib/league-week";

export type LeagueBefore = {
  audience: RankingsAudience;
  month: string;
  rank: number | null;
  fetchedAt: number;
  rows?: WeekBaseline[];
};

export type RecapPointSource = "workout_completed" | "workout_fully_logged" | "record" | "bodyweight" | "water_logged" | "weekly_checkin" | "community_post" | "cardio_adherence" | "crew_like" | "crew_comment";
export const RECAP_POINT_LABELS: Record<RecapPointSource, string> = {
  workout_completed: "Workout",
  workout_fully_logged: "Full logging",
  record: "Records",
  bodyweight: "Bodyweight",
  water_logged: "Water log",
  weekly_checkin: "Weekly check-in",
  community_post: "Crew posts",
  cardio_adherence: "Cardio adherence",
  crew_like: "Crew reactions",
  crew_comment: "Crew comments",
};
type Periods = { workout: number | null; other_today: number | null; since_previous: number | null; this_week: number | null };
export type RecapLeagueActivity = {
  month: string;
  current: boolean;
  previousKnown: boolean;
  sources: Partial<Record<RecapPointSource, Periods>>;
  opportunities: { bodyweight: number; water: number; checkin: number; checkinId: string | null; crew: number; workout: number } | null;
};

export type RecapOpportunity = {
  key: "bodyweight" | "water" | "coach-checkin" | "personal-checkin" | "crew" | "workout" | "boost";
  title: string;
  action: string;
  points: number;
  conditional?: boolean;
};

const pts = formatLeaguePoints;
const pointWord = (n: number) => `${pts(n)} ${n === 1 ? "point" : "points"}`;

export function pointWindow(activity: RecapLeagueActivity | null | undefined, period: keyof Periods) {
  return (Object.keys(RECAP_POINT_LABELS) as RecapPointSource[])
    .map((kind) => ({ kind, label: RECAP_POINT_LABELS[kind], points: activity?.sources[kind]?.[period] ?? 0 }))
    .filter(({ points }) => points > 0)
    .sort((a, b) => b.points - a.points);
}

export function recapStanding(rows: LeagueRow[], before: WeekBaseline[] | undefined) {
  const ranked = rankedRows(rows);
  const me = ranked.find((row) => row.is_me);
  if (!me || me.rank == null) return null;
  const earlier = before?.find((row) => row.client_id === me.client_id && row.qualified);
  const movement = earlier?.rank == null ? null : earlier.rank - me.rank;
  const podium = me.rank > 3 ? ranked.find((row) => row.rank === 3) : null;
  const podiumGap = podium ? podium.total_points - me.total_points : null;
  const stand = standingOf(rows, me);
  return {
    me,
    movement,
    population: me.ranked_population ?? null,
    reachedPodium: me.rank <= 3 && earlier?.rank != null && earlier.rank > 3,
    podiumGap,
    detail: podiumGap != null && podiumGap > 0 && podiumGap <= 15
      ? `${pointWord(podiumGap)} from matching podium points`
      : stand.kind === "solo" && (me.ranked_population ?? 1) > 1 ? "" : standingText(stand, true),
  };
}

export function recapRival(rows: LeagueRow[], before: WeekBaseline[] | undefined, active: WeekBaseline[] | undefined) {
  const ranked = rankedRows(rows);
  const me = ranked.find((row) => row.is_me);
  if (!me || me.rank == null) return null;
  const myRank = me.rank;
  const oldMe = before?.find((row) => row.client_id === me.client_id && row.qualified);
  const candidates = ranked.flatMap((rival) => {
    if (rival.is_me || rival.rank == null || rival.total_points <= 0) return [];
    const gap = rival.total_points - me.total_points;
    const previous = before?.find((row) => row.client_id === rival.client_id && row.qualified);
    const week = active?.find((row) => row.client_id === rival.client_id && row.qualified);
    const crossed = previous?.rank != null && oldMe?.rank != null && oldMe.rank > previous.rank && myRank < rival.rank;
    const defensible = Math.abs(rival.rank - myRank) <= 2 && gap <= 0;
    const recent = week ? rival.total_points > week.total_points : (rival.workouts_completed > 0 || rival.total_points >= 10);
    const isFallback = Math.abs(rival.rank - myRank) > 4 || Math.abs(gap) > 30 || (!recent && !crossed);
    const previousGap = previous && oldMe ? previous.total_points - oldMe.total_points : null;
    const closed = gap >= 0 && previousGap != null ? previousGap - gap : 0;
    const rankWord = gap === 0 ? "Tied on points" : gap > 0 ? `${pointWord(gap)} behind` : `${pointWord(-gap)} ahead`;
    const detail = crossed ? `You moved ahead of ${rival.display_name}`
      : closed > 0 ? `You closed the gap by ${pointWord(closed)}`
      : defensible && gap < 0 && previousGap != null && previousGap < 0 ? "You held your lead"
      : previousGap != null && Math.abs(gap) !== Math.abs(previousGap)
        ? `The gap was ${pointWord(Math.abs(previousGap))} at the last comparison` : rankWord;
    return [{ me, rival, gap, closed, crossed, rankWord, detail, isFallback, order: Math.abs(gap) - (crossed ? 18 : 0) - (previousGap != null && Math.abs(previousGap) <= 15 ? 3 : 0) }];
  });
  return candidates.sort((a, b) => Number(a.isFallback) - Number(b.isFallback) || a.order - b.order || (a.rival.rank ?? 0) - (b.rival.rank ?? 0))[0] ?? null;
}

export function recapOpportunities(activity: RecapLeagueActivity | null | undefined, me: LeagueRow | undefined): RecapOpportunity[] {
  const a = activity?.opportunities;
  if (!a) return [];
  const boost = boostLine(me);
  const choices: (RecapOpportunity & { priority: number })[] = [];
  if (a.bodyweight) choices.push({ key: "bodyweight", title: "Log today’s bodyweight", action: "Log bodyweight", points: a.bodyweight, priority: 1 });
  if (a.water) choices.push({ key: "water", title: "Log water you already drank", action: "Log water", points: a.water, priority: 2 });
  if (a.checkin) choices.push({
    key: a.checkinId ? "coach-checkin" : "personal-checkin",
    title: a.checkinId ? "Send your weekly check-in" : "Reflect on your training week",
    action: "Open check-in", points: a.checkin, priority: a.checkinId ? 3 : 4,
  });
  if (a.crew) choices.push({ key: "crew", title: "Share this workout with Crew", action: "Share workout", points: a.crew, priority: 5 });
  if (a.workout) choices.push({ key: "workout", title: "Finish your next prescribed workout", action: "Open workouts", points: a.workout, priority: 6 });
  if (boost && Number(me?.projected_match) > 0 && (boost.tone === "ready" || a.workout)) choices.push({
    key: "boost", title: boost.text, action: "View Boost", points: Number(me?.projected_match), conditional: true, priority: 7,
  });
  return choices.sort((a, b) => a.priority - b.priority);
}

/** A future tie leaves the athlete who already reached that total ahead. */
export function opportunityImpact(rows: LeagueRow[], me: LeagueRow | undefined, opportunity: RecapOpportunity) {
  if (!me?.qualified || me.rank == null || opportunity.conditional) return null;
  const rank = me.rank;
  const target = rankedRows(rows).filter((r) => r.rank === rank - 1).at(-1);
  if (!target) return null;
  const gap = target.total_points - me.total_points;
  if (opportunity.points < gap) return `Would come within ${pointWord(gap - opportunity.points)} of #${target.rank} at today’s scores.`;
  if (opportunity.points === gap) return `Would match #${target.rank} on points. They reached that total first.`;
  return `Could pass #${target.rank} if their score stays the same.`;
}
