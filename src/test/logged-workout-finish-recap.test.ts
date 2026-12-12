/**
 * A workout the athlete logs themselves finishes like any other (Dec 12 2026):
 * the review, the saved completion, then the completion summary and the
 * league recap. Nothing on that path may branch on a logged workout.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const view = readFileSync("src/components/workout-day/WorkoutDayView.tsx", "utf8");
const slice = (from: string, to: string) => {
  const a = view.indexOf(from);
  const b = view.indexOf(to, a + from.length);
  expect(a).toBeGreaterThan(-1);
  expect(b).toBeGreaterThan(a);
  return view.slice(a, b);
};

describe("a logged workout's finish", () => {
  it("saves, then opens the summary and league recap the same way", () => {
    const persist = slice("async function persistFinishedWorkout", "// Where the workout is");
    expect(persist).toContain("await completeWorkoutSrv(");
    expect(persist).toContain("showSavedRecap();");
    const recap = slice("const openSubmittedRecap = () => {", "};");
    expect(recap).toContain("setFinishStoryOpen(!!recapViewer && !isImpersonating && !readonly);");
    expect(recap).toContain("setSummaryOpen(true);");
    for (const part of [persist, recap]) {
      expect(part).not.toMatch(/loggedWorkout|isLoggedWorkout|isAtHomeBackup/);
    }
  });
  it("shows Review to Finish / Finish Workout without a logged-workout exception", () => {
    const card = slice("{/* Finish Workout card", "</Card>");
    expect(card).toContain("Review to Finish");
    expect(card).not.toMatch(/loggedWorkout/);
  });
  it("earns league points the same way: the recap reads them for any client workout", () => {
    expect(view).toContain("points={isClientWorkout ? workoutPoints ?? null : undefined}");
    expect(view).toContain("const isClientWorkout = adapter?.kind !== \"member\" && !!client?.id;");
  });
});
