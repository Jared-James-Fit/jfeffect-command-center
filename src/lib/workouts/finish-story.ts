import { recapCountCues, recapHighlightCues, recapIntroCues, recapOutroCues, type RecapCue } from "@/lib/recap-story-cues";
import type { RecapOpportunity, RecapLeagueActivity, recapRival, recapStanding } from "./recap-league";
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
  payoff?: FinishSlide["id"];
  duration: number;
  cue?: RecapSfx;
};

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
  recovery?: boolean;
};

const RECORD_SCOPE = { atpr: "All-time PR", program_pr: "Program PR", block_pr: "Block PR" } as const;

function recordHook(record: WorkoutRecordMoment) {
  const scope = RECORD_SCOPE[record.scope];
  if (record.kind === "volume") return `${scope} for workout volume`;
  if (record.kind === "assisted") return `Less assistance on ${record.title}`;
  return `${scope} on ${record.title}`;
}

/** Keep the displayed opener and its payoff together when other reads settle during the first slide. */
export function keepOpening(slides: FinishSlide[], opening: FinishSlide, originalPayoff?: FinishSlide) {
  const payoff = originalPayoff ?? slides.find((slide) => slide.id === opening.payoff);
  return [opening, ...(payoff ? [payoff] : []), ...slides.slice(1).filter((slide) => slide.id !== payoff?.id)];
}

export function finishSlides({
  summary,
  title,
  athlete,
  minutes,
  record,
  trend,
  volumeRecord,
  cardio,
  points,
  offline,
  discovery,
  leagueActivity,
  standing,
  rival,
  opportunity,
  strength,
  recovery,
}: FinishStoryInput): FinishSlide[] {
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
  const hasHabits = !offline && leagueActivity?.current && habitAwards.some(isHabit);
  const comparable = !recovery && !volumeRecord ? trend : null;
  const hook: { title: string; payoff: FinishSlide["id"] } | null = offline ? null
    : rival?.crossed ? { title: `You moved ahead of ${rival.rival.display_name}`, payoff: "rival" }
    : strength?.exceptional ? { title: "You climbed the Hall of Strength", payoff: "strength" }
    : record?.exceptional ? { title: recordHook(record), payoff: "record" }
    : standing?.reachedPodium ? { title: "You broke into the top three", payoff: "standing" }
    : rival && rival.closed > 0 ? { title: `You closed the gap on ${rival.rival.display_name}`, payoff: "rival" }
    : discovery && !recovery ? { title: discovery.title, payoff: "trend" }
    : record ? { title: recordHook(record), payoff: "record" }
    : comparable ? { title: comparable.bars?.length ? "More work at the same set count" : "You beat your last matching session", payoff: "trend" }
    : hasHabits ? { title: "Your work outside the gym counted", payoff: "habits" }
    : standing?.podiumGap != null && standing.podiumGap > 0 && standing.podiumGap <= 15
      ? { title: "The podium is within reach", payoff: "standing" }
    : opportunity ? { title: "Your next points are within reach", payoff: "opportunity" }
    : null;

  slides.push({
    id: "opening",
    label: name ? `${name}’s workout recap` : "Workout recap",
    title: hook?.title ?? (title?.trim() || "Workout complete"),
    detail: hook && title?.trim()
      ? title.trim()
      : [logged > 0 ? `${logged} sets logged` : "", minutes && minutes > 0 ? `${minutes} min` : ""]
          .filter(Boolean)
          .join(" · ") || undefined,
    payoff: hook?.payoff,
    duration: hook ? 3400 : 2600,
    cue: record?.exceptional ? "rise" : undefined,
  });

  // A plan observation earns its own slide only when it has something specific to say.
  if (effort && !recovery) {
    slides.push({
      id: "plan",
      label: "Effort check",
      title:
        effort.kind === "harder"
          ? "This lift ran harder than planned"
          : effort.kind === "easier"
            ? "This lift felt easier than planned"
            : "This lift came up short on reps",
      detail: `${effort.name} · ${effort.text.replace(/\bRPE\b/g, "effort")}`,
      duration: 4700,
    });
  }

  if (recovery && summary.plan?.asPlanned && summary.plan.checked.effort) {
    slides.push({ id: "plan", label: "Training execution", title: "A lighter day, on purpose",
      detail: "Your logged effort stayed within the plan.", duration: 3900 });
  }

  // A real volume record deserves context. Routine tonnage stays in details.
  if (volumeRecord && record?.title !== "Workout Tonnage" && !discovery) {
    slides.push({
      id: "volume",
      label: "Volume milestone",
      title: "The work added up",
      value: volumeRecord,
      detail: "A new best for total weight moved across your working sets.",
      duration: 4100,
    });
  }
  if (discovery && !recovery) {
    slides.push({ id: "trend", label: "Training progression", ...discovery, duration: 4500 });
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
  if (cardio?.status === "logged" && cardio.minutes && cardio.minutes > 0) {
    slides.push({
      id: "cardio",
      label: "Cardio",
      title: "Conditioning logged",
      value: `${cardio.minutes} min`,
      detail: "Cardio you recorded for this training day.",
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
  const workoutPoints = leagueActivity
    ? workoutAwards.reduce((sum, award) => sum + award.points, 0)
    : points?.league.total ?? 0;
  if (!offline && workoutPoints > 0) {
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
      detail: !leagueActivity && sources.length ? `Earned from ${sources.join(" · ")}` : undefined,
      duration: record?.exceptional ? 4600 : 3500,
      cue: "chime",
    });
  }
  if (hasHabits) {
    const earned = habitAwards.filter(isHabit);
    slides.push({
      id: "habits", label: habitAwards === todayAwards ? "Other points today" : "Since your previous workout",
      title: "Away from the gym", value: `+${formatLeaguePoints(earned.reduce((sum, a) => sum + a.points, 0))}`,
      unit: "pts", sources: earned, duration: 4100, cue: "chime",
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
      id: "rival", label: "Your biggest opp", title: rival.rankWord,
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
  const payoff = hook && slides.findIndex((step) => step.id === hook.payoff);
  if (typeof payoff === "number" && payoff > 1) {
    slides.splice(1, 0, slides.splice(payoff, 1)[0]);
  }
  slides.push({
    id: "finish",
    label: planValue ? "Prescribed sets logged" : "Workout complete",
    title:
      planValue && prescribedDone === summary.prescribedSets
        ? "Your sets are in"
        : offline
          ? "Saved on this device"
          : "In your training log",
    value: planValue,
    detail: offline ? "Your workout will sync when you’re back online." : undefined,
    duration: 0,
  });
  return slides;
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

export type RecapPreferences = { auto: boolean; muted: boolean; still: boolean };
export const DEFAULT_RECAP_PREFERENCES: RecapPreferences = {
  auto: true,
  muted: false,
  still: false,
};
const preferenceKey = (viewer: string) => `jf:workout-story:${viewer}`;

export function readFinishStoryPreferences(viewer: string): RecapPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey(viewer)) ?? "{}");
    return { auto: saved.auto !== false, muted: saved.muted === true, still: saved.still === true };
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
