import { describe, expect, it } from "vitest";
import { missingReviewDetails, reviewNeedsAttention, type SharedAttempts } from "@/lib/competition/attempt-confirmation";
import { buildChecklist, readinessOf, type PrepFacts } from "@/lib/competition/prep-checklist";
import { rulesFor } from "@/lib/competition/rules";

const shared: SharedAttempts = {
  versionId: "sent", version: 4, federation: "IPF", rules: rulesFor("IPF"), attempts: {},
  details: [{ key: "venue", essential: true, value: null }, { key: "weight_class", essential: true, value: "83" },
    { key: "rack_squat", essential: false, value: null }],
};

describe("meet prep review", () => {
  it("keeps skipped and deferred essentials open", () => {
    const partial = { choices: {}, details: { venue: { state: "later" as const } } };
    expect(missingReviewDetails(shared, partial).map(item => item.key)).toEqual(["venue"]);
    expect(reviewNeedsAttention(shared, partial)).toBe(true);
  });

  it("records uncomplicated agreement without creating an exception", () => {
    expect(reviewNeedsAttention({ ...shared, details: [] }, { choices: {} })).toBe(false);
    expect(reviewNeedsAttention({ ...shared, details: [] }, { choices: {}, discuss: true })).toBe(true);
    expect(reviewNeedsAttention(shared, { choices: {}, details: { venue: { state: "provided", value: "Hall B" } } })).toBe(true);
  });

  it("excludes administrative, coaching and execution milestones from athletic readiness", () => {
    const facts: PrepFacts = {
      today: "2026-12-04", meetDate: "2026-12-05", sport: "powerlifting", registration: "registered",
      federation: "IPF", weightClass: "83", classLimitKg: 83, bodyweightKg: 81, scheduleKnown: true,
      weighInKnown: true, travel: "local", travelMinutesKnown: true, rackHeights: { squat: false, bench: false },
      openersSet: true, gameplanApproved: false, athleteConfirmed: false, warmupsConfirmed: true,
      nutritionPlanned: true, handled: true, intakeComplete: true, termsAccepted: false, payment: "link",
      states: { membership: "done", documents: "done", gear: "done", food: "done", kit: "done" },
    };
    const checklist = buildChecklist(facts);
    expect(checklist.find(item => item.key === "openers")?.state).toBe("done");
    expect(checklist.find(item => item.key === "warm_ups")?.state).toBe("done");
    expect(readinessOf(checklist, facts.today).outstanding).toHaveLength(0);
  });
});
