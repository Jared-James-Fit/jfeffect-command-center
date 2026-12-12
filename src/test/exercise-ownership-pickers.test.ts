import { describe, expect, it } from "vitest";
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
