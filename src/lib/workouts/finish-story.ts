import { formatDuration } from "@/lib/duration";
import { recapCountCues, recapHighlightCues, recapIntroCues, recapOutroCues, type RecapCue } from "@/lib/recap-story-cues";
import type { RecapAchievement, RecapOpportunity, RecapLeagueActivity, recapRival, recapStanding } from "./recap-league";
import { pointWindow } from "./recap-league";
import type { WorkoutSummary } from "@/lib/workout-summary";
import type { RecordScope, WorkoutPoints } from "@/lib/training-records";
import type { CardioTakeawayInput } from "@/lib/workout-takeaways";
import type { RecapSfx } from "@/lib/recap-music";
import { formatLeaguePoints } from "@/lib/league-points";
import { rankedRows, standingOf, type StandingRow } from "@/lib/league-standing";

export type StoryMoment = {
  title: string;
  value?: string;
  detail: string;
  exceptional: boolean;
};

export type WorkoutRecordMoment = StoryMoment & {
  scope: RecordScope;
  kind: "reps" | "weight" | "volume" | "assisted";
  unit?: string;
  reps?: number;
  /** Positive change from the previous best in this record's own scope and unit. */
  gain?: string;
};

type ComparisonBar = { label: string; value: string; share: number; today: boolean };

export type FinishSlide = {
  id: "opening" | "plan" | "record" | "trend" | "volume" | "cardio" | "league" | "habits" | "standing" | "rival" | "opportunity" | "strength" | "finish";
  label: string;
  title: string;
  value?: string;
  detail?: string;
  unit?: string;
  comparison?: ComparisonBar[];
  sources?: { label: string; points: number }[];
  dailyTotal?: string;
  competition?: {
    rank?: string;
    workout?: string;
    today?: string;
    rival?: { name: string; gap: string; label: string };
    status?: string;
    achievement?: string;
  };
  payoff?: FinishSlide["id"];
  duration: number;
  cue?: RecapSfx;
};

/** A consistent reading window; the final screen stays open for actions. */
export const WORKOUT_RECAP_SLIDE_MS = 5000;

export type FinishStoryInput = {
  summary: WorkoutSummary;
  title?: string | null;
  athlete?: string | null;
  minutes?: number | null;
  record?: WorkoutRecordMoment | null;
  trend?: { headline: string; sub: string; bars?: ComparisonBar[] } | null;
  volumeRecord?: string | null;
  cardio?: CardioTakeawayInput | null;
  points?: WorkoutPoints | null;
  offline?: boolean;
  discovery?: { title: string; value: string; detail: string } | null;
  leagueActivity?: RecapLeagueActivity | null;
  standing?: ReturnType<typeof recapStanding>;
  rival?: ReturnType<typeof recapRival>;
  opportunity?: RecapOpportunity | null;
  strength?: StoryMoment | null;
  achievement?: RecapAchievement | null;
  recovery?: boolean;
  /** A fresh League-eligible finish should open competitively even if live reads fail. */
  competitionExpected?: boolean;
  unranked?: boolean;
};

const RECORD_SCOPE = { atpr: "All-time PR", program_pr: "Program PR", block_pr: "Block PR" } as const;

type OpeningHook = { title: string; detail?: string; payoff: FinishSlide["id"] };

const count = (n: number, singular: string) => `${n.toLocaleString()} ${singular}${n === 1 ? "" : "s"}`;

function recordHook(record: WorkoutRecordMoment): OpeningHook {
  const { title, kind, scope, gain, reps } = record;
  const amount = [record.value, record.unit].filter(Boolean).join(" ");
  const scopeLabel = RECORD_SCOPE[scope];
  const recordLabel = kind === "reps" && reps ? `${reps}-rep ${scopeLabel[0].toLowerCase()}${scopeLabel.slice(1)}` : scopeLabel;
  const detail = `${title} · ${recordLabel}`;
  let headline: string;
  if (kind === "volume") headline = amount ? `You moved ${amount} in one session.` : "A new volume record.";
  else if (kind === "assisted") headline = gain ? `${gain} less assistance.` : "You needed less assistance.";
  else if (kind === "reps" && gain && reps === 1) headline = `Your single went up ${gain}.`;
  else if (kind === "reps" && gain && reps) headline = `${gain} heavier. Same ${count(reps, "rep")}.`;
  else if (gain) headline = `${gain} past your previous best.`;
  else if (amount && reps) headline = `You hit ${amount} for ${reps}.`;
  else headline = amount ? `${amount}. A new best.` : `A new best on ${title}`;
  return { title: headline, detail, payoff: "record" };
}

