import { describe, expect, it } from "vitest";
import type { LiftAnalysis } from "@/lib/lift-analysis/analyze";
import type { StoredAnalysis } from "@/lib/lift-analysis/queries";
import { automaticTarget, needsTargetReview } from "@/lib/lift-analysis/target-review";

const automatic = {
  engine: "bar-path/8g",
  plate: { source: "auto", confirmed: false },
  track: { keys: [{ source: "auto" }] },
  velocity: { accepted: false },
} as LiftAnalysis;
const row = { set_video_id: "video", source: "auto", result: automatic } as StoredAnalysis;

describe("rechecking a video's bar target", () => {
  it("redetects an unedited automatic target even on the current engine", () => {
    expect(automaticTarget({ ...automatic, engine: "bar-path/11" })).toBe(true);
    expect(automaticTarget({ ...automatic, exclude: [2] })).toBe(false);
    const corrected = { ...automatic, track: { keys: [{ source: "correction" }] } } as LiftAnalysis;
    expect(automaticTarget(corrected)).toBe(false);
  });
  it("opens an unreviewed old estimator path for fresh detection", () => {
    expect(needsTargetReview(row)).toBe(true);
    expect(needsTargetReview({ ...row, result: { ...automatic, engine: "bar-path/10" } })).toBe(
      false,
    );
  });
  it("preserves human choices, calibrated plates and accepted velocities", () => {
    for (const patch of [
      { reviewed: true },
      { excluded: true },
      { velocity_accepted: true },
      { source: "tap" as const },
    ])
      expect(needsTargetReview({ ...row, ...patch })).toBe(false);
    expect(needsTargetReview(row, { velocity_set_video_id: "video" })).toBe(false);
    expect(needsTargetReview(row, { velocity_selected_video_id: "video" })).toBe(false);
    expect(needsTargetReview(row, { velocity_excluded: true })).toBe(false);
    expect(needsTargetReview({ ...row, result: { ...automatic, exclude: [1] } })).toBe(false);
    expect(
      needsTargetReview({
        ...row,
        result: { ...automatic, plate: { ...automatic.plate, confirmed: true } },
      }),
    ).toBe(false);
  });
});
