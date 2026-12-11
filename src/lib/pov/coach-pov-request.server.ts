import { COACH_POV_HEADER } from "./coach-pov-transport";

/**
 * True while serving a Coach POV request. Only reviewed read handlers get this
 * far (coachPovGuard, src/start.ts), and each runs as the coach through the
 * read-only transport; this lets a shared loader skip its own best-effort
 * bookkeeping writes (snapshots, "opened" marks, queued jobs) for the view.
 * Outside a request (jobs, scripts) it is false.
 */
export async function inCoachPovRequest(): Promise<boolean> {
  try {
    const { getRequest } = await import("@tanstack/react-start/server");
    return !!getRequest()?.headers.get(COACH_POV_HEADER);
  } catch {
    return false;
  }
}