/** Keep the displayed opener and its payoff together when other reads settle during the first slide. */
export function keepOpening(slides: FinishSlide[], opening: FinishSlide, originalPayoff?: FinishSlide) {
  const payoff = originalPayoff ?? slides.find((slide) => slide.id === opening.payoff);
  return [opening, ...(payoff ? [payoff] : []), ...slides.slice(1).filter((slide) => slide.id !== payoff?.id)];
}

export function finishSlides(input: FinishStoryInput): FinishSlide[] {
  const { summary, title, athlete, minutes, offline, cardio, recovery } = input;
  // Local working sets are available before server awards and comparison reads can be verified.
  const { record, volumeRecord, trend, points, discovery, leagueActivity, standing, rival, opportunity, strength, achievement } =
    offline ? {} : input;
  const slides: FinishSlide[] = [];
  const name = athlete?.trim().split(/\s+/)[0];
  const logged = summary.completedSets;
  const effort = summary.plan?.lines.find(
    (line) => line.kind === "harder" || line.kind === "easier" || line.kind === "short",
  );
  const prescribedDone = summary.creditedSets ?? Math.min(logged, summary.prescribedSets);
  const planValue =
    summary.prescribedSets > 0 ? `${prescribedDone} / ${summary.prescribedSets}` : undefined;

  const workoutAwards = pointWindow(leagueActivity, "workout");
  const todayAwards = pointWindow(leagueActivity, "other_today");
  const priorAwards = leagueActivity?.previousKnown ? pointWindow(leagueActivity, "since_previous") : [];
  const isHabit = ({ kind }: { kind: string }) => ["water_logged", "bodyweight", "weekly_checkin", "community_post"].includes(kind);
  const habitAwards = todayAwards.some(isHabit) ? todayAwards : priorAwards;
  const earnedHabits = leagueActivity?.current ? habitAwards.filter(isHabit) : [];
  const habitPoints = earnedHabits.reduce((sum, award) => sum + award.points, 0);
  const workoutPoints = leagueActivity
    ? workoutAwards.reduce((sum, award) => sum + award.points, 0)
    : points?.league.total ?? null;
  // The RPC separates this completion from every other award today. Only its
  // current-day result can be added to the workout; replay/offline never implies today.
  const todayPoints = leagueActivity?.current
    ? (workoutPoints ?? 0) + todayAwards.reduce((sum, award) => sum + award.points, 0)
    : null;
  const dailyLine = todayPoints == null ? undefined : `+${formatLeaguePoints(todayPoints)} pts today · includes this workout`;
  const competitionExpected = !offline && input.competitionExpected;
  const rank = standing?.me.rank ?? rival?.me.rank;
  const competitive = !!(competitionExpected || standing || rival || achievement || workoutPoints != null || todayPoints != null);
  const competition: FinishSlide["competition"] = competitive ? {
    rank: rank == null ? undefined : `#${rank}`,
    workout: workoutPoints == null ? undefined : `+${formatLeaguePoints(workoutPoints)}`,
    today: todayPoints == null ? undefined : `+${formatLeaguePoints(todayPoints)}`,
    rival: rival ? { name: rival.rival.display_name, gap: rival.rankWord, label: rival.isFallback ? "Closest ranked athlete" : "Biggest opp" } : undefined,
    status: competitionExpected && rank == null
      ? (input.unranked ? "Not ranked yet" : "Live rank unavailable")
      : undefined,
  } : undefined;
  const comparable = !recovery && !volumeRecord ? trend : null;
  const setCount = count(logged, "working set");
  const reps = summary.totalReps > 0 ? count(summary.totalReps, "rep") : undefined;
  const exercises = summary.exercisesCompleted > 0 ? count(summary.exercisesCompleted, "exercise") : undefined;
  const time = minutes && minutes > 0 ? `${Math.round(minutes)} min` : undefined;
  const work = summary.totalLifted > 0 ? { title: "Total weight moved", value: summary.totalLiftedFmt }
    : reps ? { title: "Your rep count", value: reps }
    : summary.timedSeconds ? { title: "Time in working sets", value: formatDuration(summary.timedSeconds) }
    : null;
  const cardioMinutes = cardio?.status === "logged" && cardio.minutes && cardio.minutes > 0 ? cardio.minutes : null;
  const distance = cardio?.status === "logged" && cardio.distance && cardio.distance > 0 && cardio.distanceUnit
    ? `${cardio.distance} ${cardio.distanceUnit}` : undefined;
  const heartRate = cardio?.status === "logged" && cardio.avgHeartRate && cardio.avgHeartRate > 0
    ? `${cardio.avgHeartRate} bpm average` : undefined;
  const lightPlan = recovery && summary.plan?.asPlanned && summary.plan.checked.effort;
  const routineWork = logged > 0 && work && !record && !volumeRecord && !comparable &&
    !(discovery && !recovery) && !lightPlan && !(cardioMinutes && !summary.featuredSet && !summary.totalLifted && !reps);
  const effortTitle = effort?.kind === "harder" ? "This lift took more than planned."
    : effort?.kind === "easier" ? "This lift felt lighter than planned." : "Where did the reps drop off?";
  const hook: OpeningHook | null = rival?.crossed ? { title: `You passed ${rival.rival.display_name}.`, detail: `Now #${rival.me.rank} in the League · see who’s next.`, payoff: "rival" }
    : standing?.reachedPodium ? { title: `You’re in the top three.`, detail: `#${standing.me.rank} in the Performance League`, payoff: "standing" }
    : achievement ? { title: achievement.title, detail: achievement.detail, payoff: standing ? "standing" : "league" }
    : rival && rival.gap > 0 ? { title: `${formatLeaguePoints(rival.gap)} points to tie.`, detail: `#${rival.me.rank} · chasing ${rival.rival.display_name}`, payoff: "rival" }
    : rival && rival.gap === 0 ? { title: `Tied on points.`, detail: `#${rival.me.rank} · ${rival.rival.display_name} is right there`, payoff: "rival" }
    : standing ? { title: standing.me.rank === 1 ? "#1. You’re the one to beat." : `You’re #${standing.me.rank}.`, detail: rival ? `${formatLeaguePoints(-rival.gap)} pts ahead of ${rival.rival.display_name} · see what you earned.` : "Performance League · see what you earned.", payoff: "standing" }
    : workoutPoints != null ? { title: `+${formatLeaguePoints(workoutPoints)} League points.`, detail: dailyLine ?? "See what this session earned.", payoff: "league" }
    : competitionExpected ? null
    : record?.exceptional ? recordHook(record)
    : strength?.exceptional && strength.value ? { title: `You climbed to ${strength.value}.`, detail: `Hall of Strength · ${strength.title}`, payoff: "strength" }
    : discovery && !recovery ? { title: discovery.title, detail: [discovery.detail.split(" · ")[0], discovery.value].join(" · "), payoff: "trend" }
    : record ? recordHook(record)
    : comparable ? { title: comparable.bars?.length ? `${comparable.headline} volume. Same set count.` : `${comparable.headline} on your top set.`, payoff: "trend" }
    : volumeRecord ? { title: `${volumeRecord} in one workout.`, detail: "Your all-time volume best", payoff: "volume" }
    : lightPlan ? { title: "You held back as planned.", detail: title?.trim(), payoff: "plan" }
    : effort && !recovery ? { title: effortTitle, detail: effort.name, payoff: "plan" }
    : cardioMinutes && !routineWork ? { title: distance ? `You covered ${distance}.` : `${cardioMinutes} minutes of conditioning.`, payoff: "cardio" }
    : habitPoints > 0 ? { title: `${formatLeaguePoints(habitPoints)} more points outside the gym.`, payoff: "habits" }
    : routineWork ? { title: logged === 1 ? "What went into that set?" : `What did ${logged} sets add up to?`, payoff: "volume" }
    : null;

  slides.push({
    id: "opening",
    label: competitive ? "Performance League" : name ? `${name}’s workout recap` : "Workout recap",
    title: hook?.title ?? (competitive ? "Your League recap" : logged ? `You logged ${setCount}.` : title?.trim() || "Your training log"),
    detail: hook?.detail || title?.trim() || [exercises, time].filter(Boolean).join(" · ") || undefined,
    competition: competition && achievement && hook?.title === achievement.title
      ? { ...competition, achievement: achievement.detail } : competition,
    payoff: hook?.payoff,
    duration: hook ? 3400 : 2600,
    cue: record?.exceptional ? "rise" : undefined,
  });

  // A plan observation earns its own slide only when it has something specific to say.
  if (effort && !recovery) {
    slides.push({
      id: "plan",
      label: "Effort check",
      title: effort.name,
      detail: effort.text.startsWith(`${effort.name}: `) ? effort.text.slice(effort.name.length + 2) : effort.text,
      duration: 4700,
    });
  }

  if (lightPlan) {
    slides.push({ id: "plan", label: "Training execution", title: "A lighter day, on purpose",
      detail: "Your logged effort stayed within the plan.", duration: 3900 });
  }

  if (volumeRecord && record?.kind !== "volume") {
    slides.push({
      id: "volume",
      label: "Volume milestone",
      title: "Your biggest session by volume",
      value: volumeRecord,
      detail: "A new best for total weight moved across your working sets.",
      duration: 4100,
    });
  }
  if (routineWork && work) {
    slides.push({ id: "volume", label: "The work you logged", ...work,
      detail: [setCount, summary.totalLifted > 0 ? reps : null, exercises].filter(Boolean).join(" · "),
      duration: 3900 });
  }
  if (discovery && !recovery) {
    const [lift, evidence] = discovery.detail.split(" · ", 2);
    slides.push({ id: "trend", label: "Training progression", ...discovery,
      title: evidence ? lift : discovery.title, detail: evidence || discovery.detail, duration: 4500 });
  } else if (comparable) {
    slides.push({
      id: "trend",
      label: "Same workout, last time",
      title: comparable.bars?.length ? "Training volume" : "The top set",
      value: comparable.headline,
      detail: comparable.sub,
      comparison: comparable.bars,
      duration: 3900,
    });
  }
  if (cardioMinutes) {
    slides.push({
      id: "cardio",
      label: "Cardio",
      title: "Time in conditioning",
      value: `${cardioMinutes} min`,
      detail: [hook?.payoff !== "cardio" && distance, heartRate].filter(Boolean).join(" · ") || undefined,
      duration: 3300,
      cue: "pop",
    });
  }
  if (record) {
    slides.push({
      id: "record",
      label: RECORD_SCOPE[record.scope],
      title: record.title,
      value: record.value,
      unit: record.unit,
      detail: record.detail,
      duration: record.exceptional ? 5800 : 4100,
      cue: record.exceptional ? "fanfare" : "chime",
    });
  }
  if (!offline && workoutPoints != null) {
    const { completed, fully_logged, records } = points?.league ?? {};
    const sources = [
      (completed ?? 0) > 0 && "workout",
      (fully_logged ?? 0) > 0 && "complete logs",
      (records ?? 0) > 0 && "records",
    ].filter(Boolean);
    slides.push({
      id: "league",
      label: "Performance League",
      title: "Earned this workout",
      value: `+${formatLeaguePoints(workoutPoints)}`,
      unit: "pts",
      sources: workoutAwards,
      detail: dailyLine ?? (!leagueActivity && sources.length ? `Earned from ${sources.join(" · ")}` : undefined),
      dailyTotal: todayPoints == null ? undefined : `+${formatLeaguePoints(todayPoints)}`,
      duration: record?.exceptional ? 4600 : 3500,
      cue: "chime",
    });
  }
  if (habitPoints > 0) {
    slides.push({
      id: "habits", label: habitAwards === todayAwards ? "Other points today" : "Since your previous workout",
      title: "Away from the gym", value: `+${formatLeaguePoints(habitPoints)}`,
      unit: "pts", sources: earnedHabits, duration: 4100, cue: "chime",
    });
  }
  if (standing) {
    const movement = standing.movement;
    const moved = movement ? `${movement > 0 ? "Up" : "Down"} ${Math.abs(movement)} since the last comparison` : null;
    slides.push({
      id: "standing", label: "Where you stack up", title: standing.reachedPodium ? "Into the top three" : "Your monthly rank",
      value: `#${standing.me.rank}`,
      detail: [`${formatLeaguePoints(standing.me.total_points)} pts`, standing.population ? `${standing.population} ranked` : null, moved ?? standing.detail].filter(Boolean).join(" · "),
      duration: 5900, cue: "chime",
    });
  }
  if (rival) {
    slides.push({
      id: "rival", label: rival.isFallback ? "Closest ranked athlete" : "Your biggest opp", title: rival.rankWord,
      detail: rival.detail !== rival.rankWord ? rival.detail : undefined,
      duration: 5100, cue: "rise",
    });
  }
  if (strength) {
    slides.push({ id: "strength", label: "Hall of Strength", ...strength, duration: 5500, cue: strength.exceptional ? "fanfare" : "chime" });
  }
  if (opportunity) {
    slides.push({
      id: "opportunity", label: opportunity.conditional ? "Final Week Boost projection" : "Points within reach",
      title: opportunity.title, value: `+${formatLeaguePoints(opportunity.points)}`,
      unit: "pts",
      detail: opportunity.conditional ? "Projected at month end" : "Available to earn",
      duration: 5000,
    });
  }
  // Competition chapters are the next payoff, not an easter egg buried behind
  // routine statistics. Keep at most three distinct training highlights on a
  // competitive recap; the full workout and League breakdown remain one tap away.
  if (competitive) {
    const order: FinishSlide["id"][] = ["standing", "rival", "league", "opportunity", "record", "strength", "trend", "plan", "volume", "cardio", "habits"];
    const chapters = order.flatMap((id) => slides.filter((slide) => slide.id === id));
    const core = chapters.filter((slide) => ["standing", "rival", "league", "opportunity"].includes(slide.id));
    const highlights = chapters.filter((slide) => !["standing", "rival", "league", "opportunity"].includes(slide.id));
    slides.splice(1, slides.length - 1, ...core, ...(standing || rival ? highlights.filter((slide) => slide.id !== "habits" || todayPoints == null).slice(0, 3) : highlights));
  }
  const payoff = hook && slides.findIndex((step) => step.id === hook.payoff);
  if (typeof payoff === "number" && payoff > 1) {
    slides.splice(1, 0, slides.splice(payoff, 1)[0]);
  }
  const benchmark = !recovery && summary.featuredSet?.name !== record?.title ? summary.featuredSet : undefined;
  const planReceipt = planValue ? `${planValue} prescribed sets logged` : logged > 0 ? setCount : null;
  const receipt = [benchmark ? planReceipt : null, time, !routineWork ? reps : null,
    !routineWork && summary.totalLifted > 0 ? `${summary.totalLiftedFmt} moved` : null].filter(Boolean).join(" · ");
  const sync = offline ? "Your workout will sync when you’re back online." : undefined;
  slides.push({
    id: "finish",
    label: benchmark ? "A set to compare next time" : "Session totals",
    title: benchmark?.name ?? (planValue && prescribedDone === summary.prescribedSets ? "Every prescribed set logged" :
      planValue ? "Prescribed sets logged" : offline ? "Saved on this device" : "In your training log"),
    value: benchmark?.performance ?? planValue,
    detail: [receipt, sync]
      .filter(Boolean).join(". ") || undefined,
    duration: 0,
  });
  return slides.map((slide) => slide.id === "finish" ? slide : { ...slide, duration: WORKOUT_RECAP_SLIDE_MS });
}

