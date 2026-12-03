import { afterEach, describe, expect, it, vi } from "vitest";
import { computeWorkoutSummary, type SummaryResult } from "@/lib/workout-summary";
import {
  finishSlides,
  nearbyLeagueRows,
  readFinishStoryPreferences,
  saveFinishStoryPreferences,
} from "@/lib/workouts/finish-story";
import {
  isRecapPull,
  resumeSlideClock,
  shouldDismissRecap,
} from "@/lib/workouts/finish-story-clock";
import { finishStoryMood, finishStoryTiming } from "@/lib/workouts/finish-story-audio";
import { requiredRowsFromExerciseRows, summarizeCompleteness } from "@/lib/workout-completeness";

const done = (row: string, index: number, working = true): SummaryResult => ({
  row_id: row,
  set_index: index,
  actual_load: 80,
  actual_reps: 5,
  actual_load_unit: "kg",
  actual_rpe: 6,
  completed_at: "2026-12-03T15:00:00Z",
  is_working_set: working,
});
const rows = [
  {
    id: "squat",
    sets: 2,
    rpe: 5,
    reps_text: "5",
    exercises: { name: "Squat", default_measurement_type: null },
  },
  { id: "row", sets: 1, exercises: { name: "Row", default_measurement_type: null } },
  { id: "optional", sets: 2, is_optional: true },
  { id: "cardio", sets: 1, cardio_target_id: "target" },
];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("workout story selection", () => {
  it("keeps a routine/offline session short and uses only available facts", () => {
    const summary = computeWorkoutSummary(rows, [
      done("squat", 1),
      done("squat", 2),
      done("row", 1),
    ]);
    const input = { summary, title: "Light lower day", athlete: "Ari Smith", offline: true };
    const slides = finishSlides(input);
    expect(slides.map((slide) => slide.id)).toEqual(["opening", "finish"]);
    expect(slides).toEqual(finishSlides(input));
    expect(slides[0]).toMatchObject({
      label: "Ari’s workout recap",
      detail: "3 sets logged",
      duration: 2600,
    });
    expect(slides[1]).toMatchObject({
      value: "3 / 3",
      detail: "Your workout will sync when you’re back online.",
    });
  });

  it("builds seven distinct chapters when all the evidence is available", () => {
    const summary = computeWorkoutSummary(rows, [
      { ...done("squat", 1), actual_rpe: 9 },
      { ...done("squat", 2), actual_rpe: 9 },
      done("row", 1),
    ]);
    const slides = finishSlides({
      summary,
      record: {
        title: "Squat",
        value: "170 kg × 3",
        detail: "3-rep personal best",
        exceptional: true,
      },
      volumeRecord: "5,240 kg",
      cardio: { status: "logged", minutes: 16 },
      points: {
        month_start: "2026-12-01",
        league: {
          total: 21,
          completed: 10,
          fully_logged: 5,
          records: 6,
          record_lifts: [],
          record_cap_hit: false,
        },
        level: { total: 0, events: [] },
      },
    });
    expect(slides.map((slide) => slide.id)).toEqual([
      "opening",
      "plan",
      "volume",
      "cardio",
      "record",
      "league",
      "finish",
    ]);
    expect(slides.filter((slide) => slide.cue === "fanfare")).toHaveLength(1);
    expect(slides.find((slide) => slide.id === "league")?.value).toBe("+21");
  });

  it("credits each required exercise once per set and keeps optional work visible", () => {
    const work = [
      done("squat", 1),
      done("squat", 2),
      done("squat", 3),
      done("squat", 3),
      done("row", 1, false),
      done("optional", 1),
    ];
    const summary = computeWorkoutSummary(rows, work, { hasPain: true, hasNote: true });
    expect(summary).toMatchObject({
      prescribedSets: 3,
      creditedSets: 2,
      score: 67,
      missedExercises: ["Row"],
    });
    const completeness = summarizeCompleteness(
      requiredRowsFromExerciseRows(rows),
      work.map((set) => ({
        rowId: set.row_id,
        setIndex: set.set_index!,
        loadKg: set.actual_load,
        reps: set.actual_reps,
        isWorkingSet: set.is_working_set,
      })),
    );
    expect(completeness).toMatchObject({
      requiredSets: 3,
      loggedSets: 2,
      completedWithMissingLogs: true,
    });
  });

  it("centers the League rows and explains a tie", () => {
    const result = nearbyLeagueRows(
      [1, 2, 3, 4, 5, 6, 7].map((rank) => ({
        client_id: String(rank),
        display_name: String(rank),
        rank,
        qualified: true,
        total_points: rank === 3 ? 70 : 110 - rank * 10,
        is_me: rank === 4,
      })),
    );
    expect(result.rows.map((row) => row.rank)).toEqual([2, 3, 4, 5, 6]);
    expect(result.gap).toMatch(/Tied on points with #3/);
  });

  it("remembers preferences per account on the current device", () => {
    const items = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => items.get(key),
      setItem: (key: string, value: string) => items.set(key, value),
    });
    saveFinishStoryPreferences("a", { auto: false, muted: true, still: true });
    expect(readFinishStoryPreferences("a")).toEqual({ auto: false, muted: true, still: true });
    expect(readFinishStoryPreferences("b")).toEqual({ auto: true, muted: false, still: false });
  });
});

