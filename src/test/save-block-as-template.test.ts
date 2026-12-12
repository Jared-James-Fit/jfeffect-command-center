/**
 * Builder overhaul, section 3 (Dec 2026): a block saved as its own library
 * program (from a library program or a client's block), and Regenerate asks
 * scoped to a workout, week or block.
 */
import { describe, expect, it } from "vitest";
import { clientBlockAsTemplateBlock, daysPerWeek, singleBlockTemplate, styleForBlockType } from "@/lib/programs/save-as-template";
import { normalizeTemplatePayload, getActiveTemplateBlocks } from "@/lib/pl-template-blocks";
import { REGENERATE, quickActionsFor } from "@/components/program-ai/cleo-dock";
import { askLabel } from "@/components/program-ai/edit-with-ai";
import { readFileSync } from "node:fs";

const libraryBlock = {
  id: "b-1", name: "Strength", phase: "Strength", notes: "Heavy triples", order_index: 2, archived: false, archived_at: null, deleted_at: null,
  estimated_minutes: 75, training_focus: "Squat", block_type: "strength", source_template_block_id: "older",
  weeks: [
    { week_index: 1, days: [{ day_index: 1, title: "Squat", rows: [{ exercise_id: "sq", sets: 3, reps_text: "3" }] }, { day_index: 2, title: "Bench", rows: [] }] },
    { week_index: 2, days: [{ day_index: 1, title: "Squat", rows: [{ exercise_id: "sq", sets: 3, reps_text: "2" }] }] },
  ],
};

describe("singleBlockTemplate", () => {
  it("makes a one-block program the editor opens, with fresh ids and no link back to where it came from", () => {
    const t = singleBlockTemplate(libraryBlock as any, "  Strength 4 wk  ");
    expect(t).toMatchObject({ name: "Strength 4 wk", weeks: 2, days_per_week: 2, training_focus: "Squat" });
    const v2 = normalizeTemplatePayload(t.payload, { templateType: "block" });
    const blocks = getActiveTemplateBlocks(v2);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].id).not.toBe("b-1");
    expect(blocks[0].name).toBe("Strength 4 wk");
    expect(blocks[0].block_type).toBe("strength");
    expect(blocks[0].source_template_block_id ?? null).toBeNull();
    expect(blocks[0].weeks[1].days[0].rows[0].reps_text).toBe("2");
    // a deep copy: editing the new one never reaches the original
    blocks[0].weeks[0].days[0].rows[0].sets = 9;
    expect(libraryBlock.weeks[0].days[0].rows[0].sets).toBe(3);
  });

  it("keeps the block's own name when none is given, and counts days a week as the busiest week", () => {
    expect(singleBlockTemplate(libraryBlock as any).name).toBe("Strength");
    expect(daysPerWeek([{ days: [1, 2, 3] }, { days: [1] }])).toBe(3);
    expect(daysPerWeek([])).toBeNull();
  });
});

describe("clientBlockAsTemplateBlock", () => {
  const tree = {
    block: { name: "Ariana Block 2", coach_notes: "Watch the left knee", training_focus: "Hypertrophy", block_type: "hypertrophy", est_minutes_per_workout: 60, start_date: "2026-12-01", client_id: "c-1" },
    weeks: [
      { id: "w2", week_index: 2, notes: null },
      { id: "w1", week_index: 1, notes: "Intro" },
      { id: "wx", week_index: 3, deleted_at: "2026-12-02" },
    ],
    days: [
      { id: "d1", week_id: "w1", day_index: 1, title: "Lower", is_optional: false, scheduled_date: "2026-12-01" },
      { id: "d2", week_id: "w2", day_index: 1, title: "Lower" },
      { id: "dh", week_id: "w1", day_index: 9, title: "Home backup", at_home_backup_session_key: "x" },
    ],
    rows: [
      { id: "r2", day_id: "d1", sort_order: 1, exercise_id: "rdl", sets: 3, reps_text: "8", exercises: { name: "RDL" }, created_at: "x" },
      { id: "r1", day_id: "d1", sort_order: 0, exercise_id: "sq", sets: 4, reps_text: "6", rpe: 7, load_kg: 100, load_unit: "kg" },
    ],
  };

  it("keeps the prescriptions, in order, and leaves out deleted weeks, home backups, dates, ids and joins", () => {
    const b = clientBlockAsTemplateBlock(tree);
    expect(b.weeks.map((w: any) => w.week_index)).toEqual([1, 2]);
    expect(b.weeks[0].notes).toBe("Intro");
    expect(b.weeks[0].days).toHaveLength(1);
    const rows = b.weeks[0].days[0].rows;
    expect(rows.map((r: any) => r.exercise_id)).toEqual(["sq", "rdl"]);
    expect(rows[0]).toEqual({ sort_order: 0, exercise_id: "sq", sets: 4, reps_text: "6", rpe: 7, load_kg: 100, load_unit: "kg" });
    expect(JSON.stringify(b)).not.toMatch(/"id":"r1"|scheduled_date|exercises|c-1|2026-12-01/);
    expect(b.block_type).toBe("hypertrophy");
  });

  it("saves as a one-block program styled by its type", () => {
    const t = singleBlockTemplate(clientBlockAsTemplateBlock(tree), "Hypertrophy 2 wk");
    expect(t.weeks).toBe(2);
    expect(styleForBlockType("hypertrophy")).toBe("bodybuilding");
    expect(styleForBlockType("peak")).toBe("powerlifting");
    expect(styleForBlockType(null)).toBe("powerlifting");
  });

  it("is on both editors' menus", () => {
    expect(readFileSync("src/routes/_authenticated/admin/blocks.$blockId.tsx", "utf8")).toContain("data-save-block-as-template");
    expect(readFileSync("src/route-pages/_authenticated/admin/program-library_.$templateId.tsx", "utf8")).toContain("data-save-block-as-template");
  });
});

describe("Regenerate a section", () => {
  it("is the first ask for a workout, a week and a block, never the whole program", () => {
    expect(quickActionsFor("day", "client")[0]).toBe(REGENERATE.day);
    expect(quickActionsFor("week", "template")[0]).toBe(REGENERATE.week);
    expect(quickActionsFor("block", "client")[0]).toBe(REGENERATE.block);
    expect(quickActionsFor("program", "client")).not.toContain(REGENERATE.block);
  });

  it("shows a short chip and puts the whole ask in the box", () => {
    expect(askLabel(REGENERATE.week)).toBe("Regenerate this week");
    expect(askLabel("Review this workout")).toBe("Review this workout");
  });
});
