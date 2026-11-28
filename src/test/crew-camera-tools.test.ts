import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readWorkoutCameraPreferences, saveCameraTools, saveWorkoutCameraPreferences } from "@/lib/camera/workout-camera-preferences";
const read = (p: string) => readFileSync(p, "utf8");
function memory() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}
describe("Crew camera precision tools", () => {
  it("shares grid, level and sound only, preserving capture settings and account isolation", () => {
    const store = memory();
    const original = readWorkoutCameraPreferences("one", store, true);
    saveWorkoutCameraPreferences("one", { ...original, settings: { ...original.settings, quality: "4k", fps: 60, facing: "user" }, lensId: "tele", zoom: 2, torch: true }, store);
    saveCameraTools("one", { grid: false, level: false, sound: true }, store);
    expect(readWorkoutCameraPreferences("one", store, true)).toMatchObject({ settings: { grid: false, sound: true, quality: "4k", fps: 60, facing: "user" }, level: false, lensId: "tele", zoom: 2, torch: true });
    expect(readWorkoutCameraPreferences("two", store, true)).toMatchObject({ settings: { grid: true, sound: false, quality: "1080p" }, level: true });
    saveCameraTools("one", { grid: true }, store);
    expect(readWorkoutCameraPreferences("one", store, true)).toMatchObject({ settings: { grid: true, sound: true, quality: "4k" }, level: false });
  });
  it("uses the existing post camera and story opening tap with default-on motion permission", () => {
    const cam = read("src/components/camera/film-camera.tsx");
    const hook = read("src/components/camera/use-film-camera.tsx");
    const entry = read("src/components/community/share-workout-picker.tsx");
    expect(cam).toContain('const socialCamera = purpose === "post" || purpose === "story";');
    expect(hook).toContain('if (!purpose || purpose === "post" || purpose === "story") primeWorkoutLevel(user?.id);');
    expect(entry).toContain('primeWorkoutLevel(user?.id);\n    primeCamera(studioCameraAsk("environment"));');
    expect(cam).toContain("workoutLevel && !recording && <WorkoutCameraLevel");
  });
  it("keeps story guides as noninteractive UI and sound in the real recording path", () => {
    const studio = read("src/components/community/share-studio.tsx");
    expect(studio).toContain("data-studio-camera-guides");
    expect(studio).toContain('data-studio-camera-grid');
    expect(studio).toContain("cameraTools.level && !recorder.recording && count == null && <WorkoutCameraLevel");
    expect(studio).toContain("withSound: () => cameraToolsRef.current.sound,");
    expect(studio).toContain('data-studio-camera-settings');
    expect(studio).toContain('data-studio-camera-menu');
    expect(studio).toContain('absolute inset-0 h-full w-full object-cover');
    expect(studio).toContain("if (zoomCapsRef.current?.digital) return { video: v, zoom: () => zoomNow.current };");
  });
});
