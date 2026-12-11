import { describe, expect, it } from "vitest";
import type { RoadmapRead } from "@/lib/nutrition-roadmap/types";
import { formatRoadmapGoalWeight, roadmapGoalWeights, type RoadmapGoalForm } from "@/lib/nutrition-roadmap/view";

const saved = { type: "lose", value: 145.5, unit: "lb", date: "2027-02-07", meet: null } satisfies RoadmapGoalForm;
const planGoal = {
  kind: "fat_loss", source: "phase", label: "Fat loss", kg: null, date: null, direction: null, eventName: "Nationals",
  weightClass: null, limitKg: null, weighInHours: null, federation: null,
} as const;
const phase = { end: "2027-01-11", weight: { targetKg: 72.9 } } as RoadmapRead["currentBlock"];

describe("saved goals and the current phase", () => {
  it("keeps the athlete's own saved goal even when their older approved plan only has a phase estimate", () => {
    const read = { plan: { goal: planGoal }, currentBlock: phase };
    const { final, phase: step, assessed } = roadmapGoalWeights(read, saved, "lb");
    expect(formatRoadmapGoalWeight(final!, "lb")).toBe("145.5 lb");
    expect(final!.date).toBe("2027-02-07");
    expect(formatRoadmapGoalWeight(step!, "lb")).toBe("160.7 lb");
    expect(step!.date).toBe("2027-01-11");
    expect(assessed).toBe(false);
    expect(roadmapGoalWeights(read, null, "lb").final).toBeNull();
  });

  it("compares a maintenance range to the assessed midpoint and retains the actual range in either unit", () => {
    const read = { plan: { goal: { ...planGoal, kg: 71, date: null, source: "goal" as const, direction: "around" as const } }, currentBlock: null };
    const goal = { ...saved, type: "maintain" as const, value: 72, valueMax: 70, unit: "kg" as const, date: null };
    const { final, assessed } = roadmapGoalWeights(read, goal, "lb");
    expect(assessed).toBe(true);
    expect(formatRoadmapGoalWeight(final!, "lb")).toBe("154.3–158.7 lb");
    expect(final!.date).toBeNull();
    expect(roadmapGoalWeights(read, { ...goal, date: "2027-04-01" }, "lb").assessed).toBe(false);
  });

  it("recognizes a recorded class limit and keeps the buffered plan weight distinct", () => {
    const read = { plan: { goal: { ...planGoal, kind: "weight_class" as const, source: "meet" as const, direction: "at_most" as const, kg: 65.55, limitKg: 66, date: saved.date } }, currentBlock: phase };
    for (const goal of [null, { ...saved, type: "performance_cut" as const }]) {
      const { final, assessed } = roadmapGoalWeights(read, goal, "lb");
      expect(final!.label).toBe("66 kg class limit");
      expect(formatRoadmapGoalWeight(final!, "lb")).toBe("145.5 lb");
      expect(assessed).toBe(true);
    }
    const personalGoal = roadmapGoalWeights(read, { ...saved, value: 150, date: null }, "lb");
    expect(personalGoal.final!.date).toBeNull();
    expect(personalGoal.assessed).toBe(false);
  });

  it("leaves missing weights empty and rejects unusable numbers", () => {
    const read = { plan: { goal: { ...planGoal, kg: -1 } }, currentBlock: null };
    for (const value of [0, -1, NaN, Infinity]) {
      expect(roadmapGoalWeights(read, { ...saved, value }, "lb")).toEqual({ final: null, phase: null, assessed: false });
    }
  });
});
