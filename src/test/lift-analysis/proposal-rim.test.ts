import { describe, expect, it } from "vitest";
import { proposalRim } from "@/lib/lift-analysis/detect";
import type { CircleTrack } from "@/lib/lift-analysis/find";
import { outerRim } from "@/lib/lift-analysis/rim-outer";

/** The face of a 23 px radius plate, and the visible pieces of a much larger concentric arc. */
function scene(plateY: number, arcY: number) {
  const w = 150;
  const h = 150;
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - 75;
      const disc = Math.hypot(dx, y - plateY);
      const arc = Math.hypot(dx, y - arcY);
      const angle = Math.atan2(y - arcY, dx) + Math.PI;
      const visible = ((angle * 4) / Math.PI) % 1 < 0.33;
      let value = arc > 32 && arc < 37 && visible ? 175 : 90;
      if (disc < 23) value = 42;
      if (disc > 17 && disc < 19) value = 65;
      if (disc < 4) value = 195;
      px[y * w + x] = value;
    }
  }
  return { w, h, px, t: plateY === 75 ? 0 : 1 };
}

const frame = scene(75, 75);
const seed = { frame, x: 75, y: 75, a: 23, b: 23, r: 23 };
const sight = { x: 75, a: 23, b: 23, r: 23, coverage: 0.95, rms: 0.2, strength: 100, n: 60 };
const track: CircleTrack = {
  hits: [
    { ...sight, fi: 0, t: 0, y: 75 },
    { ...sight, fi: 1, t: 1, y: 40 },
  ],
  r: 23,
  seen: 1,
  travelY: 1.52,
  travelX: 0,
  coverage: 0.95,
};

describe("automatic plate sizing in a cluttered rack", () => {
  it("drops a partial rack arc that only lines up at one bar height", () => {
    const broad = outerRim(frame, 75, 75, 23, { lo: 0.5, hi: 1.8 });
    expect(broad!.r).toBeGreaterThan(30);
    expect(proposalRim(seed, track, [frame, scene(40, 75)])!.r).toBeCloseTo(23, 0);
  });
  it("keeps a partially visible larger plate when both axes travel with the bar", () => {
    expect(proposalRim(seed, track, [frame, scene(40, 40)])!.r).toBeGreaterThan(30);
  });
});
