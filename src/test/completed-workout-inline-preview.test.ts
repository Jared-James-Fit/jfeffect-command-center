import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync("src/components/workouts/WorkoutsExperience.tsx", "utf8");
const preview = readFileSync("src/components/workout/shared/inline-workout-preview.tsx", "utf8");

describe("workout card inline preview", () => {
  it("completed workouts have an independent, accessible preview toggle and recap link", () => {
    const start = page.indexOf("data-day-complete");
    const end = page.indexOf('className="mt-4 flex items-center gap-2"', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const completed = page.slice(start, end);
    expect(completed).toMatch(/<button[\s\S]*?onClick=\{\(\) => toggleInlineOpen\(\)\}[\s\S]*?aria-expanded=\{inlineOpen\}[\s\S]*?<\/button>/);
    expect(completed).toContain('inlineOpen ? "Hide preview" : "Preview"');
    expect(completed).toMatch(/<\/button>\s*<Link[\s\S]*?recap: 1[\s\S]*?Recap[\s\S]*?<\/Link>/);
  });

  it("retains the planned-workout toggle and lazy inline expansion", () => {
    expect(page).toContain('variant="ghost"\n            className="shrink-0 px-3 text-muted-foreground"');
    expect(page).toMatch(/\{inlineOpen && item.day\?\.id && \([\s\S]*?<InlineWorkoutPreview/);
    expect(page).toContain("usePreviewOpen(\n    item?.day?.id,\n    item?.scheduledWorkoutId ?? null,");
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