/** The monthly recap's audio cues, timed to this workout's own reveals. */
export function workoutStoryCues(slide: FinishSlide, reveal: number): RecapCue[] {
  if (slide.id === "opening") return recapIntroCues(Math.min(slide.title.length, 8), reveal);
  if (slide.id === "finish") return recapOutroCues();
  if (slide.cue === "fanfare") return recapHighlightCues(reveal);
  return [
    [0, "whoosh"],
    ...(slide.value ? recapCountCues(160, Math.max(0, Math.floor((reveal - 160) / 95)), 5) : []),
    [reveal, slide.cue ?? (slide.value ? "thud" : "pop")],
  ];
}

/** Match the Rankings story's deliberate downward distance/flick thresholds. */
export function finishStoryGesture(dx: number, dy: number, elapsedMs: number, canDismiss: boolean, velocity = dy / Math.max(1, elapsedMs)): "dismiss" | "tap" | "none" {
  if (canDismiss && dy > Math.abs(dx) * 1.2 && (dy > 120 || (dy > 40 && velocity > 0.5))) return "dismiss";
  if (elapsedMs < 220 && Math.hypot(dx, dy) <= 14) return "tap";
  return "none";
}

export function nearbyLeagueRows<T extends StandingRow>(rows: T[]) {
  const me = rows.find((row) => row.is_me);
  if (!me) return { rows: [], me, gap: null };
  const ranked = rankedRows(rows);
  const index = ranked.findIndex((row) => row.is_me);
  const standing = standingOf(rows, me);
  return {
    me,
    rows: index < 0 ? [me] : ranked.slice(Math.max(0, index - 2), index + 3),
    gap:
      standing.kind === "behind"
        ? `${formatLeaguePoints(standing.pts)} pts to tie #${standing.of.rank}. Your next points after that move you ahead.`
        : standing.kind === "tied"
          ? `Tied on points with #${standing.with.rank}. Your next points move you ahead.`
          : null,
  };
}

export type RecapPreferences = { muted: boolean; still: boolean };
export const DEFAULT_RECAP_PREFERENCES: RecapPreferences = {
  muted: false,
  still: false,
};
const preferenceKey = (viewer: string) => `jf:workout-story:${viewer}`;

export function readFinishStoryPreferences(viewer: string): RecapPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey(viewer)) ?? "{}");
    return { muted: saved.muted === true, still: saved.still === true };
  } catch {
    return DEFAULT_RECAP_PREFERENCES;
  }
}

export function saveFinishStoryPreferences(viewer: string, preferences: RecapPreferences) {
  try {
    localStorage.setItem(preferenceKey(viewer), JSON.stringify(preferences));
  } catch {
    /* private storage */
  }
}
