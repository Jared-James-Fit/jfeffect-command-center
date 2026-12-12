/**
 * Block management shared by the editor's block menu and Cleo (block-ops.ts):
 * rename, move, duplicate, weeks, delete with history kept, and undo.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";
import {
  addWeeksOp, blockDeleteFacts, clientBlockList, deleteBlockOp, deleteProgramOp, duplicateBlockOp, moveBlockOp,
  removeLastWeeksOp, renameBlockOp, restoreBlockOp,
} from "@/lib/block-ops";

const C = "client-1";
const TODAY = "2026-12-12";

function seed(opts: { logged?: string[]; guard?: boolean } = {}) {
  const db = new FakeDb({
    pl_blocks: [
      { id: "b1", client_id: C, name: "Block 1 — Accumulation", status: "Completed", completed_at: "2026-11-01", archived: false, sort_order: 0, weeks: 2, start_date: "2026-10-01", end_date: "2026-10-31", client_visible: true, week_duration_days: 7, created_at: "2026-09-01" },
      { id: "b2", client_id: C, name: "Block 2 — Intensification", status: "Active", archived: false, sort_order: 1, weeks: 2, start_date: "2026-12-01", end_date: "2026-12-31", client_visible: true, week_duration_days: 7, created_at: "2026-09-02" },
      { id: "b3", client_id: C, name: "Block 3 — Peak", status: "Draft", archived: false, sort_order: 2, weeks: 1, start_date: null, end_date: null, client_visible: false, week_duration_days: 7, created_at: "2026-09-03" },
      { id: "other", client_id: "client-2", name: "Not theirs", status: "Active", archived: false, sort_order: 0, weeks: 1, created_at: "2026-09-04" },
    ],
    pl_weeks: [
      { id: "w1", block_id: "b2", week_index: 1, archived: false, deleted_at: null, start_date: "2026-12-01", training_days: ["Mon"] },
      { id: "w2", block_id: "b2", week_index: 2, archived: false, deleted_at: null, start_date: "2026-12-08", training_days: ["Mon"] },
    ],
    pl_days: [
      { id: "d1", week_id: "w1", day_index: 1, title: "Squat", archived: false, deleted_at: null, source_day_id: null, scheduled_date: "2026-12-01", duration_source: "auto", warmup_mode: "auto" },
      { id: "d2", week_id: "w2", day_index: 1, title: "Squat", archived: false, deleted_at: null, source_day_id: "d1", scheduled_date: "2026-12-08", duration_source: "auto", warmup_mode: "auto" },
    ],
    pl_exercise_rows: [
      { id: "r1", day_id: "d1", sort_order: 0, exercise_id: "squat", sets: 3, reps_text: "5", rpe: 7, load_kg: 140, basis_row_id: null },
      { id: "r2", day_id: "d1", sort_order: 1, exercise_id: "squat", sets: 3, reps_text: "5", percentage: 90, basis_row_id: "r1" },
      { id: "r3", day_id: "d2", sort_order: 0, exercise_id: "squat", sets: 3, reps_text: "4", rpe: 8, load_kg: 145, basis_row_id: null },
    ],
    pl_scheduled_workouts: [{ id: "s1", client_id: C, source_day_id: "d2", scheduled_date: "2026-12-08" }],
    pl_row_results: [{ id: "res1", row_id: "r1", weight: 140, reps: 5 }],
  });
  db.cascades = [
    { parent: "pl_blocks", child: "pl_weeks", col: "block_id", mode: "delete" },
    { parent: "pl_weeks", child: "pl_days", col: "week_id", mode: "delete" },
    { parent: "pl_days", child: "pl_exercise_rows", col: "day_id", mode: "delete" },
    { parent: "pl_days", child: "pl_scheduled_workouts", col: "source_day_id", mode: "delete" },
  ];
  const logged = new Set(opts.logged ?? []);
  vi.spyOn(db, "rpc").mockImplementation((async (name: string, args: any) =>
    name === "pl_logged_ids" ? { data: (args._ids as string[]).filter((id) => logged.has(id)), error: null } : { data: null, error: null }) as any);
  if (opts.guard) {
    // the database's history guard refuses a delete that would wipe logged training
    const from = db.from.bind(db);
    vi.spyOn(db, "from").mockImplementation(((t: string) => {
      const q: any = from(t);
      if (t !== "pl_blocks") return q;
      const del = q.delete.bind(q);
      q.delete = () => ({ eq: () => ({ select: async () => ({ data: null, error: { message: "Logged training history is never deleted", hint: "pl_history_locked" } }) }) });
      void del;
      return q;
    }) as any);
  }
  return db;
}

describe("rename and move", () => {
  it("renames with a clean name and refuses an empty one or a block it can't change", async () => {
    const db = seed();
    await expect(renameBlockOp(db, "b2", "  Block 2   — Strength ")).resolves.toEqual({ name: "Block 2 — Strength" });
    expect(db.rows("pl_blocks").find((b) => b.id === "b2")!.name).toBe("Block 2 — Strength");
    await expect(renameBlockOp(db, "b2", "   ")).rejects.toThrow(/name/);
    await expect(renameBlockOp(db, "missing", "X")).rejects.toThrow(/couldn't be renamed/);
  });

  it("moves a block in the client's order and renumbers only that client's blocks", async () => {
    const db = seed();
    await expect(moveBlockOp(db, "b3", 0)).resolves.toEqual({ from: 2, to: 0, count: 3 });
    expect((await clientBlockList(db, C)).map((b) => b.id)).toEqual(["b3", "b1", "b2"]);
    expect(db.rows("pl_blocks").find((b) => b.id === "other")!.sort_order).toBe(0);
  });
});

describe("duplicate", () => {
  it("copies weeks, days and prescriptions right after it, as a hidden undated draft, with links pointing at the copy", async () => {
    const db = seed();
    const copy = await duplicateBlockOp(db, "b2", { userId: "coach" });
    expect(copy.name).toBe("Block 2 — Intensification (copy)");
    const b = db.rows("pl_blocks").find((x) => x.id === copy.id)!;
    expect(b).toMatchObject({ client_id: C, status: "Draft", client_visible: false, start_date: null, end_date: null, created_by: "coach", weeks: 2 });
    expect((await clientBlockList(db, C)).map((x) => x.id)).toEqual(["b1", "b2", copy.id, "b3"]);
    const weeks = db.rows("pl_weeks").filter((w) => w.block_id === copy.id);
    expect(weeks.map((w) => w.week_index).sort()).toEqual([1, 2]);
    expect(weeks.every((w) => !w.start_date)).toBe(true);
    const days = db.rows("pl_days").filter((d) => weeks.some((w) => w.id === d.week_id));
    expect(days).toHaveLength(2);
    expect(days.every((d) => !d.scheduled_date)).toBe(true);
    const wk1Day = days.find((d) => d.week_id === weeks.find((w) => w.week_index === 1)!.id)!;
    expect(days.find((d) => d.id !== wk1Day.id)!.source_day_id).toBe(wk1Day.id);
    const rows = db.rows("pl_exercise_rows").filter((r) => days.some((d) => d.id === r.day_id));
    expect(rows).toHaveLength(3);
    const backoff = rows.find((r) => r.percentage === 90)!;
    expect(rows.find((r) => r.id === backoff.basis_row_id)?.load_kg).toBe(140);
    // nothing logged or scheduled comes with it, and the original is untouched
    expect(db.rows("pl_row_results")).toHaveLength(1);
    expect(db.rows("pl_scheduled_workouts")).toHaveLength(1);
    expect(db.rows("pl_exercise_rows").filter((r) => ["d1", "d2"].includes(r.day_id))).toHaveLength(3);
  });
});

describe("weeks", () => {
  it("adds empty weeks and removes from the end, never a week with logged training", async () => {
    const db = seed({ logged: ["w1"] });
    await expect(addWeeksOp(db, "b2", 2)).resolves.toEqual({ weeks: 4 });
    expect(db.rows("pl_weeks").filter((w) => w.block_id === "b2")).toHaveLength(4);
    await expect(removeLastWeeksOp(db, "b2", 2)).resolves.toEqual({ weeks: 2 });
    await expect(removeLastWeeksOp(db, "b2", 2)).rejects.toThrow(/at least one week/);
    await expect(removeLastWeeksOp(db, "b2", 1)).resolves.toEqual({ weeks: 1 });
    await expect(addWeeksOp(db, "b2", 1)).resolves.toEqual({ weeks: 2 });
    const db2 = seed({ logged: ["w2"] });
    await expect(removeLastWeeksOp(db2, "b2", 1)).rejects.toThrow(/logged training, so it stays/);
    expect(db2.rows("pl_weeks").some((w) => w.id === "w2")).toBe(true);
  });
});

describe("delete", () => {
  it("says what deleting the active block does, and which blocks could replace it", async () => {
    const f = await blockDeleteFacts(seed(), "b2", TODAY);
    expect(f).toMatchObject({ status: "Active", isActive: true, logged: false, clientId: C });
    expect(f.replacements).toEqual([{ id: "b3", name: "Block 3 — Peak", status: "Draft" }]);
  });

  it("deletes a block with nothing logged (its weeks, days, exercises and calendar go with it), and undo puts all of it back", async () => {
    const db = seed();
    const before = JSON.parse(JSON.stringify([...db.tables.entries()]));
    const out = await deleteBlockOp(db, "b2", { userId: "coach" });
    expect(out.outcome).toBe("deleted");
    expect(db.rows("pl_blocks").some((b) => b.id === "b2")).toBe(false);
    expect(db.rows("pl_days")).toHaveLength(0);
    expect(db.rows("pl_scheduled_workouts")).toHaveLength(0);
    await expect(restoreBlockOp(db, out.snapshot)).resolves.toBe("restored");
    for (const t of ["pl_blocks", "pl_weeks", "pl_days", "pl_exercise_rows", "pl_scheduled_workouts"]) {
      const was = (before.find(([k]: [string]) => k === t)[1] as any[]).map((r) => r.id).sort();
      expect(db.rows(t).map((r) => r.id).sort(), t).toEqual(was);
    }
  });

  it("archives a block with logged training instead: every logged set stays, and undo un-archives it", async () => {
    const db = seed({ logged: ["b2"] });
    const out = await deleteBlockOp(db, "b2", { userId: "coach" });
    expect(out.outcome).toBe("archived");
    expect(db.rows("pl_blocks").find((b) => b.id === "b2")).toMatchObject({ archived: true, status: "Archived", archived_by: "coach" });
    expect(db.rows("pl_exercise_rows")).toHaveLength(3);
    expect(db.rows("pl_row_results")).toHaveLength(1);
    await expect(restoreBlockOp(db, out.snapshot)).resolves.toBe("unarchived");
    expect(db.rows("pl_blocks").find((b) => b.id === "b2")).toMatchObject({ archived: false, status: "Active" });
  });

  it("archives when the database's history guard refuses the delete", async () => {
    const db = seed({ guard: true });
    await expect(deleteBlockOp(db, "b2")).resolves.toMatchObject({ outcome: "archived" });
    expect(db.rows("pl_blocks").find((b) => b.id === "b2")!.archived).toBe(true);
  });

  it("never reports a delete RLS skipped as done", async () => {
    const db = seed();
    const from = db.from.bind(db);
    vi.spyOn(db, "from").mockImplementation(((t: string) => {
      const q: any = from(t);
      if (t === "pl_blocks") q.delete = () => ({ eq: () => ({ select: async () => ({ data: [], error: null }) }) });
      return q;
    }) as any);
    await expect(deleteBlockOp(db, "b2")).rejects.toThrow(/couldn't be deleted/);
  });

  it("closes a Generate Next Program draft whose blocks are all gone", async () => {
    const db = seed();
    db.rows("program_intel_jobs").push({ id: "job", kind: "generate", status: "ready", result: { blockIds: ["b3"] } });
    await deleteProgramOp(db, "b3");
    expect(db.rows("program_intel_jobs")[0].status).toBe("discarded");
  });
});

describe("one implementation for the editor, the block menu and Cleo", () => {
  it("routes every delete and block change through block-ops", () => {
    const programs = readFileSync("src/lib/pl-programs.ts", "utf8");
    expect(programs).toContain("return (await deleteBlockOp(sb, blockId)).outcome;");
    expect(programs).toContain("return (await deleteProgramOp(sb, blockId)).outcome;");
    const menu = readFileSync("src/components/program-editor/block-actions-menu.tsx", "utf8");
    for (const fn of ["renameBlockOp", "duplicateBlockOp", "moveBlockOp", "deleteProgramOp", "restoreBlockOp", "startBlockNow"]) expect(menu, fn).toContain(fn);
    const cleo = readFileSync("src/lib/cleo-program.server.ts", "utf8");
    for (const fn of ["ops.renameBlockOp", "ops.duplicateBlockOp", "ops.moveBlockOp", "ops.deleteProgramOp", "ops.startBlockNow", "ops.addWeeksOp", "ops.removeLastWeeksOp"]) expect(cleo, fn).toContain(fn);
    const history = readFileSync("src/lib/cleo-history.server.ts", "utf8");
    expect(history).toContain("restoreBlockOp(sb, snap.deletedBlock)");
  });

  it("puts the ⋯ menu on the editor's block navigation, never in a read-only view (Edit off in Coach POV)", () => {
    const switcher = readFileSync("src/components/block-switcher.tsx", "utf8");
    expect(switcher).toContain("const canManage = manage && !viewOnly;");
    expect(switcher).toContain("<BlockActionsMenu");
    const editor = readFileSync("src/routes/_authenticated/admin/blocks.$blockId.tsx", "utf8");
    expect(editor).toMatch(/<BlockSwitcher[\s\S]{0,120}\bmanage\b/);
  });
});
