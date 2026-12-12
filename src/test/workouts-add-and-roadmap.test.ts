/**
 * Dec 12 2026: the Workouts page for people training on their own.
 * - One + by the title: log or plan a workout on the day you're on (named by that day, and
 *   "Open" once the day has its one workout of your own), then build, upload, paste, browse.
 * - The Program card says what's next ("Next · Lighter week · Deload · Mar 24"); every stage,
 *   tagged by type, is the full-screen Training plan's. A deload is only what the program says.
 * - The program card (or, with none, choosing one) sits right under today, above the body analytics.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROGRAM_ADD_ACTIONS, ownWorkoutItem } from "@/components/workouts/add-menu";
import { dayWords } from "@/components/workouts/log-workout";
import { buildProgramRoadmap, isDeloadPhase } from "@/lib/training-roadmap";
import { blockTypeTag, buildPlanTimeline, roadmapStages, type PlanEntry } from "@/lib/workouts/training-plan";
import { findBlockType } from "@/lib/block-types";

const read = (p: string) => readFileSync(p, "utf8");
const typeName = (k: string) => findBlockType(k)?.name ?? null;
const today = new Date(2026, 11, 12); // Sat, Dec 12 2026

describe("the + menu", () => {
  it("names the day it's for, and Logs, Plans or Opens by that day", () => {
    expect(dayWords(today, today)).toBe("Today");
    expect(dayWords(new Date(2026, 11, 11), today)).toBe("Yesterday");
    expect(dayWords(new Date(2026, 11, 13), today)).toBe("Tomorrow");
    expect(dayWords(new Date(2026, 11, 18), today)).toBe("Fri, Dec 18");
    expect(ownWorkoutItem(today, false, today)).toEqual({ label: "Log a workout", day: "Today", planned: false });
    expect(ownWorkoutItem(new Date(2026, 11, 9), false, today)).toMatchObject({ label: "Log a workout", day: "Wed, Dec 9", planned: false });
    expect(ownWorkoutItem(new Date(2026, 11, 18), false, today)).toMatchObject({ label: "Plan a workout", planned: true });
    // one a day: the day that has one opens it (the server reuses it too)
    expect(ownWorkoutItem(today, true, today).label).toBe("Open your workout");
  });

  it("offers build, upload a file, paste and browse, in that order, to the same places as the empty state", () => {
    expect(PROGRAM_ADD_ACTIONS.map((a) => a.label)).toEqual(["Build a program", "Upload a file", "Paste a workout or program", "Browse programs"]);
    expect(PROGRAM_ADD_ACTIONS.find((a) => a.key === "paste")).toMatchObject({ to: "/portal/programs/import", search: { paste: 1 } });
    expect(read("src/components/program-import/program-start-options.tsx")).toContain("PROGRAM_ADD_ACTIONS");
  });

  it("sits in the Workouts header for the athlete (every account), never a coach's view, and uses the day card's one-a-day rule", () => {
    const w = read("src/components/workouts/WorkoutsExperience.tsx");
    expect(w).toMatch(/\{mode === "self" && \(\s*<WorkoutsAddMenu/);
    expect(w).toContain("hasOwnWorkout={hasOwnLoggedWorkout(byDate.get(toLocalISO(selectedDate)) ?? [])}");
    const menu = read("src/components/workouts/add-menu.tsx");
    expect(menu).toContain("useStartOwnWorkout(clientId)");
    const lw = read("src/components/workouts/log-workout.tsx");
    // the day card's row and the + start the same way
    expect(lw).toMatch(/export function LogWorkoutButton[\s\S]*useStartOwnWorkout\(clientId\)/);
  });

  it("the program (or, with none, choosing one) is right under today, above the body analytics", () => {
    const w = read("src/components/workouts/WorkoutsExperience.tsx");
    const program = w.indexOf("Where you are in the program, right under today");
    expect(program).toBeGreaterThan(w.indexOf("<SelectedDayList"));
    expect(program).toBeLessThan(w.indexOf("{showBodyAnalytics && ("));
    expect(w.indexOf("<ProgramStartCard />")).toBeGreaterThan(program);
    expect(w.indexOf("<ProgramStartCard />")).toBeLessThan(w.indexOf("{showBodyAnalytics && ("));
  });
});

describe("the roadmap on the Program card", () => {
  it("a deload is only what the coach wrote", () => {
    expect(isDeloadPhase("Deload")).toBe(true);
    expect(isDeloadPhase("Week 4 deload")).toBe(true);
    expect(isDeloadPhase("Accumulation 2")).toBe(false);
    expect(isDeloadPhase(null)).toBe(false);
    expect(isDeloadPhase("Reloaded")).toBe(false);
  });

  const blocks = [
    { id: "a", name: "Block 1 — Build", start_date: "2026-01-05", end_date: "2026-02-01", weeks: 4, prep_id: "p", block_type: "volume" },
    { id: "b", name: "Block 2 — Lighter week", start_date: "2026-02-02", end_date: "2026-02-08", weeks: 1, prep_id: "p", block_type: "deload" },
    { id: "c", name: "Block 3 — Strength", start_date: "2026-02-09", end_date: "2026-03-08", weeks: 4, prep_id: "p", block_type: "strength" },
    { id: "d", name: "Block 4 — Meet", start_date: "2026-03-09", end_date: "2026-03-15", weeks: 1, prep_id: "p", block_type: "taper" },
  ];
  const weeks = blocks.flatMap((b) => Array.from({ length: b.weeks }, (_, i) => ({ id: `${b.id}${i + 1}`, block_id: b.id, week_index: i + 1 })));
  const entry = (weekId: string, i: number, kind: PlanEntry["kind"]): PlanEntry => ({
    key: `${weekId}-${i}`, dayId: `${weekId}-${i}`, weekId, blockId: weekId[0], iso: null, title: "Day", kind, optional: false, dayIndex: i,
  });

  it("a stage per block, by its own name, tagged by its programmed type; what's next", () => {
    const r = buildProgramRoadmap({ blocks, weeks, notes: [], preps: [{ id: "p", event_name: "Provincials", event_date: "2026-03-14" }], today: "2026-01-20" })!;
    expect(r.blocks.map((b) => b.type)).toEqual(["volume", "deload", "strength", "taper"]);
    const entries = [entry("a1", 0, "done"), entry("a1", 1, "done"), entry("a2", 0, "done"), entry("a2", 1, null), entry("a3", 0, null)];
    const { stages, byWeek, next } = roadmapStages(buildPlanTimeline(r, entries), typeName);
    expect(byWeek).toBe(false);
    expect(stages.map((s) => [s.title, s.tag, s.status])).toEqual([
      ["Build", "Volume", "current"],
      ["Lighter week", "Deload", "upcoming"],
      // "Strength" already says it: no tag
      ["Strength", null, "upcoming"],
      ["Meet", "Taper", "upcoming"],
    ]);
    expect(stages.filter((s) => s.deload).map((s) => s.id)).toEqual(["b"]);
    expect(next).toMatchObject({ id: "b", tag: "Deload", start: "2026-02-02" });
  });

  it("one block has no phases: a stage per week, a coach's deload week marked", () => {
    const one = [{ id: "x", name: "8 Weeks", start_date: "2026-01-05", end_date: "2026-03-01", weeks: 8, block_type: null }];
    const ws = Array.from({ length: 8 }, (_, i) => ({ id: `x${i + 1}`, block_id: "x", week_index: i + 1, phase: i === 3 ? "Deload" : null }));
    const r = buildProgramRoadmap({ blocks: one, weeks: ws, notes: [], today: "2026-01-14" })!;
    const { stages, byWeek, next } = roadmapStages(buildPlanTimeline(r, []), typeName);
    expect(byWeek).toBe(true);
    expect(stages).toHaveLength(8);
    expect(stages[1].status).toBe("current");
    expect(stages.filter((s) => s.deload).map((s) => s.id)).toEqual(["x4"]);
    expect(stages[3].tag).toBe("Deload");
    expect(next?.id).toBe("x3");
  });

  it("no type, or a custom one, never invents a tag", () => {
    expect(blockTypeTag({ title: "Block A", type: null }, typeName)).toBeNull();
    expect(blockTypeTag({ title: "Block A", type: "custom" }, typeName)).toBeNull();
    expect(blockTypeTag({ title: "Block A", type: "some-coach-type-id" }, typeName)).toBeNull();
  });

  it("the card says what's next in one line (no fold: every stage is the full-screen Training plan's); a coach's program says so and has no Manage", () => {
    const card = read("src/components/workouts/program-roadmap.tsx");
    expect(card).toContain("data-roadmap-next");
    expect(card).toContain("const showNext = !allDone && !!next && (!byWeek || next.deload);");
    expect(card).not.toContain("data-roadmap-expand");
    expect(card).toContain('eyebrow={assignedByCoach ? "From your coach" : null}');
    expect(card).toContain('.select("id, block_id, week_index, start_date, end_date, manually_completed, phase, archived, deleted_at")');
    const w = read("src/components/workouts/WorkoutsExperience.tsx");
    expect(w).toContain('assignedByCoach={mode === "self" && isCoaching}');
    // the full Training plan tags the same way
    expect(read("src/components/workouts/training-plan-page.tsx")).toContain("blockTypeTag(block,");
  });
});
