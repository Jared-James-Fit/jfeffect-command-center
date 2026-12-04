import { describe, expect, it } from "vitest";
import { applyAttemptAlternatives, applyAttemptChoices, compatibleAttemptChoices, confirmationIssue,
  competitionFormContext, isAssignedToCompetition, type SharedAttempts } from "@/lib/competition/attempt-confirmation";
import { emptyGameplan, type AttemptLine } from "@/lib/competition/gameplan";
import { rulesFor } from "@/lib/competition/rules";

const rules = rulesFor("IPF");
const line: AttemptLine = { opener: 180, second: 195, third: 210, openerAlternative: 175, openerHigher: 185,
  secondRange: [190, 202.5], thirdRange: [200, 215], status: "confirmed", source: "coach" };
const shared: SharedAttempts = { versionId: "sent", version: 1, federation: "IPF", rules, attempts: { squat: line } };
const plan = { ...emptyGameplan(), attempts: { squat: line } };

describe("competition attempt confirmation", () => {
  it("defaults to the coach's strategy and permits conditional progression", () => {
    expect(confirmationIssue(shared, {})).toBeNull();
    expect(confirmationIssue(shared, { squat: { third: 200 } })).toBeNull();
    expect(confirmationIssue(shared, { squat: { opener: 181 } })).toMatch(/increments/);
    expect(confirmationIssue(shared, { squat: { second: 202.5, third: 200 } })).toMatch(/above/);
  });

  it("chooses compatible suggestions against the current plan without changing the sent strategy", () => {
    const current = applyAttemptChoices(plan, { squat: { second: 202.5 } });
    expect(compatibleAttemptChoices(current, { squat: { opener: 185, third: 200 } }, rules)).toEqual({ squat: { opener: 185 } });
    expect(current.attempts.squat?.second).toBe(202.5);
    expect(shared.attempts.squat?.opener).toBe(180);
    expect(shared.attempts.squat?.second).toBe(195);
  });

  it("validates manually changed alternatives while preserving other branches", () => {
    const adjusted = applyAttemptAlternatives(plan, { squat: { secondRange: [187.5, 200] } }, rules);
    expect(adjusted.attempts.squat?.secondRange).toEqual([187.5, 200]);
    expect(adjusted.attempts.squat?.thirdRange).toEqual([200, 215]);
    expect(() => applyAttemptAlternatives(plan, { squat: { openerHigher: 186 } }, rules)).toThrow(/alternatives/);
  });

  it("keeps the historical context when an assignment moves to another meet", () => {
    const settings = { competition_id: "next", meet: { name: "Next" },
      prep_competitions: { first: { name: "First", strategy: shared } } };
    expect(competitionFormContext(settings, "first")?.strategy?.versionId).toBe("sent");
    expect(isAssignedToCompetition(settings, "first")).toBe(true);
    expect(competitionFormContext(settings, "unrelated")).toBeNull();
    expect(isAssignedToCompetition(settings, "unrelated")).toBe(false);
  });
});
