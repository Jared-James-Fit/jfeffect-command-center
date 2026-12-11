import { describe, expect, it } from "vitest";
import type { LiftAnalysis } from "@/lib/lift-analysis/analyze";
import { completePathAwaitingDiameter, isLegacyAutomaticEstimate, workerResultOverride } from "@/lib/lift-analysis/worker-result";

function fullSet(engine = "bar-path/9"): LiftAnalysis {
  return {
    engine, units: "px", calibration: { why: "plate_size_unknown" },
    plate: { source: "auto", confirmed: false, r: 53, x: 139, y: 394 },
    quality: { tracked: 1, notes: ["not_calibrated", "low_fps"] },
    reps: Array.from({ length: 4 }, () => ({ complete: true, coverage: 1 })),
    track: { keys: [{ source: "auto" }], reread: { size: { frames: 8, a: 52, b: 54, faint: false } } },
  } as LiftAnalysis;
}

describe("keeping the plate across worker and app releases", () => {
  const plate = fullSet();
  const head = { ...fullSet("bar-path/8g"), quality: { tracked: 0.85, notes: ["tracking_gaps"] } };

  it("keeps the fully tracked four-rep plate even if a different target also moved four times", () => {
    for (const incoming of [head, { ...head, velocity: { accepted: true } }, { status: "failed" }, null]) {
      const choice = workerResultOverride(plate, incoming, 4);
      expect(choice?.result).toBe(plate);
      expect(choice?.outcome).toBe("needs_calibration");
    }
  });

  it("requests one tap when a legacy estimator offers the only candidate", () => {
    expect(workerResultOverride(null, head, 4)).toMatchObject({ result: { status: "needs_tap", suggestions: [] } });
    expect(isLegacyAutomaticEstimate({ ...head, plate: { source: "tap" } })).toBe(false);
    expect(workerResultOverride(null, fullSet("bar-path/11g"), 4)).toBeNull();
    expect(workerResultOverride(null, plate, 4)).toBeNull();
  });

  it("leaves room to improve incomplete, unmeasured or mismatched primary paths", () => {
    expect(completePathAwaitingDiameter(plate, null)).toBe(false);
    expect(completePathAwaitingDiameter(plate, 3)).toBe(false);
    const partial = fullSet();
    partial.reps[1].complete = false;
    expect(completePathAwaitingDiameter(partial, 4)).toBe(false);
    const weak = fullSet();
    weak.track!.reread!.size!.faint = true;
    expect(completePathAwaitingDiameter(weak, 4)).toBe(false);
    expect(completePathAwaitingDiameter(fullSet("bar-path/11g"), 4)).toBe(false);
    const gap = fullSet();
    gap.quality.notes.push("rep_boundary_hidden");
    expect(completePathAwaitingDiameter(gap, 4)).toBe(false);
  });

  it("preserves a physical diameter, chosen target, correction key or excluded rep", () => {
    for (const previous of [fullSet(), fullSet(), fullSet(), fullSet()].map((read, i) => {
      if (i === 0) read.plate.confirmed = true;
      if (i === 1) read.plate.source = "tap";
      if (i === 2) read.track!.keys[0].source = "correction";
      if (i === 3) read.exclude = [1.4];
      return read;
    })) {
      expect(workerResultOverride(previous, head, 5)?.result).toBe(previous);
    }
  });
});
