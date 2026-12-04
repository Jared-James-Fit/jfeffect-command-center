import { recapCountCues, recapHighlightCues, recapIntroCues, recapOutroCues, type RecapCue } from "@/lib/recap-story-cues";
import type { WorkoutSummary } from "@/lib/workout-summary";
import type { WorkoutPoints } from "@/lib/training-records";
import type { CardioTakeawayInput } from "@/lib/workout-takeaways";
import type { WorkoutSoundtrack, RecapSfx } from "@/lib/recap-music";
import { formatLeaguePoints } from "@/lib/league-points";
import { rankedRows, standingOf, type StandingRow } from "@/lib/league-standing";

export type StoryMoment = {
  title: string;
  value?: string;
  detail: string;
  exceptional: boolean;
};

export type FinishSlide = {
  id: "opening" | "plan" | "record" | "trend" | "volume" | "cardio" | "league" | "finish";
  label: string;
  title: string;
  value?: string;
  detail?: string;
  duration: number;
  cue?: RecapSfx;
};

export type FinishStoryInput = {
  summary: WorkoutSummary;
  title?: string | null;
  athlete?: string | null;
  minutes?: number | null;
  record?: StoryMoment | null;
  trend?: { headline: string; sub: string } | null;
  volumeRecord?: string | null;
  cardio?: CardioTakeawayInput | null;
  points?: WorkoutPoints | null;
  offline?: boolean;
};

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

  slides.push({
    id: "opening",
    label: name ? `${name}’s workout recap` : "Workout recap",
    title: title?.trim() || "Workout complete",
    detail: record?.exceptional
      ? "There’s a personal best in this session."
      : [logged > 0 ? `${logged} sets logged` : "", minutes && minutes > 0 ? `${minutes} min` : ""]
          .filter(Boolean)
          .join(" · ") || undefined,
    duration: record?.exceptional ? 3400 : 2600,
    cue: record?.exceptional ? "rise" : undefined,
  });

  // A plan observation earns its own slide only when it has something specific to say.
  if (effort) {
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

  // A real volume record deserves context. Routine tonnage stays in details.
  if (volumeRecord && record?.title !== "Workout Tonnage") {
    slides.push({
      id: "volume",
      label: "Volume milestone",
      title: "The work added up",
      value: volumeRecord,
      detail: "A new best for total weight moved across your working sets.",
      duration: 4100,
    });
  }
  if (trend && !volumeRecord) {
    slides.push({
      id: "trend",
      label: "Same workout, last time",
      title: "What changed",
      value: trend.headline,
      detail: trend.sub,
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
      label: record.exceptional ? "Personal best" : "Training milestone",
      title: record.title,
      value: record.value,
      detail: record.detail,
      duration: record.exceptional ? 5800 : 4100,
      cue: record.exceptional ? "fanfare" : "chime",
    });
  }
  if (points && points.league.total > 0) {
    const { completed, fully_logged, records } = points.league;
    const sources = [
      completed > 0 && "workout",
      fully_logged > 0 && "complete logs",
      records > 0 && "records",
    ].filter(Boolean);
    slides.push({
      id: "league",
      label: "Performance League",
      title: "Points earned",
      value: `+${formatLeaguePoints(points.league.total)}`,
      detail: sources.length ? `Earned from ${sources.join(" · ")}` : undefined,
      duration: record?.exceptional ? 4600 : 3500,
      cue: "chime",
    });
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

/** Choose the arrangement from the workout information already on screen. */
export function workoutSoundtrack({
  title, pr, recovery, repsPerSet, intense,
}: {
  title?: string | null;
  pr?: boolean;
  recovery?: boolean;
  repsPerSet?: number;
  intense?: boolean;
}): WorkoutSoundtrack {
  if (pr) return { style: "celebration", bpm: 92, volume: 0.26 };
  if (recovery || /\b(?:recovery|deload|mobility|rehab|rest day|easy cardio|light cardio|stretching)\b/i.test(title ?? "")) {
    return { style: "recovery", bpm: 76, volume: 0.17 };
  }
  const upbeat = intense || (repsPerSet ?? 0) >= 8 ||
    /\b(?:hypertrophy|bodybuilding|pump|hiit|intervals|conditioning)\b/i.test(title ?? "");
  return { style: "strength", bpm: upbeat ? 88 : 82, volume: 0.24 };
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
