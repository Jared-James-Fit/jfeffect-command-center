import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe("automatic workout camera level", () => {
  it("requests motion synchronously at first opening, coalesces simultaneous requests and remembers a grant", async () => {
    const requestPermission = vi.fn().mockResolvedValue("granted");
    vi.stubGlobal("DeviceMotionEvent", { requestPermission });
    const { primeWorkoutLevel, requestWorkoutLevelPermission } = await import("@/lib/camera/workout-level-permission");
    primeWorkoutLevel("new");
    expect(requestPermission).toHaveBeenCalledTimes(1);
    await requestWorkoutLevelPermission();
    primeWorkoutLevel("new");
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it("honors explicitly disabled level preferences", async () => {
    const requestPermission = vi.fn().mockResolvedValue("granted");
    vi.stubGlobal("DeviceMotionEvent", { requestPermission });
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === "jf-workout-camera-v1:athlete" ? JSON.stringify({ level: false }) : null });
    const { primeWorkoutLevel } = await import("@/lib/camera/workout-level-permission");
    primeWorkoutLevel("athlete");
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("does not nag after denial; explicit retry remains available", async () => {
    const requestPermission = vi.fn().mockResolvedValueOnce("denied").mockResolvedValueOnce("granted");
    vi.stubGlobal("DeviceMotionEvent", { requestPermission });
    const { requestWorkoutLevelPermission } = await import("@/lib/camera/workout-level-permission");
    expect(await requestWorkoutLevelPermission()).toBe("denied");
    expect(await requestWorkoutLevelPermission()).toBe("denied");
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(await requestWorkoutLevelPermission(true)).toBe("granted");
  });

  it("does not cache a missing gesture as a denial, and recovers on the next activation", async () => {
    const requestPermission = vi.fn().mockResolvedValue("granted");
    vi.stubGlobal("DeviceMotionEvent", { requestPermission });
    const activation = { isActive: false };
    vi.stubGlobal("navigator", { userActivation: activation });
    const { requestWorkoutLevelPermission } = await import("@/lib/camera/workout-level-permission");
    expect(await requestWorkoutLevelPermission()).toBe("unavailable");
    expect(requestPermission).not.toHaveBeenCalled();
    activation.isActive = true;
    expect(await requestWorkoutLevelPermission()).toBe("granted");
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it("does not require motion permission on unsupported browsers", async () => {
    vi.stubGlobal("DeviceMotionEvent", undefined);
    const { requestWorkoutLevelPermission } = await import("@/lib/camera/workout-level-permission");
    expect(requestWorkoutLevelPermission()).toBeNull();
  });

  it("primes motion before lazy camera loading", () => {
    const cell = readFileSync("src/components/workout-day/set-video-cell.tsx", "utf8");
    expect(cell).toContain("primeWorkoutLevel(user?.id);\n    primeCamera();");
    const level = readFileSync("src/components/camera/workout-camera-level.tsx", "utf8");
    expect(level).toContain("if (!reading) return null;");
  });
});
