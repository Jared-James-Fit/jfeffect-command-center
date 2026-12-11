import { describe, expect, it } from "vitest";
import { hasBarShaft } from "@/lib/lift-analysis/shaft";

const plate = { x: 50, y: 50, a: 12, b: 25 };

function image(sample: (x: number, y: number) => number) {
  const w = 110, h = 100;
  return { w, h, px: Uint8Array.from({ length: w * h }, (_, i) => sample(i % w, Math.floor(i / w))) };
}

describe("shaft support for a candidate plate", () => {
  it.each([35, 215])("finds a narrow slanted shaft at brightness %i", (brightness) => {
    const f = image((x, y) =>
      x >= plate.x + plate.a && Math.abs(y - (plate.y + (x - plate.x) * 0.16)) <= 2 ? brightness : 120);
    expect(hasBarShaft(f, plate)).toBe(true);
  });
  it("rejects a single long edge passing through the target", () => {
    const f = image((x, y) => y > plate.y + (x - plate.x) * 0.1 ? 40 : 135);
    expect(hasBarShaft(f, plate)).toBe(false);
  });
});
