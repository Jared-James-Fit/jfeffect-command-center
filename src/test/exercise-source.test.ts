import { describe, expect, it } from "vitest";
import { exerciseSource, pickableExercises } from "@/lib/exercise-source";

const ME = "me";
const app = { id: "a", library: "app", owner_user_id: null };
const mine = { id: "m", library: "user", owner_user_id: ME };
const myCoachLib = { id: "c", library: "coach", owner_user_id: "coach" };
const clientA = { id: "x", library: "user", owner_user_id: "client-a" };
const clientB = { id: "y", library: "user", owner_user_id: "client-b" };

describe("exercise libraries", () => {
  it("names whose an exercise is", () => {
    expect(exerciseSource(app, ME)).toBe("app");
    expect(exerciseSource({ id: "old" } as any, ME)).toBe("app"); // a cached row from before the libraries
    expect(exerciseSource(mine, ME)).toBe("mine");
    expect(exerciseSource({ ...myCoachLib, owner_user_id: ME }, ME)).toBe("mine");
    expect(exerciseSource(myCoachLib, ME)).toBe("coach");
    expect(exerciseSource(clientA, ME)).toBe("client");
  });

  it("offers a client's own exercises only in that client's plan", () => {
    const all = [app, mine, myCoachLib, clientA, clientB];
    expect(pickableExercises(all, ME).map((e) => e.id)).toEqual(["a", "m", "c"]);
    expect(pickableExercises(all, ME, "client-a").map((e) => e.id)).toEqual(["a", "m", "c", "x"]);
  });
});
