import { describe, expect, it } from "vitest";
import { applyAttemptAlternatives, applyAttemptChoices, applyReviewedWarmups, compatibleAttemptChoices, confirmationIssue, reviewNeedsAttention, warmupReviewIssue,
  competitionFormContext, isAssignedToCompetition, type SharedAttempts } from "@/lib/competition/attempt-confirmation";
import { athleteGameplan, emptyGameplan, readGameplan, type AttemptLine } from "@/lib/competition/gameplan";
import { competitionTargets, personalMeetBests, recordEligibilityKey, saveRecordReferences } from "@/lib/competition/record-opportunities";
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

  it("keeps multiple record levels and excludes ineligible reference weights", () => {
    const meet = { federation: "IPF", equipment_event: "Raw SBD", division: "Open", weight_class: "69", meet_date: "2026-12-05",
      qualification_total_kg: 400 };
    const verified = { lift: "squat" as const, title: "Open record", kg: 180, source: "https://federation.example/records",
      verifiedOn: "2026-12-01", eligibilityKey: recordEligibilityKey(meet) };
    const records_note = saveRecordReferences("", [{ ...verified, level: "provincial" },
      { ...verified, level: "national", kg: 200 }, { ...verified, level: "world", kg: 250, eligibilityKey: null }]);
    const personal = personalMeetBests([
      { meet_date: "2026-10-01", event: "SBD", equipment: "Raw", squat_kg: 167.5, bench_kg: 100, deadlift_kg: 180, total_kg: 447.5 },
      { meet_date: "2026-10-12", event: "SBD", equipment: "Single-ply", squat_kg: 200, bench_kg: 150, deadlift_kg: 230, total_kg: 580 },
    ], meet);
    const targets = competitionTargets({ ...meet, records_note }, { ...rules, confirmed: true }, personal);
    expect(targets.find(target => target.id === "qualification")).toMatchObject({ status: "standard", required: 400 });
    expect(targets.find(target => target.level === "provincial")).toMatchObject({ standardAttemptKg: 182.5 });
    expect(targets.filter(target => target.lift === "squat").map(target => [target.level, target.status, target.kg, target.required])).toEqual([
      ["provincial", "verified", 180, 180.5], ["national", "verified", 200, 200.5], ["world", "check", 250, null],
      [undefined, "logged", 167.5, 170],
    ]);
  });

  it("preserves accepted goals in athlete-visible versions and sends goal-only changes for coaching review", () => {
    const priorities = [{ id: "goal", label: "Make the qualifying total", kind: "qualifying" as const, kg: 450, important: true }];
    expect(athleteGameplan(readGameplan({ priorities, coachNotes: ["Private"] }))).toMatchObject({ priorities });
    expect(reviewNeedsAttention(shared, { choices: {}, priorities })).toBe(true);
    expect(reviewNeedsAttention({ ...shared, priorities }, { choices: {}, priorities: [] })).toBe(true);
  });

  it("validates a proposed warm-up against the proposed opener and preserves the sent ladder when the coach adjusts it", () => {
    const withWarmups = readGameplan({ ...plan, warmups: { squat: { rows: [{ kg: 170, reps: 1 }] } } });
    const snapshot = { ...shared, preparation: { warmups: withWarmups.warmups, equipment: [], nutrition: [], instructions: [], goals: null, arrival: null } };
    const answer = { choices: { squat: { opener: 175 } }, annotations: { "squat.warmup.0": { value: "175", note: "Try a heavier warm-up" } } };
    expect(warmupReviewIssue(snapshot, answer.choices, answer.annotations)).toMatch(/below the opener/);
    expect(applyReviewedWarmups(withWarmups, snapshot, answer, ["squat.warmup.0"], { "squat.warmup.0": 172.5 }).warmups.squat)
      .toMatchObject({ status: "confirmed", rows: [{ kg: 172.5 }] });
    expect(snapshot.preparation.warmups.squat?.rows[0].kg).toBe(170);
  });
});
