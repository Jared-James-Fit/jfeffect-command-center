import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A coach's Save failed with `null value in column "manual_override" of relation
// "pl_exercise_rows"` when a row had never set it (pasted, copied or AI-added):
// the block editor writes every ROW_FIELDS key, null when missing.
describe("block editor save never sends null for NOT NULL row columns", () => {
  const src = readFileSync("src/routes/_authenticated/admin/blocks.$blockId.tsx", "utf8");
  const save = src.slice(src.indexOf("const desired: any = { sort_order: k };"));

  it("defaults each NOT NULL column it writes before insert or update", () => {
    const head = save.slice(0, save.indexOf("if (cr._dbId)"));
    expect(head).toContain('if (!desired.time_profile) desired.time_profile = "accessory_compound";');
    expect(head).toContain("if (desired.manual_override == null) desired.manual_override = false;");
    expect(head).toContain('if (!desired.measurement_type) desired.measurement_type = "reps";');
    expect(head).toContain('if (!desired.tracking_type) desired.tracking_type = "reps_weight";');
  });
});
