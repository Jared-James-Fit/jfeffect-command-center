import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync("src/components/workouts/WorkoutsExperience.tsx", "utf8");
const preview = readFileSync("src/components/workout/shared/inline-workout-preview.tsx", "utf8");

describe("workout card preview page", () => {
  it("completed workouts have an independent, accessible preview button and recap link", () => {
    const start = page.indexOf("data-day-complete");
    const end = page.indexOf('className="mt-4 flex items-center gap-2"', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const completed = page.slice(start, end);
    expect(completed).toMatch(/<button[\s\S]*?onClick=\{openPreview\}[\s\S]*?<\/button>/);
    expect(completed).toMatch(/<\/button>\s*<Link[\s\S]*?recap: 1[\s\S]*?Recap[\s\S]*?<\/Link>/);
  });

  it("opens the preview as a full-screen page kept in the address, loaded only while open", () => {
    expect(page).toMatch(/data-testid="day-card-preview-open"/);
    expect(page).toContain('const previewOpen = openLayer === "preview" && previewMine;');
    const sheet = page.slice(page.indexOf("function DayPreviewPage("));
    expect(sheet).toMatch(/<FullScreenPage[\s\S]*?onBack=\{onBack\}/);
    expect(sheet).toMatch(/\{open && item.day\?\.id && \([\s\S]*?<InlineWorkoutPreview/);
    // The card itself no longer expands inline.
    expect(page.slice(0, page.indexOf("function DayPreviewPage("))).not.toContain("<InlineWorkoutPreview");
  });

  it("scopes logged sets and cached results to the selected scheduled workout", () => {
    const start = page.indexOf("<InlineWorkoutPreview");
    const props = page.slice(start, page.indexOf("/>", start));
    expect(props).toContain("scheduledWorkoutId={item.scheduledWorkoutId ?? null}");
    expect(props).toContain("JSON.stringify([clientId, item.day.id, item.scheduledWorkoutId ?? null])");
    expect(preview).toContain('scheduledWorkoutId === undefined ? "any" : scheduledWorkoutId');
    expect(preview).toContain('q.eq("scheduled_workout_id", scheduledWorkoutId)');
    expect(preview).toContain('q.is("scheduled_workout_id", null)');
  });
});
