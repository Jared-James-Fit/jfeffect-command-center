import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { containCameraPinch } from "@/lib/camera/camera-pinch";

function touch(type: string, count: number) {
  const event = new Event(type, { cancelable: true });
  Object.defineProperty(event, "touches", { value: { length: count } });
  return event;
}

describe("camera pinch isolation", () => {
  it("cancels only multitouch on the camera, regardless of lens zoom support, and releases the page on close", () => {
    const doc = new EventTarget();
    const root = Object.assign(new EventTarget(), { ownerDocument: doc });
    const release = containCameraPinch(root as unknown as HTMLElement);
    for (const type of ["touchstart", "touchmove"]) {
      const single = touch(type, 1);
      root.dispatchEvent(single);
      expect(single.defaultPrevented).toBe(false);
      const pinch = touch(type, 2);
      root.dispatchEvent(pinch);
      expect(pinch.defaultPrevented).toBe(true);
    }
    const outside = touch("touchmove", 2);
    doc.dispatchEvent(outside);
    expect(outside.defaultPrevented).toBe(false);
    for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
      const event = new Event(type, { cancelable: true });
      doc.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    release();
    for (const type of ["touchstart", "touchmove"]) {
      const event = touch(type, 2);
      root.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
      const event = new Event(type, { cancelable: true });
      doc.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
  });
  it("wires isolation to the shared film camera without replacing camera zoom", () => {
    const camera = readFileSync("src/components/camera/film-camera.tsx", "utf8");
    expect(camera).toContain('style={{ touchAction: "pan-x pan-y" }}');
    expect(camera).toContain("containCameraPinch(root)");
    expect(camera).toContain("release?.()");
    expect(camera).toContain("onTouchCancel=");
    expect(camera).toContain("applyZoom(clampZoom(");
    expect(camera).toContain("cancelAnimationFrame(zoomFrame.current)");
  });
});
