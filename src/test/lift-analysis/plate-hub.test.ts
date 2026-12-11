import { describe, expect, it } from "vitest";
import { hasPlateHub } from "@/lib/lift-analysis/plate-hub";

const plate = { x: 50, y: 52, a: 19, b: 30 };
function render(kind: "plate" | "head" | "spot", inverted = false) {
  const w = 100;
  const h = 104;
  const px = Uint8Array.from({ length: w * h }, (_, i) => {
    const u = ((i % w) - plate.x) / plate.a;
    const v = (Math.floor(i / w) - plate.y) / plate.b;
    const r = Math.hypot(u, v);
    let tone = 145;
    if (r <= 1 && kind !== "spot") tone = 60;
    if (r < 0.2 && kind !== "head") tone = 195;
    if (kind === "head" && v < -0.16 && r <= 1) tone = 30;
    if (kind === "head" && Math.hypot(u + 0.35, v + 0.1) < 0.14) tone = 205;
    return inverted ? 255 - tone : tone;
  });
  return { w, h, px };
}

describe("evidence of a sleeve inside a plate face", () => {
  it("identifies a projected hub and disc with either contrast polarity", () => {
    for (const inverted of [false, true]) {
      expect(hasPlateHub(render("plate", inverted), plate)).toBe(true);
      expect(hasPlateHub(render("plate", inverted), { ...plate, x: 51.5, y: 54 })).toBe(true);
    }
  });
  it("rejects a moving silhouette with a highlight and an isolated sleeve-sized spot", () => {
    expect(hasPlateHub(render("head"), plate)).toBe(false);
    expect(hasPlateHub(render("spot"), plate)).toBe(false);
    expect(hasPlateHub(render("plate"), { ...plate, x: -15 })).toBe(false);
  });
});
