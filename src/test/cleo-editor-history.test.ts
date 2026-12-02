import { describe, expect, it } from "vitest";
import { editorHistory } from "@/lib/program-ai/editor-history";
import { buildGeneratorIntel } from "@/lib/program-intel/intelligence";
import { homeGym, TODAY } from "./program-intel-scenarios";

describe("focused Cleo editor history", () => {
  const report = buildGeneratorIntel(homeGym()).history;
  it("keeps older measured exercise history without duplicating every raw workout", () => {
    const result = editorHistory(report, TODAY, [], 60_000);
    expect(result.text).toContain("measured exercise summary (all past records)");
    expect(result.selectedCount).toBeGreaterThan(0);
    expect(result.selectedCount).toBeLessThan(report.days.length);
    expect(result.text.length).toBeLessThan(60_000);
    expect(result.text).toContain("do not infer tolerance from missing details");
  });
  it("prioritizes an older symptom-associated workout", () => {
    const day = report.days.find(d => d.date && d.date < "2026-10-01" && d.date >= "2026-09-01" && d.status === "completed")!;
    expect(day).toBeDefined();
    const result = editorHistory(report, TODAY, [day.date!], 60_000);
    expect(result.text).toContain(`· ${day.date} · COMPLETED`);
  });
  it("uses only complete workout records within the available raw-log space", () => {
    const result = editorHistory(report, TODAY, [], 1);
    expect(result.selectedCount).toBe(0);
    expect(result.text).not.toContain("#### Day ");
    expect(result.text).toContain("measured exercise summary");
  });
});