describe("playback clock", () => {
  it("cancels a cue and advancement on immediate exit", () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const cue = vi.fn();
    const advance = vi.fn();
    resumeSlideClock(0, 2_600, 320, cue, advance)();
    vi.advanceTimersByTime(5_000);
    expect(cue).not.toHaveBeenCalled();
    expect(advance).not.toHaveBeenCalled();
  });

  it("resumes the remaining time and starts from zero on replay", () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const cue = vi.fn();
    const advance = vi.fn();
    const pause = resumeSlideClock(0, 2_600, 320, cue, advance);
    vi.advanceTimersByTime(550);
    const elapsed = pause();
    vi.advanceTimersByTime(9_000);
    expect(cue).toHaveBeenCalledTimes(1);
    expect(advance).not.toHaveBeenCalled();
    resumeSlideClock(elapsed, 2_600, 320, cue, advance);
    vi.advanceTimersByTime(2_050);
    expect(cue).toHaveBeenCalledTimes(1);
    expect(advance).toHaveBeenCalledTimes(1);
    resumeSlideClock(0, 2_600, 320, cue, advance);
    vi.advanceTimersByTime(2_600);
    expect(cue).toHaveBeenCalledTimes(2);
    expect(advance).toHaveBeenCalledTimes(2);
  });
});

describe("workout story playback", () => {
  it("commits a downward pull or flick and ignores sideways movement and short drags", () => {
    expect(isRecapPull(8, 24)).toBe(true);
    expect(isRecapPull(40, 24)).toBe(false);
    expect(isRecapPull(8, -40)).toBe(false);
    expect(shouldDismissRecap(121, 0)).toBe(true);
    expect(shouldDismissRecap(55, 0.8)).toBe(true);
    expect(shouldDismissRecap(55, 0)).toBe(false);
  });

  it("scores resistance and recovery differently and lands the PR stat on Main Event's drop", () => {
    const summary = computeWorkoutSummary(rows, [done("squat", 1)]);
    const training = { summary, title: "Upper hypertrophy" };
    const recovery = { ...training, title: "Deload and mobility" };
    const pr = {
      ...recovery,
      record: { title: "Squat", value: "170 kg", detail: "New best", exceptional: true },
    };
    expect(finishStoryMood(training)).toBe("training");
    expect(finishStoryMood(recovery)).toBe("recovery");
    expect(finishStoryMood(pr)).toBe("pr");
    const trainingScore = finishStoryTiming(finishSlides(training)[0], "training");
    const recoveryScore = finishStoryTiming(finishSlides(recovery)[0], "recovery");
    expect(recoveryScore.playbackRate).toBeLessThan(trainingScore.playbackRate);
    expect(recoveryScore.level).toBeLessThan(trainingScore.level);
    expect(recoveryScore.musicTime).toBeGreaterThan(trainingScore.musicTime);
    const score = finishStoryTiming(finishSlides(pr).find(({ id }) => id === "record")!, "pr");
    expect(score.drop).toBe(true);
    expect(score.musicTime + score.revealAt / 1000).toBeCloseTo(40, 2);
    expect(score.duration).toBeGreaterThan(score.revealAt);
  });
});
