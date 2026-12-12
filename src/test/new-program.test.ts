import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  clampBlock, dayTitles, defaultStructure, generatorInstruction, modeForStyle, scaffoldPayload, specRanges, suggestSplit,
  DEFAULT_PL,
} from "@/lib/programs/new-program";
import { blockWeekRanges, weekRangeLabel, normalizeTemplatePayload, getActiveTemplateBlocks } from "@/lib/pl-template-blocks";
import { BUILT_IN_BLOCK_TYPES, blockTypeFamily, findBlockType } from "@/lib/block-types";

describe("new program: structure", () => {
  it("defaults to powerlifting and suggests a structure per style", () => {
    expect(defaultStructure("powerlifting").map((b) => b.type)).toEqual(["Volume", "Strength", "Peak"]);
    expect(defaultStructure("bodybuilding", 5).every((b) => b.days === 5)).toBe(true);
    expect(modeForStyle("powerlifting")).toBe("powerlifting");
    expect(modeForStyle("hybrid")).toBe("bodybuilding");
    expect(modeForStyle("lifestyle")).toBe("general");
  });

  it("each block keeps its own weeks and days, and ranges run across the program", () => {
    const blocks = [{ type: "Introduction", weeks: 2, days: 3 }, { type: "Hypertrophy", weeks: 5, days: 5 }, { type: "Deload", weeks: 1, days: 3 }];
    expect(specRanges(blocks)).toEqual(["Weeks 1–2", "Weeks 3–7", "Week 8"]);
    const s = scaffoldPayload(blocks);
    expect(s.template_type).toBe("full_prep");
    expect(s.weeks).toBe(8);
    expect(s.days).toBe(5);
    const v2 = normalizeTemplatePayload(s.payload, { templateType: "full_prep", templateId: "t" });
    const active = getActiveTemplateBlocks(v2);
    expect(active.map((b) => b.name)).toEqual(["Introduction", "Hypertrophy", "Deload"]);
    expect(active.map((b) => b.weeks.length)).toEqual([2, 5, 1]);
    expect(active.map((b) => (b.weeks[0] as any).days.length)).toEqual([3, 5, 3]);
    expect(active.map((b) => b.block_type)).toEqual(["introduction", "hypertrophy", "deload"]);
    expect(blockWeekRanges(active).ranges.map(weekRangeLabel)).toEqual(["Weeks 1–2", "Weeks 3–7", "Week 8"]);
  });

  it("numbers repeated types and keeps a blank start a single block", () => {
    const s = scaffoldPayload([{ type: "Hypertrophy", weeks: 4, days: 4 }, { type: "Hypertrophy", weeks: 4, days: 4 }]);
    expect(s.payload.blocks_data.map((b: any) => b.name)).toEqual(["Hypertrophy 1", "Hypertrophy 2"]);
    const blank = scaffoldPayload([{ type: "Custom", weeks: 6, days: 3 }]);
    expect(blank.template_type).toBe("block");
    expect(blank.payload.weeks_data).toHaveLength(6);
  });

  it("clamps silly values", () => {
    expect(clampBlock({ type: "", weeks: 99, days: 0 })).toEqual({ type: "Custom", weeks: 16, days: 1 });
  });

  it("splits name the days", () => {
    expect(suggestSplit(3)).toBe("full_body");
    expect(suggestSplit(4)).toBe("upper_lower");
    expect(suggestSplit(6)).toBe("ppl");
    expect(dayTitles(4, "upper_lower")).toEqual(["Upper 1", "Lower 1", "Upper 2", "Lower 2"]);
    expect(dayTitles(6, "ppl")).toEqual(["Push 1", "Pull 1", "Legs 1", "Push 2", "Pull 2", "Legs 2"]);
    expect(dayTitles(2, null)).toEqual(["Day 1", "Day 2"]);
  });
});

describe("new program: generator instruction", () => {
  const blocks = defaultStructure("powerlifting");
  it("powerlifting: frequencies, exposures, accessories and progression from the coach's choices", () => {
    const t = generatorInstruction({ mode: "powerlifting", blocks, pl: { ...DEFAULT_PL, squat: 3, exposures: "primary_secondary_tertiary", progression: "percent" } });
    expect(t).toContain("squat 3×, bench 3×, deadlift 2×");
    expect(t).toContain("tertiary (far variation)");
    expect(t).toContain("percentage-based loading");
    expect(t).toContain("Block 1 Volume: 4 weeks, 4 days a week");
    expect(t).toMatch(/never invented starting weights/);
  });
  it("bodybuilding: split, priorities and locked exercises; custom words last", () => {
    const t = generatorInstruction({ mode: "bodybuilding", blocks, bb: { split: "ppl", priorities: ["Back", "Glutes"], locked: "Hack Squat" }, custom: "No barbell bench" });
    expect(t).toContain("Push / Pull / Legs split");
    expect(t).toContain("Priority muscles (more weekly sets and earlier in the session): Back, Glutes.");
    expect(t).toContain("build around them: Hack Squat.");
    expect(t.trim().endsWith("Coach's instructions: No barbell bench")).toBe(true);
  });
  it("stays inside Edit with AI's limit", () => {
    expect(generatorInstruction({ mode: "general", blocks, general: { goals: "x".repeat(5000), experience: "beginner", equipment: "", limitations: "" } }).length).toBeLessThanOrEqual(3900);
  });
});

describe("block types", () => {
  it("has the coach's list: Introduction, Foundation, Volume … Maintenance, Custom", () => {
    const names = BUILT_IN_BLOCK_TYPES.map((t) => t.name);
    for (const n of ["Introduction", "Foundation", "Volume", "Hypertrophy", "Strength", "Taper", "Deload", "Maintenance", "Custom"]) expect(names).toContain(n);
  });
  it("new types read like the type they're based on", () => {
    expect(blockTypeFamily(findBlockType("volume"))).toBe("accumulation");
    expect(blockTypeFamily(findBlockType("introduction"))).toBe("general_prep");
    expect(blockTypeFamily(findBlockType("maintenance"))).toBe("general_prep");
    expect(blockTypeFamily(findBlockType("strength"))).toBe("strength");
  });
});

describe("builder wiring", () => {
  it("the library's New program is the three-start dialog", () => {
    const lib = readFileSync("src/route-pages/_authenticated/admin/program-library.tsx", "utf8");
    expect(lib).toContain('import { NewProgramDialog } from "@/components/programs/new-program-dialog";');
    expect(lib).not.toContain("function NewProgramDialog(");
  });
  it("the quick generator saves a hidden draft and never schedules or shows it", () => {
    const fn = readFileSync("src/lib/coach-builder/coach-builder.functions.ts", "utf8");
    expect(fn).not.toContain('client_visible: true, status: "Active"');
    expect(fn).toContain('status: "ready"');
    expect(fn).not.toContain("realignClientToCommittedDays");
  });
  it("the builder offers back changes that didn't save", () => {
    const ed = readFileSync("src/route-pages/_authenticated/admin/program-library_.$templateId.tsx", "utf8");
    expect(ed).toContain("data-draft-recovery");
    expect(ed).toContain("readLocalDraft<any>(draftKey)");
    expect(ed).toContain("data-block-week-range");
  });
});
