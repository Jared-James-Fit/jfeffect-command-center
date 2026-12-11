import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dayView = readFileSync("src/components/workout-day/WorkoutDayView.tsx", "utf8");
const recap = readFileSync("src/components/workout-submission-summary.tsx", "utf8");

describe("workout mobile navigation and recap UX", () => {
  it("uses the current PageHeader back control instead of the legacy floating back pill", () => {
    expect(dayView).toContain("backTo={navigation.backTo}");
    expect(dayView).toContain('backLabel="Workouts"');
    expect(dayView).not.toContain("pointer-events-none fixed inset-x-0");
    // the legacy pill floated a fixed distance above the tab bar; the page's own bottom
    // padding clearing the tab bar (--bottom-nav-clearance, AGENTS.md's tab-bar rule) is not it
    expect(dayView).not.toMatch(/bottom: "calc\(var\(--bottom-nav-clearance/);
    expect(dayView).not.toContain('aria-label="Back to workouts"');
    expect(dayView).not.toContain("onClick={() => navigate({ to: navigation.backTo })}");
  });

  it("opens the story once after persistence from either logger and returns to Workouts", () => {
    const persist = dayView.slice(dayView.indexOf("async function persistFinishedWorkout"));
    expect(dayView.match(/await handleFinishWorkout\(\);/g)).toHaveLength(2);
    expect(persist.indexOf("await completeWorkoutSrv(")).toBeLessThan(persist.indexOf("setSavedCompletionId(saved.id)"));
    expect(persist).toContain('showSavedRecap();\n    void Promise.all([');
    expect(dayView).toContain("if (submittedRecapOpened.current) return;");
    expect(dayView).toContain("setFinishStoryOpen(!!recapViewer && !isImpersonating && !readonly);");
    expect(dayView).not.toContain("readFinishStoryPreferences");
    expect(dayView).toContain("navigate({ to: navigation.listPath, replace: true })");
    expect(recap).toContain("const open = recapOpen && !storyOpen;");
    const story = readFileSync("src/components/workout-day/workout-finish-story.tsx", "utf8");
    expect(story).toContain('onClick={last ? closeNow : () => { exit(); onDetails(); }}');
  });

  it("keeps the latest workout notes in the completion payload and avoids a clearing autosave", () => {
    expect(dayView).toContain("completionHydrated ? notes || null : completion?.client_notes ?? null");
    expect(dayView).toContain("notes: finishNotes");
    const persist = dayView.slice(dayView.indexOf("async function persistFinishedWorkout"), dayView.indexOf("// Where the workout is"));
    expect(persist).not.toContain('setNotes("")');
    expect(persist).not.toContain('setActualMin("")');
  });

  it("keeps completed detail state completed even when logging metadata is partial", () => {
    // One finished-workout card (status, review, View score) at the top of the log.
    const finished = readFileSync("src/components/workout/shared/completed-workout-actions.tsx", "utf8");
    expect(finished).toContain('{hasReview ? "Completed" : "Completed · review pending"}');
    expect(finished).not.toContain('? "Incomplete"');
    expect(dayView).not.toContain('? "Incomplete"');
  });

  it("keeps the workout recap compact and scannable on mobile", () => {
    // one bounded sheet (the redesign of Sep 25-27 2026 replaced the 88svh card)
    expect(recap).toContain('style={{ maxHeight: "min(820px, calc(100dvh - max(env(safe-area-inset-top), 1rem)))" }}');
    // the score ring up top (tap for how it's scored), then one compact row of the stats this workout has (Nov 25 2026)
    expect(recap).toContain('<span className="text-[34px] font-bold leading-none text-foreground">{displayScore}</span>');
    expect(recap).toContain("data-score-help");
    expect(recap).toContain("explainWorkoutScore(summary, { pain, ownRating: sessionRating, stars: false })");
    expect(recap).toContain("data-recap-stats=");
    expect(recap).toContain("completionStats({");
    // one score on the recap: no second recovery estimate beside it (Nov 14 2026, AGENTS.md)
    expect(recap).not.toContain('label="Est. recovery"');
    expect(recap).not.toContain('label="Recovery"');
    expect(recap).toContain("Back to workout");
  });
});
