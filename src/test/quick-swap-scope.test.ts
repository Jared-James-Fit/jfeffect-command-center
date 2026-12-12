/** Quick Swap reads My exercises like the other pickers (Dec 12 2026). */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const swap = readFileSync(path.resolve(process.cwd(), "src/components/workout-day/QuickSwapButton.tsx"), "utf8");

describe("Quick Swap's exercises", () => {
  it("tag someone's own as Mine or Coach, and a coach picks only the app library and their own", () => {
    expect(swap).toContain('exercise_family,owner_user_id"');
    expect(swap).toMatch(/SCOPE_TAG\[exerciseScope\(ex, user\?\.id\)\]/);
    expect(swap).toMatch(/pickableExercises\(readPool, me\?\.id, myRole === "admin" \|\| myRole === "coach"\)/);
  });
});
