import { describe, expect, it } from "vitest";
import { adaptiveTrainingEvidence } from "@/lib/program-ai/adaptive-training";
import type { PainEntry, PainArea, PainHistory } from "@/lib/pain/history";
import type { PainSession } from "@/lib/pain/sessions";
import type { PlanChange } from "@/lib/plan-changes";

const report = (date: string, score: number, more: Partial<PainEntry> = {}): PainEntry => ({
  id: date, stored: true, date, at: date + "T20:00:00Z", source: "review",
  feedbackId: null, dayId: null, region: "shoulder", side: "L", site: null,
  severity: null, score, timing: ["after"], trigger: "training", exerciseName: null,
  feel: [], impact: "none", sameIssue: true, change: "better", continuesId: null,
  note: null, inferred: false, ...more,
});
const history = (entries: PainEntry[], more: Partial<PainArea> = {}): PainHistory => ({
  today: "2026-12-01", flagged: [], latestAt: entries.at(-1)!.at,
  areas: [{
    region: "shoulder", cls: "pain", label: "Shoulder", entries, first: entries[0].date,
    recentFirst: entries[0].date, last: entries.at(-1)!.date, status: "recurring",
    trend: "better", minor: false, ...more,
  } as PainArea],
});
const session = (date: string, exercise: string): PainSession => ({
  date, exercises: [exercise], sessionRpe: 9, sleep: null, energy: null,
});
const change: PlanChange = { domain: "training", area: "dose", size: "minor", summary: "Reduced pressing", on: "2026-11-22" };

describe("adaptive training evidence", () => {
  it("links first report, preceding sessions and before/after scores without claiming a cause", () => {
    const out = adaptiveTrainingEvidence(history([report("2026-11-20", 6), report("2026-11-24", 2)]),
      [session("2026-11-19", "Low-bar squat"), session("2026-11-20", "Competition bench")], [change])!;
    expect(out).toContain("first recorded 2026-11-20");
    expect(out).toContain("preceding 1–3 days 2026-11-19 Low-bar squat");
    expect(out).toContain("same day 2026-11-20 Competition bench");
    expect(out).toContain("before 6.0/10 (1 reports), after 2.0/10 (1 reports)");
    expect(out).toContain("observational only");
  });
  it("does not infer recovery from silence or zero from an unlinked issue", () => {
    expect(adaptiveTrainingEvidence(history([report("2026-10-30", 4)], { status: "quiet" }), [], [])).toContain("resolution unknown");
    expect(adaptiveTrainingEvidence(history([report("2026-11-20", 4), report("2026-11-24", 0, { sameIssue: false })]), [], [])).not.toContain("explicitly rated 0/10");
  });
  it("does not treat a linked zero as clearance or resolve an active opposite-side concern", () => {
    const zero = report("2026-11-24", 0);
    const out = adaptiveTrainingEvidence(history([report("2026-11-20", 4), zero]), [session("2026-11-25", "Competition bench")], [])!;
    expect(out).toContain("normal loading tolerance NOT established");
    expect(out).toContain("Completed sessions after zero report: 1");
    expect(adaptiveTrainingEvidence(history([report("2026-11-20", 4, { side: "R" }), zero]), [], [])).not.toContain("explicitly rated 0/10");
  });
  it("does not infer response without rated post-intervention evidence", () => {
    expect(adaptiveTrainingEvidence(history([report("2026-11-20", 6)]), [], [change])).toContain("insufficient rated before/after");
  });
});
