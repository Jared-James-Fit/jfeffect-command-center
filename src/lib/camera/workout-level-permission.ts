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
  if (!retry && (lastResult === "granted" || lastResult === "denied")) return Promise.resolve(lastResult);
  // A deferred/non-activating swipe or competing permission dialog can miss WebKit\'s gesture window.
  // Do not cache that as an explicit denial; the next eligible gesture can recover.
  if (typeof navigator !== "undefined" && navigator.userActivation?.isActive === false) return Promise.resolve("unavailable");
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

/** If opening missed the browser's gesture window, try once on an eligible real interaction.
 * No auto-prompt after an explicit denial or grant; no recording controls are interrupted.
 */
export function watchWorkoutLevelGesture(root: HTMLElement): () => void {
  let attempted = false;
  const recover = (event: Event) => {
    if (attempted || !event.isTrusted || pending || lastResult === "granted" || lastResult === "denied" || !motionPermissionRequest()) return;
    if (typeof navigator !== "undefined" && navigator.userActivation?.isActive === false) return;
    const target = event.target;
    if (!(target instanceof Element) || !root.contains(target)) return;
    // Don't interrupt close, library, shutter, microphone, settings or other explicit controls.
    if (target.closest("button,input,label,textarea,[role=button],[role=switch],[data-workout-camera-menu],[data-studio-camera-menu],[data-record-surface]")) return;
    attempted = true;
    void requestWorkoutLevelPermission();
  };
  root.addEventListener("pointerup", recover, true);
  root.addEventListener("touchend", recover, true);
  root.addEventListener("click", recover, true);
  return () => {
    root.removeEventListener("pointerup", recover, true);
    root.removeEventListener("touchend", recover, true);
    root.removeEventListener("click", recover, true);
  };
}
