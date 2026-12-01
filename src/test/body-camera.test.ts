import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dragCamera, zoomCamera, midpoint, cameraDistance, BODY_FOV, type CameraState } from "../lib/body3d/camera";

const cam: CameraState = { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 };
const v = { width: 320, height: 400 };
const center = { x: 160, y: 200 };
describe("body camera gestures", () => {
  it("rotates at fit and translates in both directions when zoomed", () => {
    expect(dragCamera(cam, 20, 10, v)).toMatchObject({ yaw: .24, panX: 0, panY: 0 });
    const enlarged = { ...cam, zoom: 2 };
    const p = dragCamera(enlarged, 20, 10, v);
    expect(p.yaw).toBe(0);
    expect(p.panX).toBeLessThan(0);
    expect(p.panY).toBeGreaterThan(0);
    expect(dragCamera(enlarged, 20, 0, v, "rotate").yaw).toBeCloseTo(.24);
    expect(dragCamera(cam, 20, 0, v, "auto", true).panX).toBeLessThan(0);
  });
  it("pans a moving pinch centroid without changing zoom", () => {
    const p = zoomCamera({ ...cam, zoom: 2 }, 1, center, midpoint({ x: 160, y: 180 }, { x: 200, y: 260 }), v);
    expect(p.zoom).toBe(2);
    expect(p.panX).toBeLessThan(0);
    expect(p.panY).toBeGreaterThan(0);
  });
  it("keeps an off-center pinch anchor in place while zooming", () => {
    const p = { x: 200, y: 160 };
    const next = zoomCamera(cam, 2, p, p, v);
    const scale = (z: number) => 2 * cameraDistance(z, v.width / v.height) * Math.tan(BODY_FOV / 2) / v.height;
    expect(next.zoom).toBe(2);
    expect(next.panX + (p.x - center.x) * scale(2)).toBeCloseTo((p.x - center.x) * scale(1));
    expect(next.panY - (p.y - center.y) * scale(2)).toBeCloseTo(-(p.y - center.y) * scale(1));
  });
  it("bounds extreme input and works on landscape and narrow screens", () => {
    expect(zoomCamera(cam, 100, center, center, v).zoom).toBe(3.2);
    expect(zoomCamera(cam, .01, center, center, v).zoom).toBe(1);
    for (const viewport of [{ width: 120, height: 600 }, { width: 900, height: 400 }]) {
      const p = dragCamera(cam, 1e4, -1e4, viewport, "pan");
      expect(p).toMatchObject({ panX: -.55, panY: -.95 });
    }
  });
  it("uses the same two-axis camera offset for drawing and hit testing, and owns both touch axes", () => {
    const renderer = readFileSync("src/lib/body3d/renderer.ts", "utf8");
    const viewer = readFileSync("src/components/analytics/muscle-map.tsx", "utf8");
    expect(renderer).toContain("this.cam.pitch, -this.cam.panX, -this.cam.panY");
    expect(renderer).toContain("const T = [-this.cam.panX, -this.cam.panY, -dist]");
    expect(viewer).toContain('data-gesture={preview ? undefined : "x y"}');
    expect(viewer).toContain("touch-none overscroll-contain");
    expect(viewer).toContain("g.pick = false");
    expect(viewer).toContain("if (!ptrs.current.has(e.pointerId)) return;");
  });
});
