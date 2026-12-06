import { describe, expect, it } from "vitest";
import { bodybuildingBrief, bodybuildingCaptionIssue, saturdayExercise } from "@/lib/bodybuilding-insight";

const saturday = { day: "2026-12-12", regen: "full", regen_reason: "new", status: "planned", post_id: null, coach_line: null };

describe("Saturday's bodybuilding Athlete Insight", () => {
  it("rotates specific muscle lessons by week and keeps the same exercise on a retry", () => {
    const dates = ["2026-12-12", "2026-12-19", "2026-12-26", "2027-01-02", "2027-01-09", "2027-01-16"];
    const plans = dates.map((day) => saturdayExercise({ ...saturday, day })!);
    expect(new Set(plans.map(p => p.name)).size).toBe(6);
    for (const plan of plans) {
      expect(plan.exercise.test(plan.name)).toBe(true);
      expect(plan.target.test(plan.muscle)).toBe(true);
      expect(plan.exercise.test("a powerlifter setting up for a back squat")).toBe(false);
      expect(bodybuildingBrief(plan)).toContain(plan.cue);
    }
    expect(saturdayExercise(saturday)).toBe(plans[0]);
    expect(plans[0].name).toBe("seated leg curl");
  });
  it("reserves existing automatic Saturdays and preserves manual or other days", () => {
    for (const patch of [{ day: "2026-12-11" }, { day: "2026-12-13" }, { regen: "caption" }, { regen: "picture" },
      { regen_reason: "coach" }, { regen_reason: "test" }, { status: "posted", post_id: "posted" },
      { status: "skipped" }, { approved_at: "yesterday" }, { coach_line: "Keep my words" }, { picture: { path: "coach/photo" } }]) {
      expect(saturdayExercise({ ...saturday, ...patch })).toBeNull();
    }
    const replacement = { ...saturday, status: "ready", picture: { path: "generated/photo" }, regen_reason: "bodybuilding_saturday" };
    expect(saturdayExercise(replacement)?.name).toBe("seated leg curl");
    expect(saturdayExercise({ ...replacement, approved_at: "now" })).toBeNull();
    expect(saturdayExercise({ ...replacement, coach_line: "edited" })).toBeNull();
  });
});

describe("bodybuilding copy", () => {
  const plan = saturdayExercise(saturday)!;
  const good = "On seated leg curls, do your hips lift before your hamstrings finish the rep? Set the thigh pad snug and keep your hips on the bench. Stop the set when you need to slide forward to curl another rep.";
  it("keeps a specific growth cue and normal equipment wording", () => {
    expect(bodybuildingCaptionIssue(plan, good)).toBeNull();
    expect(bodybuildingCaptionIssue(plan, good + " Log the rep PR on your curls.")).toBeNull();
    expect(bodybuildingCaptionIssue(plan, good.replace("on the bench", "against your bench pad"))).toBeNull();
    expect(bodybuildingCaptionIssue(plan, "Brace before every set")).toMatch(/Name the seated leg curl/);
  });
  it("catches strength framing even when the exercise and target muscle are correct", () => {
    for (const leak of [
      "Grow the hamstrings that help your squat and pull.",
      "These are a secret for bigger deadlifts.",
      "All that muscle will improve your bench press.",
      "Do this before your next meet.", "Build muscle for strength.", "It's all about athletic performance.",
    ]) expect(bodybuildingCaptionIssue(plan, good + " " + leak)).toMatch(/Replace the strength-sport reference/);
    expect(bodybuildingCaptionIssue(plan, good + " Then they wonder why their squat never gets new meat on the back of the leg.")).toBeTruthy();
    expect(bodybuildingCaptionIssue(plan, good + " Add new meat.")).toMatch(/observable coaching cue/);
    expect(bodybuildingCaptionIssue(null, "Prep for your next meet")).toBeNull();
  });
});
