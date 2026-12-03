import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FILM_SETTINGS_KEY } from "@/lib/camera/film-settings";
import { readWorkoutCameraPreferences, saveWorkoutCameraPreferences } from "@/lib/camera/workout-camera-preferences";
import { levelAngle, guideRect } from "@/lib/media/capture";

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
}

describe("workout camera preferences", () => {
  it("starts with grid and level on without changing audio or quality defaults", () => {
    expect(readWorkoutCameraPreferences("new", memory(), true)).toMatchObject({
      settings: { grid: true, sound: false, quality: "1080p", fps: 30, facing: "environment" },
      level: true, torch: false, zoom: null, lensId: null,
    });
  });
  it("persists choices for one account without sharing them with another", () => {
    const store = memory();
    const prefs = readWorkoutCameraPreferences("first", store, true);
    saveWorkoutCameraPreferences("first", { ...prefs, settings: { ...prefs.settings, grid: false, sound: true, fps: 60 }, level: false, lensId: "rear-tele", zoom: 2, torch: true }, store);
    expect(readWorkoutCameraPreferences("first", store, true)).toMatchObject({ settings: { grid: false, sound: true, fps: 60 }, level: false, lensId: "rear-tele", zoom: 2, torch: true });
    expect(readWorkoutCameraPreferences("second", store, true)).toMatchObject({ settings: { grid: true, sound: false, fps: 30 }, level: true, lensId: null, zoom: null, torch: false });
  });
  it("preserves legacy choices once, without transferring them into another account", () => {
    const store = memory({ [FILM_SETTINGS_KEY]: JSON.stringify({ grid: false, audio: "sound", quality: "4k", fps: 60 }) });
    const prefs = readWorkoutCameraPreferences("owner", store, true);
    expect(prefs.settings).toMatchObject({ grid: false, sound: true, quality: "4k", fps: 60 });
    saveWorkoutCameraPreferences("owner", prefs, store);
    expect(readWorkoutCameraPreferences("new", store, true).settings.grid).toBe(true);
    expect(readWorkoutCameraPreferences("owner", store, true)).toEqual(prefs);
  });
  it("enables the grid for legacy settings with no saved grid value", () => {
    const store = memory({ [FILM_SETTINGS_KEY]: JSON.stringify({ audio: "music" }) });
    expect(readWorkoutCameraPreferences("owner", store, true).settings.grid).toBe(true);
  });
  it("does not report level when gravity readings are invalid or phone is flat", () => {
    expect(levelAngle(0, 0)).toBeNull();
    expect(levelAngle(NaN, 9.8)).toBeNull();
    expect(levelAngle(0, -9.8)).toBe(0);
    expect(levelAngle(9.8, 0)).toBe(0);
    expect(Math.abs(levelAngle(1, -9.8)!)).toBeGreaterThan(1.5);
  });
  it("uses explicit uncropped preview bounds shared by the framing guides", () => {
    expect(guideRect({ w: 400, h: 800 }, 16 / 9)).toEqual({ x: 0, y: 287.5, w: 400, h: 225 });
    const cam = readFileSync("src/components/camera/film-camera.tsx", "utf8");
    expect(guideRect({ w: 400, h: 800 }, 9 / 16)).toEqual({ x: 0, y: (800 - 400 * 16 / 9) / 2, w: 400, h: 400 * 16 / 9 });
    expect(guideRect({ w: 720, h: 1280 }, 9 / 16)).toEqual({ x: 0, y: 0, w: 720, h: 1280 });
    expect(cam).toContain('purpose ? "object-cover" : "object-contain"');
    expect(cam).toContain('explicitWorkoutPreview ? "object-fill"');
    expect(cam).toContain('width: workoutGuide.w, height: workoutGuide.h');
    expect(cam).toContain('onLoadedMetadata={syncPreview}');
    expect(cam).toContain('data-workout-camera-guides');
    expect(cam).toContain('pointer-events-none absolute');
    expect(cam).toContain('workoutLevel && !recording && <WorkoutCameraLevel');
    expect(cam).toContain('data-workout-camera-settings');
    expect(cam).toContain('data-workout-camera-menu');
  });
  it("refreshes the same live stream on foreground restoration without reopening a recording", () => {
    const cam = readFileSync("src/components/camera/film-camera.tsx", "utf8");
    expect(cam).toContain('document.addEventListener("visibilitychange", wake)');
    expect(cam).toContain('window.addEventListener("pageshow", wake)');
    expect(cam).toContain('if (v.srcObject !== stream) v.srcObject = stream');
    expect(cam).toContain('!recRef.current && !startingRef.current && statusRef.current !== "starting"');
    expect(cam).toContain('window.removeEventListener("pageshow", wake)');
    expect(cam).toContain('cancelAnimationFrame(frame)');
  });
});
