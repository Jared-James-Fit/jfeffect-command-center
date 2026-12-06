import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const logger = readFileSync("src/components/workout-day/WorkoutDayView.tsx", "utf8");

describe("one-set-at-a-time workout logging", () => {
  // These handlers are shared by List and Focus. Each must stop before even
  // choosing siblings: some propagate into the UI before the server write.
  it.each([
    ["cascadeFromSet", "planCascade"],
    ["cascadeTimerFromSet", "planCascade"],
    ["cascadeFieldFromSet", "planFieldCascade"],
  ])("checks the autofill preference at the %s boundary", (handler, planner) => {
    const start = logger.indexOf(`const ${handler} = async`);
    expect(start).toBeGreaterThan(-1);
    const chooseSiblings = logger.indexOf(`const targets = ${planner}(`, start);
    expect(chooseSiblings).toBeGreaterThan(start);
    expect(logger.slice(start, chooseSiblings)).toMatch(/if\s*\(\s*!autoFillUpcomingSets\s*\)\s*return\b/);
  });

  it("commits the entered weight on its own row independently of filling other rows", () => {
    const start = logger.indexOf("const applyWeightPick = ");
    const fillDown = logger.indexOf("onCascadeFromSet?.(setIndex", start);
    expect(start).toBeGreaterThan(-1);
    expect(fillDown).toBeGreaterThan(start);
    const commit = logger.slice(start, fillDown);
    expect(commit).toContain('setLoadPaired(bodyweight ? "0" : nextLoad)');
    expect(commit).toContain("setCommitFlushToken((t) => t + 1)");
    expect(commit).not.toContain("if (!autoFillUpcomingSets)");
  });
});
