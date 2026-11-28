import { readWorkoutCameraPreferences } from "./workout-camera-preferences";

type MotionPermission = "granted" | "denied" | "unavailable";
let pending: Promise<MotionPermission> | null = null;
let lastResult: MotionPermission | null = null;

export function motionPermissionRequest(): (() => Promise<string>) | null {
  if (typeof DeviceMotionEvent === "undefined") return null;
  const api = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
  return typeof api.requestPermission === "function" ? () => api.requestPermission!() : null;
}

/** Must be called synchronously in the opening tap. Does not delay camera startup. */
export function requestWorkoutLevelPermission(retry = false): Promise<MotionPermission> | null {
  const request = motionPermissionRequest();
  if (!request) return null; // browsers without an explicit permission API
  if (pending) return pending;
  if (lastResult === "granted" || (!retry && lastResult === "denied")) return Promise.resolve(lastResult);
  try {
    pending = request().then(
      (value): MotionPermission => value === "granted" ? "granted" : "denied",
      (): MotionPermission => "unavailable",
    ).then((result) => {
      pending = null;
      lastResult = result;
      return result;
    });
    return pending;
  } catch {
    return Promise.resolve("unavailable");
  }
}

/** A saved Off stays Off. A new account or a missing preference defaults to On. */
export function primeWorkoutLevel(uid: string | undefined): void {
  if (readWorkoutCameraPreferences(uid).level) void requestWorkoutLevelPermission();
}
