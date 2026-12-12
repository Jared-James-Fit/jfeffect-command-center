import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { exerciseScope, pickableExercises } from "@/lib/exercise-ownership";

const ME = "me";
const global = { id: "g", owner_user_id: null };
const mine = { id: "m", owner_user_id: ME };
const coachs = { id: "c", owner_user_id: "coach" };

describe("My exercises in pickers", () => {
  it("a member's own exercise is theirs, their coach's is the coach's", () => {
    expect(exerciseScope(mine, ME)).toBe("mine");
    expect(exerciseScope(coachs, ME)).toBe("coach");
    expect(exerciseScope(global, ME)).toBe("global");
  });
  it("a member is offered everything they can read; staff only global + their own", () => {
    expect(pickableExercises([global, mine, coachs], ME, false).map((e) => e.id)).toEqual(["g", "m", "c"]);
    expect(pickableExercises([global, mine, coachs], ME, true).map((e) => e.id)).toEqual(["g", "m"]);
  });
});

describe("an imported name the library doesn't have", () => {
  const review = readFileSync(path.resolve(process.cwd(), "src/components/program-import/import-review.tsx"), "utf8");

  it("offers a one-tap New exercise beside the suggestions", () => {
    expect(review).toContain("data-import-create");
    expect(review).toContain("onCreate(item.name)");
    expect(review).toMatch(/<QuickAddExerciseDialog[\s\S]*defaultName=\{creating \?\? undefined\}/);
  });

  it("points every use of that name at the new exercise, undoably", async () => {
    const { resolveName } = await import("@/lib/program-import/review");
    const block = (name: string) => ({
      title: "Block 1",
      weeks: [{ days: [{ title: "Day 1", exercises: [{ name, source_name: name, exercise_id: null, sets: [] }] }] }],
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const plan = { blocks: [block("Zercher Good Morning"), block("Zercher Good Morning")] } as any;
    const out = resolveName(plan, "zercher good morning", { id: "new-1", name: "Zercher Good Morning" });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ids = out.blocks.flatMap((b: any) => b.weeks[0].days[0].exercises.map((e: any) => e.exercise_id));
    expect(ids).toEqual(["new-1", "new-1"]);
    expect(review).toMatch(/onCreated=\{\(id, name\) => \{[\s\S]*resolveName\(p, from,[\s\S]*api\.undo\(\)/);
  });
});
