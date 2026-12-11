import { type ComponentType } from "react";
import { lazyWithRetry } from "@/lib/lazy-chunk";

/**
 * The portal's workout logger, loaded on its own. Workouts asks for it as soon
 * as it shows (preloadPortalWorkoutDay), so tapping a workout opens it without
 * a loading frame; the component that's ready by then renders directly instead
 * of through React.lazy, which always suspends its first render.
 */
type PortalWorkoutDayModule = typeof import("@/components/workout-day/portal-workout-day");
type PortalWorkoutDayComponent = PortalWorkoutDayModule["default"];

let pending: Promise<PortalWorkoutDayModule> | null = null;
let loaded: PortalWorkoutDayComponent | null = null;

export function preloadPortalWorkoutDay(): Promise<PortalWorkoutDayModule> {
  pending ??= import("@/components/workout-day/portal-workout-day").then(
    (m) => {
      loaded = m.default;
      return m;
    },
    (e) => {
      pending = null; // a failed chunk (offline, new deploy) can be asked for again
      throw e;
    },
  );
  return pending;
}

export const LazyPortalWorkoutDay = lazyWithRetry(preloadPortalWorkoutDay);

/** The logger itself once its code is in, else the lazy one (choose once per mount, never swap). */
export function portalWorkoutDayComponent(): ComponentType<Parameters<PortalWorkoutDayComponent>[0]> {
  return loaded ?? LazyPortalWorkoutDay;
}
