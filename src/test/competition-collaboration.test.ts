import { describe, expect, it } from "vitest";
import { athleteGameplan, readGameplan } from "@/lib/competition/gameplan";
import { reconcileGameplan } from "@/lib/competition/gameplan-edits";
import { applyAttemptChoices, confirmationIssue, reviewFeedback, reviewNeedsAttention, type SharedAttempts } from "@/lib/competition/attempt-confirmation";
import { displayWeightClass, IPF_RULES } from "@/lib/competition/rules";
import { readRecordReferences, recordAttempt, recordEligibilityKey, saveRecordReferences } from "@/lib/competition/record-opportunities";
import { verifiedMeet } from "@/lib/competition/verified-meet";

describe("collaborative competition gameplan", () => {
  it("rebases independent version edits and reports overlapping edits", () => {
    const base = readGameplan({ attempts: { squat: { opener: 100, second: 110, third: 120 } } });
    const local = applyAttemptChoices(base, { squat: { second: 112.5 } });
    const other = applyAttemptChoices(base, { squat: { third: 125 } });
    const result = reconcileGameplan(base, local, other);
    expect(result.conflicts).toEqual([]);
    expect(result.plan.attempts.squat).toMatchObject({ opener: 100, second: 112.5, third: 125 });
    expect(reconcileGameplan(base, local, applyAttemptChoices(base, { squat: { second: 115 } })).conflicts)
      .toContain("attempts.squat.second");
  });

  it("keeps contextual feedback without inventing an attempt for a handling-only athlete", () => {
    const shared: SharedAttempts = { versionId: "sent", version: 1, federation: "IPF", rules: IPF_RULES, attempts: {} };
    const noteOnly = { choices: {}, reasons: { squat: { opener: "I have not chosen a weight yet." } } };
    expect(reviewNeedsAttention(shared, noteOnly)).toBe(true);
    expect(reviewFeedback(shared, noteOnly)).toEqual([{ key: "squat.opener", label: "Squat opener", original: null,
      requested: null, note: "I have not chosen a weight yet." }]);
    expect(confirmationIssue(shared, { squat: { opener: 105 } })).toBeNull();
    expect(athleteGameplan({ coachNotes: ["Internal"], why: ["Internal"] })).not.toHaveProperty("coachNotes");
  });

  it("normalizes a superheavy class and uses the confirmed venue schedule", () => {
    expect(displayWeightClass("84 KG+")).toBe("84+ kg");
    expect(displayWeightClass("84+ kg")).toBe("84+ kg");
    const result = verifiedMeet({ name: "Total Fortification", meet_date: "2026-12-05", location: "@nxtlvl.performance",
      session_label: null, timezone: null, weigh_in_at: "07:45", lifting_start: "09:45", schedule: {} as Record<string, unknown> });
    expect(result).toMatchObject({ session_label: "Session 2", timezone: "America/Winnipeg", schedule: { verified: { weigh_in_at: true, lifting_start: true } } });
  });

  it("requires a verified reference, the same category and confirmed rules for a record weight", () => {
    const eligible = recordEligibilityKey({ federation: "CanPL", division: "Open", weight_class: "84 KG+", equipment_event: "Classic" });
    const target = { title: "Provincial open squat", lift: "squat" as const, kg: 163, source: "https://example.test/records",
      verifiedOn: "2026-12-01", eligibilityKey: eligible };
    expect(readRecordReferences(saveRecordReferences("Old notes", [target])).note).toBe("Old notes");
    expect(recordAttempt(target, eligible, "2026-12-05", { ...IPF_RULES, confirmed: true })).toBe(163.5);
    expect(recordAttempt(target, eligible, "2026-12-05", IPF_RULES)).toBeNull();
    expect(recordAttempt(target, "different", "2026-12-05", { ...IPF_RULES, confirmed: true })).toBeNull();
  });
});
