/**
 * Paste a workout into the logger (Smart Import, Dec 12 2026): read on the
 * phone by the program importer's parser, every number as written, nothing
 * guessed, added after the workout's own exercises through one server call.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pastedDays, rowMissing, rowSummary, toWorkoutRow } from "@/lib/program-import/workout-import";

const read = (p: string) => readFileSync(path.resolve(process.cwd(), p), "utf8");
const text = (t: string) => ({ kind: "text" as const, name: "", text: t });

describe("reading a pasted workout", () => {
  it("one exercise a line, with the numbers as written", () => {
    const { days, unit } = pastedDays(text("Back Squat 3x5 @ 225 lb\nBench Press 4 x 8 RPE 8\nRDL 3x10\nPlank"));
    expect(days).toHaveLength(1);
    const [squat, bench, rdl, plank] = days[0].exercises;
    expect([squat.name, squat.sets, squat.reps, squat.load]).toEqual(["Back Squat", 3, "5", 225]);
    expect(rowSummary(squat, unit)).toBe("3 × 5 · 225 lb");
    expect(rowSummary(bench, unit)).toBe("4 × 8 · RPE 8");
    expect([rdl.sets, rdl.reps]).toEqual([3, "10"]);
    // nothing invented for what the paste doesn't say
    expect([plank.sets, plank.reps]).toEqual([null, null]);
  });

  it("several days are offered one at a time", () => {
    const { days } = pastedDays(text("Day 1 - Upper\nBench 5x5 80%\nRow 4x8\n\nDay 2 - Lower\nSquat 5x5\nRDL 3x8"));
    expect(days.map((d) => d.exercises.map((e) => e.name))).toEqual([["Bench", "Row"], ["Squat", "RDL"]]);
    expect(days[0].exercises[0].pct).toBe(80);
  });

  it("a row needs an exercise, sets and reps before it goes in", () => {
    expect(rowMissing({ exerciseId: null, sets: 3, reps: "5" })).toBe("exercise");
    expect(rowMissing({ exerciseId: "x", sets: null, reps: "5" })).toBe("numbers");
    expect(rowMissing({ exerciseId: "x", sets: 3, reps: " " })).toBe("numbers");
    expect(rowMissing({ exerciseId: "x", sets: 3, reps: "5" })).toBeNull();
  });

  it("a row keeps its load or %, effort and notes, never both a load and a %", () => {
    const [bench] = pastedDays(text("Bench 5x5 80%")).days[0].exercises;
    const row = toWorkoutRow(bench, { exerciseId: "b", sets: 5, reps: "5" }, "lb");
    expect(row).toMatchObject({ exercise_id: "b", sets: 5, reps: "5", pct: 80, pct_of: "1rm", load: null, unit: null });
    const [squat] = pastedDays(text("Squat 3x5 @ 100 kg")).days[0].exercises;
    expect(toWorkoutRow(squat, { exerciseId: "s", sets: 3, reps: "5" }, null)).toMatchObject({ load: 100, unit: "kg", pct: null });
  });
});

describe("adding it to the workout", () => {
  const server = read("src/lib/quick-swap.functions.ts");
  const logger = read("src/components/workout-day/WorkoutDayView.tsx");
  const add = read("src/components/workout-day/workout-add-exercise.tsx");
  it("checks the day and every exercise with the caller's own session", () => {
    expect(server).toMatch(/addImportedExercisesToWorkout[\s\S]*assertVisibleDay\(context\.supabase, data\.dayId\)[\s\S]*context\.supabase as any\)\.from\("exercises"\)/);
  });
  it("writes rows the way a program's are written, after the day's own", () => {
    expect(server).toMatch(/addImportedExercisesToWorkout[\s\S]*athlete_program_clean_plan[\s\S]*athlete_program_insert_rows[\s\S]*sort_order: Number\(r\.sort_order\) \+ offset/);
  });
  it("is offered in Add exercise, and keeps the day's cardio last", () => {
    expect(add).toContain("data-paste-workout-open");
    expect(add).toMatch(/lazyWithRetry\(\(\) => import\("@\/components\/workout-day\/paste-workout"\)/);
    expect(logger).toMatch(/orderedRowIds: \[\.\.\.lifts, \.\.\.rowIds, \.\.\.cardio\]/);
    expect(logger.match(/onImport=\{importExercisesNow\}/g)?.length).toBe(2);
  });
});
