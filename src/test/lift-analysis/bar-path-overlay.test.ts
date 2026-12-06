import { describe, expect, it } from "vitest";
import { trackedPosition, trackedSpeed } from "@/components/lift-analysis/overlay-draw";
import type { LiftAnalysis } from "@/lib/lift-analysis/analyze";
import { barPathSegments } from "@/components/lift-analysis/bar-path-overlay";

const read = (ok: number[]) => ({
  frame: { w: 270, h: 480 },
  window: { start: 0.1, end: 0.9 },
  series: {
    t: ok.map((_, i) => i / 10),
    x: ok.map(() => 0.5),
    y: ok.map((_, i) => 0.3 + i * 0.02),
    v: ok.map(() => null),
    ok,
  },
});

describe("the bar path on a chat video", () => {
  it("is the set's own path in the frame's pixels, only inside the set", () => {
    const segs = barPathSegments(read([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]));
    expect(segs).toHaveLength(1);
    const pts = segs[0].split(" ");
    // 0.1 … 0.9 s: nine points
    expect(pts).toHaveLength(9);
    expect(pts[0]).toBe("135.0,153.6");
  });
  it("never draws through where the plate wasn't followed", () => {
    const segs = barPathSegments(read([1, 1, 1, 1, 0, 0, 1, 1, 1, 1, 1]));
    expect(segs).toHaveLength(2);
  });
  it("keeps a tracking break even when downsampling skips the missing frame", () => {
    expect(barPathSegments(read([1, 1, 1, 1, 0, 1, 1, 1, 1, 1]), 4)).toHaveLength(2);
  });
  it("keeps the marker on the presented image and hides it across a gap", () => {
    const a = { ...read([1, 1, 0, 1]), fps: 10 } as LiftAnalysis;
    expect(trackedPosition(a, 0.0999)).toEqual([0.5, 0.32]);
    expect(trackedPosition(a, 0.25)).toBeNull();
    expect(trackedPosition(a, 0.7)).toBeNull();
  });
  it("shows only the speed measured for the visible frame, including at a tracking gap", () => {
    const a = { ...read([1, 1, 0, 1]), fps: 10 } as LiftAnalysis;
    a.series.v = [0.1, null, null, 0.8];
    expect(trackedSpeed(a, 0.07)).toBe(0.1);
    expect(trackedSpeed(a, 0.16)).toBeNull();
    expect(trackedSpeed(a, 0.28)).toBeNull();
    expect(trackedSpeed(a, 0.3)).toBe(0.8);
    expect(trackedSpeed(a, 1)).toBeNull();
  });
  it("draws nothing when nothing was followed", () => {
    expect(barPathSegments(read([0, 0, 0, 0, 0]))).toHaveLength(0);
  });
});
