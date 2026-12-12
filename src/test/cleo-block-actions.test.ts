/**
 * Cleo's block management and multi-day edits (Dec 2026): the cards say
 * whose and what, the run goes through block-ops (the editor's own code), the
 * read-back decides done, and program history can undo it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";

const h = vi.hoisted(() => ({ db: null as any, started: [] as any[] }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return h.db;
  },
}));
vi.mock("@/lib/block-lifecycle.functions", () => ({
  setBlockScheduleFn: async ({ data }: any) => {
    h.started.push(data);
    const b = h.db.rows("pl_blocks").find((x: any) => x.id === data.blockId);
    Object.assign(b, { start_date: data.startDate, status: "Active", ...(data.start ? { client_visible: true } : {}) });
    return { ok: true, startDate: data.startDate, endDate: data.endDate ?? null, movedWorkouts: 0 };
  },
}));

import { CLEO_ACTION_PARAMS } from "@/lib/cleo-actions";
import { describeProgramAction, executeProgramAction } from "@/lib/cleo-program.server";
import { verifyAction, readBefore } from "@/lib/cleo-verify.server";
import { captureBefore, restoreVersion, saveVersion } from "@/lib/cleo-history.server";

const TODAY = "2026-12-12";
const C = "11111111-1111-4111-8111-111111111111";
const B2 = "22222222-2222-4222-8222-222222222222";
const B3 = "33333333-3333-4333-8333-333333333333";
const D1 = "44444444-4444-4444-8444-444444444441";
const D2 = "44444444-4444-4444-8444-444444444442";
const DL = "55555555-5555-4555-8555-555555555555";
const SQ = "66666666-6666-4666-8666-666666666666";
const R = (n: number) => `77777777-7777-4777-8777-77777777777${n}`;

function seed() {
  const db = new FakeDb({
    clients: [{ id: C, full_name: "Alex Lifter", first_name: "Alex", preferred_weight_unit: "kg" }],
    exercises: [{ id: DL, name: "Deadlift" }, { id: SQ, name: "Back Squat" }],
    pl_blocks: [
      { id: B2, client_id: C, name: "Block 2", status: "Active", archived: false, sort_order: 0, weeks: 2, start_date: "2026-12-01", end_date: "2026-12-14", client_visible: true, week_duration_days: 7, created_at: "2026-09-02" },
      { id: B3, client_id: C, name: "Block 3", status: "Draft", archived: false, sort_order: 1, weeks: 1, start_date: null, end_date: null, client_visible: false, week_duration_days: 7, created_at: "2026-09-03" },
    ],
    pl_weeks: [
      { id: "w1", block_id: B2, week_index: 1, archived: false, deleted_at: null },
      { id: "w2", block_id: B2, week_index: 2, archived: false, deleted_at: null },
    ],
    pl_days: [
      { id: D1, week_id: "w1", day_index: 1, title: "Pull", archived: false, deleted_at: null, is_custom: false, duration_source: "auto", warmup_mode: "auto" },
      { id: D2, week_id: "w2", day_index: 1, title: "Pull", archived: false, deleted_at: null, is_custom: false, source_day_id: D1, duration_source: "auto", warmup_mode: "auto" },
    ],
    pl_exercise_rows: [
      { id: R(1), day_id: D1, sort_order: 0, exercise_id: SQ, sets: 3, reps_text: "5", load_kg: 150, load_unit: "kg" },
      { id: R(2), day_id: D1, sort_order: 1, exercise_id: DL, sets: 3, reps_text: "3", load_kg: 200, load_unit: "kg" },
      { id: R(3), day_id: D2, sort_order: 0, exercise_id: SQ, sets: 3, reps_text: "5", load_kg: 155, load_unit: "kg" },
      { id: R(4), day_id: D2, sort_order: 1, exercise_id: DL, sets: 3, reps_text: "3", load_kg: 205, load_unit: "kg" },
    ],
  });
  db.cascades = [
    { parent: "pl_blocks", child: "pl_weeks", col: "block_id", mode: "delete" },
    { parent: "pl_weeks", child: "pl_days", col: "week_id", mode: "delete" },
    { parent: "pl_days", child: "pl_exercise_rows", col: "day_id", mode: "delete" },
    { parent: "pl_days", child: "pl_scheduled_workouts", col: "source_day_id", mode: "delete" },
  ];
  vi.spyOn(db, "rpc").mockImplementation((async (name: string) => (name === "pl_logged_ids" ? { data: [], error: null } : { data: null, error: null })) as any);
  return db;
}

const actor = () => ({ supabase: h.db, userId: "admin-user", role: "admin" as const });

beforeEach(() => {
  h.db = seed();
  h.started = [];
});

async function runCard(kind: any, raw: any) {
  const p = CLEO_ACTION_PARAMS[kind as "delete_block"].parse(raw);
  const startedAt = new Date(Date.now() - 1000).toISOString();
  const before = await readBefore(kind, raw, h.db);
  const cap = await captureBefore(h.db, kind, p);
  const result = await executeProgramAction(actor(), kind, p, TODAY);
  if (cap) await saveVersion(h.db, cap, kind, p, "summary", null, "admin-user");
  const v = await verifyAction(kind, raw, before, { userId: "admin-user", startedAt }, h.db);
  return { result, v };
}

describe("delete_block", () => {
  it("the card names the client and the block, says it's their current one, and what replaces it", async () => {
    const text = await describeProgramAction(h.db, "delete_block", { block_id: B2, replacement_block_id: B3 }, TODAY);
    expect(text).toContain(`Alex Lifter's "Block 2" (active block)`);
    expect(text).toContain(`"Block 3" starts today as their active block`);
    await expect(describeProgramAction(h.db, "delete_block", { block_id: B3, replacement_block_id: B2 }, TODAY)).rejects.toThrow(/replacement/);
  });

  it("deletes it, starts the replacement, reads it back, and undo puts the block back whole", async () => {
    const { result, v } = await runCard("delete_block", { block_id: B2, replacement_block_id: B3 });
    expect(result).toBe(`Deleted "Block 2". "Block 3" is now their active block.`);
    expect(h.started).toEqual([{ blockId: B3, startDate: TODAY, start: true }]);
    expect(v.verification.status).toBe("verified");
    expect(h.db.rows("pl_blocks").some((b: any) => b.id === B2)).toBe(false);
    const version = h.db.rows("pl_program_versions")[0];
    expect(version.kind).toBe("delete_block");
    await expect(restoreVersion({ supabase: h.db, userId: "admin-user" }, version.id)).resolves.toMatch(/back, with its weeks/);
    expect(h.db.rows("pl_blocks").some((b: any) => b.id === B2)).toBe(true);
    expect(h.db.rows("pl_exercise_rows")).toHaveLength(4);
  });

  it("archives one with logged training and says so", async () => {
    vi.spyOn(h.db, "rpc").mockImplementation((async (name: string, a: any) => (name === "pl_logged_ids" ? { data: a._ids.filter((x: string) => x === B2), error: null } : { data: null, error: null })) as any);
    const text = await describeProgramAction(h.db, "delete_block", { block_id: B2 }, TODAY);
    expect(text).toMatch(/logged workouts in it, so it isn't deleted/);
    expect(text).toMatch(/left without an active block/);
    const { result, v } = await runCard("delete_block", { block_id: B2 });
    expect(result).toMatch(/Archived "Block 2"/);
    expect(v.verification.status).toBe("verified");
    expect(h.db.rows("pl_exercise_rows")).toHaveLength(4);
  });
});

describe("edit_program_days", () => {
  it("removes every deadlift and changes loads across both weeks in one card, checked and undoable", async () => {
    const raw = {
      edits: [
        { day_id: D1, changes: [{ op: "remove", row_id: R(2) }, { op: "update", row_id: R(1), load: 135, load_unit: "kg" }] },
        { day_id: D2, changes: [{ op: "remove", row_id: R(4) }, { op: "update", row_id: R(3), load: 140, load_unit: "kg" }] },
      ],
    };
    const text = await describeProgramAction(h.db, "edit_program_days", CLEO_ACTION_PARAMS.edit_program_days.parse(raw), TODAY);
    expect(text).toMatch(/^2 workouts:/);
    expect(text.match(/- Remove /g)).toHaveLength(2);
    const { result, v } = await runCard("edit_program_days", raw);
    expect(result).toBe("Updated 2 workouts (4 changes).");
    expect(v.verification.status).toBe("verified");
    expect(h.db.rows("pl_exercise_rows").map((r: any) => r.exercise_id)).toEqual([SQ, SQ]);
    const version = h.db.rows("pl_program_versions")[0];
    await restoreVersion({ supabase: h.db, userId: "admin-user" }, version.id);
    expect(h.db.rows("pl_exercise_rows").filter((r: any) => r.exercise_id === DL)).toHaveLength(2);
  });

  it("refuses a card that reaches two clients' workouts", async () => {
    const { targetClientOf } = await import("@/lib/cleo-actions.server");
    h.db.rows("clients").push({ id: "c2" });
    h.db.rows("pl_blocks").push({ id: "bx", client_id: "c2", name: "X" });
    h.db.rows("pl_weeks").push({ id: "wx", block_id: "bx", week_index: 1 });
    h.db.rows("pl_days").push({ id: "dx", week_id: "wx", day_index: 1 });
    await expect(targetClientOf(h.db, "edit_program_days", { edits: [{ day_id: D1 }, { day_id: "dx" }] })).rejects.toThrow(/same client/);
    await expect(targetClientOf(h.db, "edit_program_days", { edits: [{ day_id: D1 }, { day_id: D2 }] })).resolves.toBe(C);
  });
});

describe("edit_block", () => {
  it("renames, moves and duplicates through the editor's own code, each read back", async () => {
    let r = await runCard("edit_block", { block_id: B2, op: "rename", name: "Block 2 — Strength" });
    expect(r.v.verification.status).toBe("verified");
    r = await runCard("edit_block", { block_id: B2, op: "move", position: 2 });
    expect(r.result).toBe("Moved to block 2 of 2.");
    expect(r.v.verification.status).toBe("verified");
    r = await runCard("edit_block", { block_id: B2, op: "duplicate" });
    expect(r.result).toMatch(/Duplicated as "Block 2 — Strength \(copy\)"/);
    expect(r.v.verification.status).toBe("verified");
    r = await runCard("edit_block", { block_id: B2, op: "add_weeks", weeks: 2 });
    expect(r.result).toBe("Now 4 weeks.");
    expect(r.v.verification.status).toBe("verified");
  });
});

describe("copy_week and moving an exercise (Dec 2026 builder overhaul)", () => {
  it("copies a week's workouts and exercises to a new week at the end, read back, and undo takes it off", async () => {
    const text = await describeProgramAction(h.db, "edit_block", { block_id: B2, op: "copy_week", week: 1 }, TODAY);
    expect(text).toContain("Copy week 1");
    expect(text).toContain("new week 3");
    const { result, v } = await runCard("edit_block", { block_id: B2, op: "copy_week", week: 1 });
    expect(result).toBe("Week 1 copied to week 3 (now 3 weeks).");
    expect(v.verification.status).toBe("verified");
    const w3 = h.db.rows("pl_weeks").find((w: any) => w.block_id === B2 && w.week_index === 3);
    const day = h.db.rows("pl_days").find((d: any) => d.week_id === w3.id);
    expect(day.title).toBe("Pull");
    expect(day.source_day_id).toBeNull();
    const rows = h.db.rows("pl_exercise_rows").filter((r: any) => r.day_id === day.id);
    expect(rows.map((r: any) => [r.exercise_id, r.load_kg])).toEqual([[SQ, 150], [DL, 200]]);
    // the week it came from is untouched
    expect(h.db.rows("pl_exercise_rows").filter((r: any) => r.day_id === D1)).toHaveLength(2);
    const version = h.db.rows("pl_program_versions").at(-1);
    await restoreVersion({ supabase: h.db, userId: "admin-user" }, version.id);
    expect(h.db.rows("pl_weeks").filter((w: any) => w.block_id === B2 && !w.deleted_at)).toHaveLength(2);
  });

  it("refuses a week that isn't in the block, and a copy_week card without a week", async () => {
    await expect(executeProgramAction(actor(), "edit_block", { block_id: B2, op: "copy_week", week: 9 }, TODAY)).rejects.toThrow(/Week 9 isn't in that block/);
    expect(CLEO_ACTION_PARAMS.edit_block.safeParse({ block_id: B2, op: "copy_week" }).success).toBe(false);
  });

  it("moves an exercise within a workout, says so on the card, and the read-back checks where it landed", async () => {
    const raw = { day_id: D1, scope: "this", changes: [{ op: "move", row_id: R(2), position: 0 }] };
    const text = await describeProgramAction(h.db, "edit_program_day", CLEO_ACTION_PARAMS.edit_program_day.parse(raw), TODAY);
    expect(text).toMatch(/- Move .+ to first/);
    const { v } = await runCard("edit_program_day", raw);
    const order = h.db.rows("pl_exercise_rows").filter((r: any) => r.day_id === D1).sort((a: any, b: any) => a.sort_order - b.sort_order).map((r: any) => r.id);
    expect(order).toEqual([R(2), R(1)]);
    expect(v.verification.status).toBe("verified");
    expect(v.changes.some((c: any) => c.label === "Order")).toBe(true);
    expect(CLEO_ACTION_PARAMS.edit_program_day.safeParse({ day_id: D1, changes: [{ op: "move", row_id: R(2) }] }).success).toBe(false);
  });
});
