import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { singleWorkout } from "@/lib/workouts/single-workout";
import { putOnDayLabel } from "@/components/athlete-programs/put-on-day";

const read = (p: string) => readFileSync(p, "utf8");
const ex = (n: number) => Array.from({ length: n }, (_, i) => ({ exercise_id: `e${i}`, sets: 3, reps: "8" }));
const plan = (days: Array<{ title?: string; exercises: unknown[] }>, weeks = 1) => ({
  v: 1,
  blocks: [{ name: "Block 1", weeks: Array.from({ length: weeks }, () => ({ days })) }],
});

describe("singleWorkout", () => {
  it("finds a one-workout program and names it", () => {
    expect(singleWorkout(plan([{ title: "Upper Pump", exercises: ex(4) }]), "Pasted")).toEqual({ title: "Upper Pump", exercises: 4 });
    // "Day 1" says nothing on a calendar: the program's name does
    expect(singleWorkout(plan([{ title: "Day 1", exercises: ex(2) }]), "Hotel gym")).toEqual({ title: "Hotel gym", exercises: 2 });
  });
  it("is null for anything that isn't exactly one workout with exercises", () => {
    expect(singleWorkout(plan([{ exercises: ex(2) }, { exercises: ex(2) }]))).toBeNull();
    expect(singleWorkout(plan([{ exercises: ex(2) }], 4))).toBeNull();
    expect(singleWorkout(plan([{ exercises: [] }]))).toBeNull();
    expect(singleWorkout(null)).toBeNull();
    expect(singleWorkout({ days: [] })).toBeNull();
  });
});

describe("putOnDayLabel", () => {
  const today = new Date(2026, 11, 12);
  it("reads by the day picked", () => {
    expect(putOnDayLabel(new Date(2026, 11, 12), today)).toBe("Do it today");
    expect(putOnDayLabel(new Date(2026, 11, 11), today)).toBe("Log it · Yesterday");
    expect(putOnDayLabel(new Date(2026, 11, 13), today)).toBe("Plan it · Tomorrow");
    expect(putOnDayLabel(new Date(2026, 11, 18), today)).toMatch(/^Plan it · Fri, Dec 18$/);
  });
});

describe("putting a one-workout program on a day", () => {
  const server = read("src/lib/at-home-backup.functions.ts");
  const fn = server.slice(server.indexOf("export const addProgramWorkoutToDay"), server.indexOf("export const renameLoggedWorkout"));
  it("uses the one-a-day path the + menu uses, and the shared helper", () => {
    expect(server).toContain("async function openOwnWorkoutOnDate(");
    const start = server.slice(server.indexOf("export const startLoggedWorkout"), server.indexOf("export const addProgramWorkoutToDay"));
    expect(start).toContain("openOwnWorkoutOnDate(db, data.clientId, data.date)");
    expect(fn).toContain("openOwnWorkoutOnDate(db, data.clientId, data.date)");
  });
  it("only takes the athlete's own program, never a finished day, and cleans up a failed add", () => {
    expect(fn).toContain("authorize(context as any, data.clientId, { backup: false })");
    expect(fn).toContain("prog.owner_id !== client.user_id");
    expect(fn).toContain("if (opened.finished)");
    expect(fn).toContain('db.rpc("athlete_program_fill_logged_day"');
    expect(fn).toMatch(/if \(!opened\.reused\)[\s\S]*pl_days"\)\.delete\(\)/);
    // a name they gave the day stays
    expect(fn).toContain('.eq("title", LOGGED_WORKOUT_TITLE)');
  });
  it("copies with the row writer starting a program uses, server-only", () => {
    const sql = read("drizzle/migrations/0065_log_pasted_workout.sql");
    expect(sql).toContain("public.athlete_program_insert_rows(_day, v_days->0->'exercises')");
    expect(sql).toContain("jsonb_array_length(v_days) <> 1");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.athlete_program_fill_logged_day(uuid, uuid) FROM PUBLIC, anon, authenticated;");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.athlete_program_fill_logged_day(uuid, uuid) TO service_role;");
    const journal = JSON.parse(read("drizzle/migrations/meta/_journal.json"));
    expect(journal.entries.some((e: any) => e.tag === "0065_log_pasted_workout")).toBe(true);
  });
  it("is the main action on a one-workout program; starting it as a program stays", () => {
    const page = read("src/components/athlete-programs/program-detail.tsx");
    expect(page).toContain("singleWorkout(p.plan, p.title)");
    expect(page).toMatch(/oneWorkout && clientId \? \([\s\S]*<PutWorkoutOnDay[\s\S]*Start it as a program/);
  });
});
