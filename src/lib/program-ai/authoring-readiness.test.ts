import { describe, expect, it } from "vitest";
import { blockWeekCount, isAuthoredWeek, programAuthoringReadiness } from "./authoring-readiness";
import { isUnassignedProgram, programScopeSignature, scopedProgramBlocks } from "./load.server";
import type { BlockSnap, DaySnap, ProgramSnapshot, RowSnap, WeekSnap } from "./types";

const exercise = (fields: Partial<RowSnap> = {}) => ({ exerciseId: "squat", reps: "5", ...fields } as RowSnap);
const day = (rows: RowSnap[], fields: Partial<DaySnap> = {}) => ({ rows, ...fields } as DaySnap);
const week = (weekIndex: number, ...days: DaySnap[]) => ({ weekIndex, days } as WeekSnap);
const block = (weeks: WeekSnap[], weekCount?: number) => ({ weeks, weekCount } as BlockSnap);

describe("an authored training block", () => {
  it("requires actual instructions in the required training days, without waiting for logs", () => {
    expect(isAuthoredWeek(week(1, day([])))).toBe(false);
    expect(isAuthoredWeek(week(1, day([exercise({ exerciseId: null, name: "Exercise" })])))).toBe(false);
    expect(isAuthoredWeek(week(1, day([exercise({ reps: null })])))).toBe(false);
    expect(isAuthoredWeek(week(1, day([exercise()]), day([])))).toBe(false);
    expect(isAuthoredWeek(week(1, day([exercise()]), day([], { optional: true })))).toBe(true);
    expect(isAuthoredWeek(week(1, day([exercise({ cardio: true })])))).toBe(false);
    expect(isAuthoredWeek(week(1, day([exercise()]), day([exercise({ cardio: true })])))).toBe(true);
  });

  it("recognizes custom, timed and set-by-set prescriptions and can use past work as a reference", () => {
    const custom = exercise({ exerciseId: null, nameOverride: "Band pulldown" });
    const timed = exercise({ reps: null, durationSeconds: 30 });
    const topSet = exercise({ reps: null, structuredPrescription: true, structuredRepTarget: true });
    expect(isAuthoredWeek(week(1, day([exercise({ reps: null, structuredPrescription: true, structuredRepTarget: false })])))).toBe(false);
    for (const row of [custom, timed, topSet]) {
      expect(isAuthoredWeek(week(1, day([row], { lock: "trained" })))).toBe(true);
    }
  });

  it("counts real written weeks and keeps empty, missing, and duplicate weeks from completing a block", () => {
    const written = (index: number) => week(index, day([exercise()]));
    const half = block([written(1), written(3)], 2);
    expect(blockWeekCount(half)).toBe(3);
    expect(programAuthoringReadiness({ blocks: [half] }).ready).toBe(false);
    expect(programAuthoringReadiness({ blocks: [block([written(1), written(1)], 2)] }).ready).toBe(false);
    const seed = block([1,2,3,4].map(written), 4);
    const empty = block([week(1, day([]))], 4);
    expect(programAuthoringReadiness({ blocks: [seed, empty] })).toEqual({
      ready: true, completeBlocks: 1, writtenWeeks: 4, blockCount: 2, totalWeeks: 8,
    });
  });
});

describe("a coach-built, unscheduled draft", () => {
  it("keeps an unscheduled draft grouped only with its own unassigned sibling blocks", () => {
    const source = [
      { id: "seed", prep_id: "p", client_visible: true, start_date: null },
      { id: "next", prep_id: "p", client_visible: false, start_date: null },
      { id: "scheduled", prep_id: "p", client_visible: true, start_date: "2026-10-01" },
      { id: "unrelated", prep_id: "x", client_visible: true, start_date: null },
    ];
    expect(scopedProgramBlocks(source, "2026-09-01", "seed").map(b => b.id)).toEqual(["seed", "next"]);
    expect(scopedProgramBlocks(source, "2026-09-01", "scheduled").map(b => b.id)).toEqual(["scheduled"]);
    expect(() => scopedProgramBlocks(source, "2026-09-01", "seed", undefined, true)).toThrow(/builder/);
    expect(scopedProgramBlocks(source, "2026-09-01", "next", undefined, true).map(b => b.id)).toEqual(["next"]);
    expect(scopedProgramBlocks(source, "2026-09-01", "scheduled", undefined, true).map(b => b.id)).toEqual(["scheduled"]);
  });

  it("invalidates proposals when a visible draft gets scheduled", () => {
    const snap = { kind: "client", blocks: [{ id: "b", visible: true, start: null }] } as unknown as ProgramSnapshot;
    const draft = programScopeSignature(snap);
    expect(isUnassignedProgram(snap)).toBe(true);
    snap.blocks[0].start = "2026-12-07";
    expect(isUnassignedProgram(snap)).toBe(false);
    expect(programScopeSignature(snap)).not.toBe(draft);
  });
});
