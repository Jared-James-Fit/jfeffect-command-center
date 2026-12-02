/**
 * The any-angle estimate's set speed (estimateSetMean, pure): tracking counted
 * over the set, not the walk to the bar and back, and one hidden rep left out
 * of a set of 4+ with a wider margin. Dwayne Gordon's 6-rep front-on squat
 * (Nov 25 2026) found all 6 reps at a steady depth with 5 speeds read, and was
 * refused for the walk-out it wasn't followed through and the rep a plate hid.
 */
import { describe, expect, it } from "vitest";
import type { LiftAnalysis } from "@/lib/lift-analysis/analyze";
import { estimateSetMean, plainlyTheSet } from "@/lib/lift-analysis/estimate";
import { movementOf } from "@/lib/lift-analysis/exercise";

const squat = movementOf("Competition Squat")!;

function rep(n: number, start: number, mcv: number | null) {
  return {
    n,
    complete: true,
    dir: "lower_first",
    ecc: { start, end: start + 1.4 },
    con: { start: start + 1.5, end: start + 2.7 },
    mcv: mcv == null ? { v: null, u: null, tier: "unavailable", why: "plate_hidden" } : { v: mcv, u: mcv * 0.09, tier: "estimated" },
    peak: { v: null, u: null, tier: "unavailable", at: null },
    bottom: 0,
    top: 590 + (n % 2) * 15,
  };
}

/** A clip of `secs` followed only between `seenFrom` and `seenTo`, with reps from 13 s. */
function analysis(speeds: (number | null)[], opts: { seenFrom?: number; seenTo?: number; secs?: number } = {}) {
  const secs = opts.secs ?? 54;
  const t: number[] = [];
  const ok: number[] = [];
  for (let x = 0; x <= secs; x += 1 / 30) {
    t.push(x);
    ok.push(x >= (opts.seenFrom ?? 12.5) && x <= (opts.seenTo ?? 48) ? 1 : 0);
  }
  return {
    engine: "bar-path/8f",
    units: "mm",
    fps: 30,
    frame: { w: 270, h: 480 },
    window: { start: 0, end: secs },
    plate: { view: "front", ratio: 0.4, confirmed: false },
    calibration: { ok: true, relErr: 0.042 },
    reps: speeds.map((v, i) => rep(i + 1, 13 + i * 5, v)),
    quality: { tracked: ok.reduce((s, x) => s + x, 0) / ok.length, notes: [] },
    series: { t, x: t.map(() => 0.5), y: t.map(() => 0.5), v: t.map(() => null), ok },
    track: { lost: [] },
    movement: squat,
    velocity: { accepted: false, value: null, reps: speeds.length, perRep: speeds, reasons: [] },
  } as unknown as LiftAnalysis;
}

describe("estimateSetMean", () => {
  it("counts tracking inside the set, not the walk to the bar and back", () => {
    const a = analysis([0.52, 0.5, 0.52, 0.47, 0.42, 0.46]);
    expect(a.quality.tracked).toBeLessThan(0.7); // the whole clip
    const s = estimateSetMean(a, squat)!;
    expect(s).not.toBeNull();
    expect(s.value).toBeCloseTo(0.482, 3);
    expect(s.tier).toBe("estimated");
    expect(s.repsLeftOut).toBe(0);
  });

  it("leaves one hidden rep out of a set of 4+, with a wider margin", () => {
    const all = estimateSetMean(analysis([0.52, 0.5, 0.52, 0.47, 0.42, 0.46]), squat)!;
    const one = estimateSetMean(analysis([0.52, 0.5, 0.52, null, 0.42, 0.46]), squat)!;
    expect(one.repsLeftOut).toBe(1);
    expect(one.value).toBeCloseTo((0.52 + 0.5 + 0.52 + 0.42 + 0.46) / 5, 3);
    expect(one.uncertainty).toBeGreaterThan(all.uncertainty * 0.99);
    expect(plainlyTheSet(analysis([0.52, 0.5, 0.52, null, 0.42, 0.46]), squat, 6)).toEqual([]);
  });

  it("never leaves out two reps, or one from a short set", () => {
    expect(estimateSetMean(analysis([0.52, null, 0.52, null, 0.42, 0.46]), squat)).toBeNull();
    expect(estimateSetMean(analysis([0.52, null, 0.48]), squat)).toBeNull();
  });

  it("still needs the set itself followed", () => {
    // followed only through the first two reps
    expect(estimateSetMean(analysis([0.52, 0.5, 0.52, 0.47], { seenTo: 22 }), squat)).toBeNull();
    // a gap inside the set longer than a rep takes
    const a = analysis([0.52, 0.5, 0.52, 0.47]);
    a.track!.lost = [{ start: 20, end: 24 }];
    expect(estimateSetMean(a, squat)).toBeNull();
  });

  it("keeps the reps logged as the identity check", () => {
    expect(plainlyTheSet(analysis([0.52, 0.5, 0.52, 0.47, 0.42, 0.46]), squat, 3)).toContain("reps_differ");
  });
});
