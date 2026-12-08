import { opportunityImpact, recapAchievement, recapRival, recapStanding } from "@/lib/workouts/recap-league";
import type { LeagueRow } from "@/lib/league-boost";
import { recapHighlightCues, recapIntroCues, recapOutroCues } from "@/lib/recap-story-cues";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeWorkoutSummary, type SummaryResult } from "@/lib/workout-summary";
import {
  finishSlides,
  WORKOUT_RECAP_SLIDE_MS,
  keepOpening,
  finishStoryGesture,
  workoutStoryCues,
  nearbyLeagueRows,
  readFinishStoryPreferences,
  saveFinishStoryPreferences,
} from "@/lib/workouts/finish-story";
import { workoutCardioDate } from "@/lib/workouts/workout-cardio";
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
  it("reveals the local work and a benchmark offline without showing stale server awards", () => {
    const summary = computeWorkoutSummary(rows, [
      done("squat", 1),
      done("squat", 2),
      done("row", 1),
    ]);
    const input = { summary, title: "Light lower day", athlete: "Ari Smith", offline: true, volumeRecord: "9,000 kg" };
    const slides = finishSlides(input);
    expect(slides.map((slide) => slide.id)).toEqual(["opening", "volume", "finish"]);
    expect(slides).toEqual(finishSlides(input));
    expect(slides[0]).toMatchObject({ label: "Ari’s workout recap", title: "What did 3 sets add up to?", payoff: "volume" });
    expect(slides[1]).toMatchObject({ value: summary.totalLiftedFmt, detail: "3 working sets · 15 reps · 2 exercises" });
    expect(slides[2]).toMatchObject({
      title: "Squat", value: "80 kg × 5",
      detail: "3 / 3 prescribed sets logged. Your workout will sync when you’re back online.",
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
      "league",
      "record",
      "plan",
      "volume",
      "cardio",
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
        scope: "block_pr", kind: "reps", reps: 3, gain: "10 lb", exceptional: false,
      },
    });
    expect(slides[0]).toMatchObject({ title: "10 lb heavier. Same 3 reps.", detail: "Competition Bench · 3-rep block PR", payoff: "record" });
    expect(slides[1]).toMatchObject({ id: "record", label: "Block PR", value: "315", unit: "lb" });
  });

  it("distinguishes a load from a gain, assisted progress, and scoped singles", () => {
    const summary = computeWorkoutSummary([], []);
    const base = { title: "Bench", value: "100", unit: "kg", detail: "", kind: "reps", scope: "program_pr", exceptional: false } as const;
    const opening = (changes: Partial<NonNullable<Parameters<typeof finishSlides>[0]["record"]>>) =>
      finishSlides({ summary, record: { ...base, ...changes } })[0];
    expect(opening({ reps: 1, gain: "2.5 kg" })).toMatchObject({
      title: "Your single went up 2.5 kg.", detail: "Bench · 1-rep program PR",
    });
    expect(opening({ reps: 3, scope: "atpr" })).toMatchObject({ title: "You hit 100 kg for 3.", detail: "Bench · 3-rep all-time PR" });
    expect(opening({ value: "+5", gain: "5 kg", reps: 3 }).title).toBe("5 kg heavier. Same 3 reps.");
    expect(opening({ kind: "assisted", gain: "5 kg", reps: 6 }).title).toBe("5 kg less assistance.");
    expect(opening({ kind: "weight", gain: "5 kg", reps: 3 }).title).toBe("5 kg past your previous best.");
  });

  it("shows one volume milestone and names its scope", () => {
    const summary = computeWorkoutSummary(rows, [done("squat", 1)]);
    const slides = finishSlides({ summary, volumeRecord: "1,200 kg", record: {
      title: "Workout volume", value: "1,200", unit: "kg", detail: "", scope: "atpr", kind: "volume", exceptional: true,
    } });
    expect(slides[0]).toMatchObject({ title: "You moved 1,200 kg in one session.", detail: "Workout volume · All-time PR" });
    expect(slides.map((s) => s.id)).toEqual(["opening", "record", "finish"]);
  });

  it("reveals time or reps for unweighted workouts and uses only measured cardio stats", () => {
    const rows = [{ id: "hold", sets: 2, exercise_name_override: "Plank" }];
    const hold = { ...done("hold", 1), actual_load: null, actual_reps: null, completed_duration_seconds: 45 };
    const timed = computeWorkoutSummary(rows, [hold, { ...hold, set_index: 2 }]);
    expect(finishSlides({ summary: timed })[1]).toMatchObject({ value: "1 min 30 sec" });
    expect(finishSlides({ summary: timed }).at(-1)).toMatchObject({ title: "Plank", value: "45 sec" });
    const bodyweight = computeWorkoutSummary(rows, [{ ...done("hold", 1), is_bodyweight: true }]);
    expect(finishSlides({ summary: bodyweight })[1]).toMatchObject({ title: "Your rep count", value: "5 reps" });
    const cardio = finishSlides({ summary: computeWorkoutSummary([], []),
      cardio: { status: "logged", minutes: 25, distance: 3.2, distanceUnit: "km", avgHeartRate: 124 } });
    expect(cardio[0]).toMatchObject({ title: "You covered 3.2 km.", payoff: "cardio" });
    expect(cardio[1]).toMatchObject({ value: "25 min", detail: "124 bpm average" });
  });

  it("reads cardio from the replayed workout’s own local date", () => {
    const completion = new Date(2025, 10, 17, 23, 45).toISOString();
    expect(workoutCardioDate(null, completion)).toBe("2025-11-17");
    expect(workoutCardioDate(new Date(2025, 10, 16), completion)).toBe("2025-11-16");
    expect(workoutCardioDate(null, "unknown")).toBeNull();
  });

  it("keeps the opening payoff when a standings read arrives during the intro", () => {
    const summary = computeWorkoutSummary(rows, [done("squat", 1)]);
    const first = finishSlides({ summary, discovery: { title: "Same work, less effort", value: "−2 RPE", detail: "Matched squat sets" } });
    const newer = finishSlides({ summary, opportunity: { key: "water", title: "Log water", action: "Log", points: 5 } });
    expect(keepOpening(newer, first[0], first[1]).map((chapter) => chapter.id))
      .toEqual(["opening", "trend", "volume", "opportunity", "finish"]);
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
    saveFinishStoryPreferences("a", { muted: true, still: true });
    expect(readFinishStoryPreferences("a")).toEqual({ muted: true, still: true });
    expect(readFinishStoryPreferences("b")).toEqual({ muted: false, still: false });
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

const leagueFixture = (overrides: Partial<LeagueRow>): LeagueRow => ({
  client_id: "", display_name: "", avatar_url: null, rank: null, is_me: false,
  qualified: true, bodyweight_value: null, bodyweight_unit: null, total_points: 0,
  workout_points: 0, logging_points: 0, bodyweight_points: 0, improvement_points: 0,
  match_points: 0, workouts_completed: 0, fully_logged: 0, boost_status: "none",
  needed_workouts: 0, projected_total: null, eligible_workouts: null,
  completed_eligible: null, adherence_pct: null, open_workouts: null,
  match_target: null, projected_match: null, month_start: "2026-12-01",
  final_week_start: "2026-12-25", is_final_week: false, month_closed: false,
  finalized: false, ...overrides,
});

describe("competitive recap evidence", () => {
  it("reveals verified workout points and the daily total without double counting", () => {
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
    expect(slides[0]).toMatchObject({ title: "+10 League points.", competition: { workout: "+10", today: "+15" } });
    expect(slides[1]).toMatchObject({ id: "league", value: "+10", detail: "+15 pts today · includes this workout" });
    expect(slides.find((slide) => slide.id === "habits")).toMatchObject({ label: "Other points today", value: "+5" });
  });

  it("leads with actual rank and rival gap even on a PR day; all timed slides use the same clock", () => {
    const board = [
      leagueFixture({ client_id: "rival", display_name: "Alex", rank: 3, total_points: 92, workouts_completed: 4 }),
      leagueFixture({ client_id: "me", display_name: "Ari", is_me: true, rank: 4, total_points: 84, workouts_completed: 4 }),
    ];
    const standing = recapStanding(board, undefined);
    const rival = recapRival(board, undefined, undefined);
    const summary = computeWorkoutSummary(rows, [done("squat", 1)]);
    const slides = finishSlides({ summary, standing, rival, record: {
      title: "Bench", value: "100", unit: "kg", detail: "5-rep record",
      scope: "atpr", kind: "reps", reps: 5, exceptional: true,
    } });
    expect(slides[0]).toMatchObject({ title: "8 points to tie.", detail: "#4 · chasing Alex", payoff: "rival", competition: { rank: "#4", rival: { name: "Alex", gap: "8 points behind" } } });
    expect(slides.slice(1, 4).map((slide) => slide.id)).toEqual(["rival", "standing", "record"]);
    expect(slides.slice(0, -1).every((slide) => slide.duration === WORKOUT_RECAP_SLIDE_MS)).toBe(true);
    expect(slides.at(-1)?.duration).toBe(0);
  });

  it("uses the closest qualified athlete when no tight rivalry exists", () => {
    const board = [
      leagueFixture({ client_id: "rival", display_name: "Alex", rank: 1, total_points: 150, workouts_completed: 4 }),
      leagueFixture({ client_id: "me", display_name: "Ari", is_me: true, rank: 2, total_points: 50 }),
    ];
    const rival = recapRival(board, undefined, undefined);
    expect(rival).toMatchObject({ gap: 100, isFallback: true });
    const slides = finishSlides({ summary: computeWorkoutSummary(rows, [done("squat", 1)]), rival });
    expect(slides.find((slide) => slide.id === "rival")?.label).toBe("Closest ranked athlete");
  });

  it("never includes a current daily total when replaying an older workout", () => {
    const slides = finishSlides({ summary: computeWorkoutSummary(rows, [done("squat", 1)]),
      leagueActivity: { month: "2026-12-01", current: false, previousKnown: false, opportunities: null,
        sources: { workout_completed: { workout: 10, other_today: 25, since_previous: null, this_week: 35 } } } });
    expect(slides.find((slide) => slide.id === "league")).toMatchObject({ value: "+10" });
    expect(slides.find((slide) => slide.id === "league")?.detail).toBeUndefined();
    expect(slides[0].competition).toMatchObject({ workout: "+10" });
    expect(slides[0].competition?.today).toBeUndefined();
  });

  it("puts rank, opponent and both point windows on slide one, ahead of an all-time PR", () => {
    const board = [
      leagueFixture({ client_id: "rival", display_name: "Alex", rank: 3, total_points: 92, workouts_completed: 4 }),
      leagueFixture({ client_id: "me", display_name: "Ari", is_me: true, rank: 4, total_points: 84 }),
    ];
    const slides = finishSlides({
      summary: computeWorkoutSummary(rows, [done("squat", 1)]),
      competitionExpected: true,
      standing: recapStanding(board, undefined),
      rival: recapRival(board, undefined, undefined),
      leagueActivity: { month: "2026-12-01", current: true, previousKnown: false, opportunities: null,
        sources: { workout_completed: { workout: 10, other_today: 5, since_previous: null, this_week: 15 } } },
      record: { title: "Bench", value: "100", unit: "kg", detail: "5-rep record", scope: "atpr", kind: "reps", exceptional: true },
    });
    expect(slides[0].competition).toMatchObject({ rank: "#4", workout: "+10", today: "+15", rival: { name: "Alex", gap: "8 points behind" } });
    expect(slides.findIndex(s => s.id === "league")).toBeLessThan(slides.findIndex(s => s.id === "record"));
  });

  it("never invents a rank or daily points when live League reads are missing", () => {
    const slides = finishSlides({
      summary: computeWorkoutSummary(rows, [done("squat", 1)]),
      competitionExpected: true,
      record: { title: "Bench", value: "100", unit: "kg", detail: "5-rep record", scope: "atpr", kind: "reps", exceptional: true },
    });
    expect(slides[0]).toMatchObject({ label: "Performance League", title: "Your League recap", competition: { status: "Live rank unavailable" } });
    expect(slides[0].competition?.rank).toBeUndefined();
    expect(slides[0].competition?.today).toBeUndefined();
    expect(slides[1].id).toBe("record");
    const unranked = finishSlides({ summary: computeWorkoutSummary(rows, [done("squat", 1)]), competitionExpected: true, unranked: true });
    expect(unranked[0].competition?.status).toBe("Not ranked yet");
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


describe("earned recap achievements", () => {
  const member = (rank: number, population: number, overrides: Partial<LeagueRow> = {}) =>
    leagueFixture({ client_id: String(rank), rank, ranked_population: population, total_points: 100 - rank,
      workouts_completed: 4, fully_logged: 2, community_posts: 0, ...overrides });

  it("uses authoritative overall rank even when the recap rows are a slice; rounds conservatively", () => {
    const mine = member(3, 40, { is_me: true });
    expect(recapAchievement([mine], "community")).toMatchObject({ kind: "league", topPct: 8, title: "Top 8% in the League" });
    expect(recapAchievement([member(1, 19, { is_me: true })], "community")).toBeNull();
    expect(recapAchievement([member(21, 40, { is_me: true })], "community")).toBeNull();
  });

  it("finds a logging win even at a low overall rank, only with the entire eligible cohort", () => {
    const board = Array.from({ length: 40 }, (_, i) => member(i + 1, 40,
      i === 29 ? { is_me: true, fully_logged: 4 } : {}));
    const mine = board[29];
    expect(recapAchievement([mine], "community", board)).toMatchObject({ kind: "logging", topPct: 3 });
    expect(recapAchievement([mine], "community", board.slice(1))).toMatchObject({ kind: "logging", title: "100% of workouts fully logged" });
    expect(recapAchievement([mine], "community", board.map(r => r.is_me ? { ...r, total_points: r.total_points - 1 } : r))?.topPct).toBeUndefined();
  });

  it("does not award a fake top-percentile when many athletes tie or logs are too sparse", () => {
    const board = Array.from({ length: 20 }, (_, i) => member(i + 1, 20, { is_me: i === 14, fully_logged: 4, community_posts: 2 }));
    expect(recapAchievement([board[14]], "community", board)?.topPct).toBeUndefined();
    const sparse = board.map(r => ({ ...r, workouts_completed: 1, fully_logged: 1 }));
    expect(recapAchievement([sparse[14]], "community", sparse)).toBeNull();
  });

  it("recognizes scoring Crew posts with a verified full board", () => {
    const board = Array.from({ length: 25 }, (_, i) => member(i + 1, 25, i === 19 ? { is_me: true, community_posts: 3 } : {}));
    expect(recapAchievement([board[19]], "following", board)).toMatchObject({ kind: "crew", topPct: 4 });
  });

  it("celebrates private prescribed-plan completion without comparing it to others", () => {
    const mine = member(35, 40, { is_me: true, eligible_workouts: 10, completed_eligible: 9 });
    expect(recapAchievement([mine], "community")).toMatchObject({ kind: "plan", title: "90% of your monthly plan complete" });
    expect(recapAchievement([{ ...mine, completed_eligible: 8 }], "community")).toBeNull();
  });

  it("keeps rank and points on the first slide, puts the earned headline above chasing a rival, and never uses it offline", () => {
    const board = [member(2, 40), member(3, 40, { is_me: true })];
    const achievement = recapAchievement(board, "community");
    const summary = computeWorkoutSummary(rows, [done("squat", 1)]);
    const input = { summary, standing: recapStanding(board, undefined), rival: recapRival(board, undefined, undefined), achievement };
    const slides = finishSlides(input);
    expect(slides[0]).toMatchObject({ title: "Top 8% in the League", payoff: "standing", competition: { rank: "#3", achievement: achievement?.detail } });
    expect(slides[1].id).toBe("standing");
    expect(finishSlides({ ...input, offline: true })[0].competition).toBeUndefined();
  });
});
