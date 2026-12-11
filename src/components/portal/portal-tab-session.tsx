import { Activity, Suspense, useLayoutEffect, useRef, useState } from "react";
import {
  CatchBoundary,
  Outlet,
  useLocation,
  useMatch,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import type { NavItem } from "@/components/app-shell";
import { WorkoutRestCue } from "@/components/workout-day/RestTimerButton";
import { WorkoutDayLoading } from "@/components/workout-day/workout-day-loading";
import { portalWorkoutDayComponent } from "@/components/workout-day/load-portal-workout-day";
import { RouterErrorFallback } from "@/components/router-error-fallback";
import { barPrefixMatch, onPages } from "@/lib/floating-bar";
import { portalTabScrollState } from "@/lib/portal-tab-scroll";

const WORKOUTS = "/portal/workouts";

/** The logger, already loaded when Workouts preloaded it (no Suspense frame); picked once per mount. */
function WorkoutDay(props: { dayId: string; search: any }) {
  const [Component] = useState(portalWorkoutDayComponent);
  return <Component {...props} />;
}

export function portalTabFor(items: NavItem[], path: string) {
  const pathname = path.replace(/\/$/, "");
  return (
    items.find((item) => item.to === pathname || onPages(item.activeOn, pathname))?.to ??
    barPrefixMatch(items, pathname)
  );
}

// The portal keys this hook's owner by account. The tab history lives only in
// this app document. Only the logger needs to retain its actual React state.
export function usePortalTabSession(items: NavItem[]) {
  const router = useRouter();
  const location = useLocation();
  const workout = useMatch({
    from: "/_authenticated/portal/workouts/$dayId",
    shouldThrow: false,
    select: (match) => ({ dayId: match.params.dayId, search: match.search }),
  });
  const visits = useRef(new Map<string, typeof location>());
  const parkedWorkout = useRef<typeof workout>(undefined);
  const currentTab = portalTabFor(items, location.pathname);
  const resolved = useRouterState({ select: (state) => state.resolvedLocation });
  const settled =
    resolved?.href === location.href && resolved.state.__TSR_key === location.state.__TSR_key;

  useLayoutEffect(() => {
    if (!settled || currentTab !== WORKOUTS) return;
    // An explicit visit or exit supersedes the parked route.
    visits.current.delete(WORKOUTS);
    parkedWorkout.current = undefined;
  }, [currentTab, location.href, settled]);

  const switchTab = (to: string) => {
    const source = resolved ?? location;
    const sourceTab = portalTabFor(items, source.pathname);
    if (sourceTab === to || !items.some((item) => item.to === to)) return false;
    if (sourceTab) visits.current.set(sourceTab, source);
    if (sourceTab === WORKOUTS && workout) parkedWorkout.current = workout;
    const target = visits.current.get(to);
    if (target) {
      void router.navigate({
        to: target.pathname,
        search: target.search,
        hash: target.hash,
        // Preserve the original scroll key, while creating a normal back entry.
        state: { portalTabScroll: portalTabScrollState(target) },
        hashScrollIntoView: false,
      });
      return true;
    }
    return false;
  };

  // A new URL arrives before its route match. Keep the parked logger during
  // that gap, including when the new URL is the workout being resumed.
  const retained =
    workout ?? (!settled || currentTab !== WORKOUTS ? parkedWorkout.current : undefined);
  return {
    switchTab,
    outlet: (
      <>
        {retained && <WorkoutRestCue scopeKey={retained.search.instance ?? retained.dayId} />}
        {retained && (
          <Activity
            key={JSON.stringify([retained.dayId, retained.search.instance])}
            mode={workout ? "visible" : "hidden"}
          >
            <CatchBoundary
              getResetKey={() => retained.dayId}
              errorComponent={({ error, reset }) => (
                <RouterErrorFallback
                  error={error instanceof Error ? error : new Error(String(error))}
                  reset={reset}
                />
              )}
            >
              <Suspense fallback={<WorkoutDayLoading />}>
                <WorkoutDay dayId={retained.dayId} search={retained.search} />
              </Suspense>
            </CatchBoundary>
          </Activity>
        )}
        <Outlet />
      </>
    ),
  };
}
