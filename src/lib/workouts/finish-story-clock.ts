import type { FinishStoryInput } from "./finish-story";
import type { WorkoutRecapSound } from "@/lib/recap-music";

/** The progress bar and sound cues share elapsed, unpaused playback time. */
export function resumeSlideClock(
  elapsed: number,
  duration: number,
  cueAt: number | null,
  onCue: () => void,
  onEnd: () => void,
) {
  const started = performance.now();
  const cue =
    cueAt !== null && cueAt >= elapsed ? window.setTimeout(onCue, cueAt - elapsed) : undefined;
  const end = window.setTimeout(onEnd, Math.max(0, duration - elapsed));
  return () => {
    window.clearTimeout(cue);
    window.clearTimeout(end);
    return Math.min(duration, elapsed + performance.now() - started);
  };
}


/** Same distance/flick thresholds as the monthly Rankings story. */
export function shouldDismissStory(distance: number, velocity: number): boolean {
  return distance > 120 || (distance > 40 && velocity > 0.5);
}

/** Select a soundtrack from available session evidence, not a score or a guess
 * about whether the athlete trained hard. PRs always take priority. */
export function workoutStorySound({
  summary, title, record, volumeRecord, cardio,
}: Pick<FinishStoryInput, "summary" | "title" | "record" | "volumeRecord" | "cardio">): {
  kind: WorkoutRecapSound; bpm: number; gain: number; revealAt: number;
} {
  let kind: WorkoutRecapSound;
  let bpm: number;
  let gain: number;
  const name = title ?? "";
  if (record?.exceptional || volumeRecord) {
    kind = "pr"; bpm = 144; gain = 0.30;
  } else if (/\b(recovery|mobility|deload|rehab|rest day|stretching)\b/i.test(name) ||
    (summary.totalReps === 0 && cardio?.status === "logged")) {
    kind = "recovery"; bpm = 80; gain = 0.15;
  } else if (/\b(hypertrophy|bodybuilding|pump)\b/i.test(name) ||
    (summary.completedSets > 0 && summary.totalReps / summary.completedSets >= 8)) {
    kind = "training"; bpm = 132; gain = 0.23;
  } else {
    kind = "training"; bpm = 120; gain = 0.24;
  }
  // One beat into the chapter: stat reveal and its accent use this same time.
  return { kind, bpm, gain, revealAt: Math.round(60_000 / bpm) };
}
