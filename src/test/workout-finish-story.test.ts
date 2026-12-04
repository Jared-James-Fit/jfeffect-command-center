import { opportunityImpact } from "@/lib/workouts/recap-league";
import type { LeagueRow } from "@/lib/league-boost";
import { recapHighlightCues, recapIntroCues, recapOutroCues } from "@/lib/recap-story-cues";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeWorkoutSummary, type SummaryResult } from "@/lib/workout-summary";
import {
  finishSlides,
  keepOpening,
  finishStoryGesture,
  workoutStoryCues,
  nearbyLeagueRows,
  readFinishStoryPreferences,
  saveFinishStoryPreferences,
} from "@/lib/workouts/finish-story";
import { resumeSlideClock } from "@/lib/workouts/finish-story-clock";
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
        scope: "atpr",
        kind: "reps",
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
      "record",
      "plan",
      "volume",
      "cardio",
      "league",
      "finish",
    ]);
    expect(slides.filter((slide) => slide.cue === "fanfare")).toHaveLength(1);
    expect(slides.find((slide) => slide.id === "league")?.value).toBe("+21");
  });

  it("leads a past workout with its exact lift and verified record scope", () => {
    const summary = computeWorkoutSummary(rows, [done("squat", 1)]);
    const slides = finishSlides({
      summary,
      title: "Secondary Squat + Primary Competition Bench",
      record: {
        title: "Competition Bench", value: "315", unit: "lb", detail: "142.9 kg × 3 · Previous best 305 lb",
        scope: "block_pr", kind: "reps", exceptional: false,
      },
    });
    expect(slides[0]).toMatchObject({ title: "Block PR on Competition Bench", payoff: "record" });
    expect(slides[1]).toMatchObject({ id: "record", label: "Block PR", value: "315", unit: "lb" });
  });

  it("keeps the opening payoff when a standings read arrives during the intro", () => {
    const summary = computeWorkoutSummary(rows, [done("squat", 1)]);
    const first = finishSlides({ summary, discovery: { title: "Same work, less effort", value: "−2 RPE", detail: "Matched squat sets" } });
    const newer = finishSlides({ summary, opportunity: { key: "water", title: "Log water", action: "Log", points: 5 } });
    expect(keepOpening(newer, first[0], first[1]).map((chapter) => chapter.id))
      .toEqual(["opening", "trend", "opportunity", "finish"]);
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

describe("workout story gesture and soundtrack", () => {
  it("dismisses only a deliberate downward drag or flick", () => {
    expect(finishStoryGesture(10, 140, 450, true)).toBe("dismiss");
    expect(finishStoryGesture(4, 70, 120, true)).toBe("dismiss");
    expect(finishStoryGesture(0, 41, 300, true, 0.51)).toBe("dismiss");
    expect(finishStoryGesture(0, 100, 300, true, 0.2)).toBe("none");
    expect(finishStoryGesture(0, 40, 100, true, 2)).toBe("none");
    expect(finishStoryGesture(10, 140, 450, false)).toBe("none");
    expect(finishStoryGesture(120, 140, 150, true)).toBe("none");
    expect(finishStoryGesture(0, -150, 150, true)).toBe("none");
    expect(finishStoryGesture(4, 8, 100, true)).toBe("tap");
    expect(finishStoryGesture(4, 8, 350, true)).toBe("none");
  });

  it("uses the monthly recap opening, achievement and closing cues", () => {
    const base = { title: "Bench", label: "", duration: 2600 } as const;
    expect(workoutStoryCues({ ...base, id: "opening" }, 700)).toEqual(recapIntroCues(5, 700));
    expect(workoutStoryCues({ ...base, id: "record", cue: "fanfare" }, 1100)).toEqual(recapHighlightCues());
    expect(workoutStoryCues({ ...base, id: "finish" }, 0)).toEqual(recapOutroCues());
  });
});

describe("competitive recap evidence", () => {
  it("puts a confirmed outside-the-gym hook before its payoff and keeps time windows separate", () => {
    const summary = computeWorkoutSummary(rows, [done("squat", 1)]);
    const slides = finishSlides({
      summary,
      leagueActivity: {
        month: "2027-01-01",
        current: true,
        previousKnown: true,
        opportunities: null,
        sources: {
          workout_completed: { workout: 10, other_today: null, since_previous: 10, this_week: 30 },
          water_logged: { workout: null, other_today: 5, since_previous: 10, this_week: 15 },
          weekly_checkin: { workout: null, other_today: null, since_previous: 15, this_week: 15 },
        },
      },
    });
    expect(slides[0].title).toBe("Your work outside the gym counted");
    expect(slides[1]).toMatchObject({ id: "habits", label: "Other points today", value: "+5" });
    expect(slides.find((slide) => slide.id === "league")?.value).toBe("+10");
  });

  it("treats a projected tie as matching the points, with the current leader still first", () => {
    const base = { qualified: true } as LeagueRow;
    const board = [
      { ...base, client_id: "rival", rank: 1, total_points: 25 },
      { ...base, client_id: "me", is_me: true, rank: 2, total_points: 20 },
    ];
    const water = { key: "water", points: 5, title: "", action: "" } as const;
    expect(opportunityImpact(board, board[1], water)).toBe("Would match #1 on points. They reached that total first.");
    expect(opportunityImpact(board, board[1], { ...water, points: 10 })).toContain("if their score stays the same");
  });
});
