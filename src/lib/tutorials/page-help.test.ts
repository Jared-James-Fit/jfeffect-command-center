import { describe, expect, it } from "vitest";
import { pageGuideFor } from "./page-help";

describe("page-specific help", () => {
  it("prioritizes analytics over workouts and recognizes the active logger", () => {
    expect(pageGuideFor("/portal/workouts/", "", "coaching")?.id).toBe("workouts");
    expect(pageGuideFor("/portal/workouts/analytics", "?view=recovery", "self_serve")?.id).toBe("analytics");
    expect(pageGuideFor("/portal/workouts/abc123", "", "coaching")?.id).toBe("workout-logger");
    expect(pageGuideFor("/portal/workouts/prs", "", "coaching")?.id).toBe("analytics");
  });
  it("respects the athlete's tier and does not show private coaching instructions to self-serve accounts", () => {
    expect(pageGuideFor("/portal/check-ins", "", "self_serve")).toBeNull();
    expect(pageGuideFor("/portal/check-in", "", "coaching")?.id).toBe("checkins");
    expect(pageGuideFor("/portal/nutrition-targets", "", "coaching")?.steps[0]?.body).toContain("coach");
    expect(pageGuideFor("/portal/nutrition-targets", "", "self_serve")?.steps[0]?.body).not.toContain("coach");
    expect(pageGuideFor("/portal/programs", "", "coaching")?.id).toBe("assigned-program");
    // Self-serve Programs has its own animated "How to add a program" walkthrough (ownTrigger), not a page guide.
    expect(pageGuideFor("/portal/programs", "", "self_serve")).toBeNull();
    expect(pageGuideFor("/portal/workouts")).toBeNull();
  });
  it("changes help with the active coach workspace tab", () => {
    expect(pageGuideFor("/admin/clients/athlete", "?tab=training")?.id).toBe("staff-training");
    expect(pageGuideFor("/admin/clients/athlete", "?tab=nutrition")?.id).toBe("staff-nutrition");
    expect(pageGuideFor("/admin/clients/athlete", "?tab=metrics")?.id).toBe("staff-analytics");
    expect(pageGuideFor("/admin/clients/athlete", "?tab=competition")?.id).toBe("staff-competition");
    expect(pageGuideFor("/admin/clients/athlete", "?tab=cardio")?.id).toBe("staff-cardio");
  });
  it("does not add help to public or shared presentation routes", () => {
    expect(pageGuideFor("/")).toBeNull();
    expect(pageGuideFor("/admin/meetings/meeting/present")).toBeNull();
    expect(pageGuideFor("/admin/meetings/meeting/script")).toBeNull();
    expect(pageGuideFor("/admin/not-a-page")).toBeNull();
  });
  it("provides concise guidance and FAQ for the priority screens", () => {
    for (const path of ["/portal/workouts", "/portal/workouts/analytics", "/portal/nutrition-targets"]) {
      const result = pageGuideFor(path, "", "coaching");
      expect(result?.steps.length).toBeGreaterThanOrEqual(3);
      expect(result?.steps.length).toBeLessThanOrEqual(4);
      expect(result?.faq.length).toBeGreaterThanOrEqual(3);
    }
  });
});
