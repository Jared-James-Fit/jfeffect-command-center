import { describe, expect, it } from "vitest";
import type { PainEntry } from "@/lib/pain/history";
import { recoveryReassessmentCandidates } from "@/lib/program-ai/recovery-reassessment";

const prior: PainEntry = {
  id: "prior", stored: true, date: "2026-11-20", at: "2026-11-20T20:00:00Z", source: "review",
  feedbackId: null, dayId: null, region: "shoulder", side: "L", site: null, severity: "moderate",
  score: 6, timing: ["after"], trigger: "training", exerciseName: "Bench press", feel: [],
  impact: "none", sameIssue: null, change: null, continuesId: null, note: null, inferred: false,
};
const next: PainEntry = { ...prior, id: "next", date: "2026-11-27", at: "2026-11-27T20:00:00Z",
  severity: "mild", score: 2, sameIssue: true, change: "better", continuesId: prior.id };
const appliedAt = "2026-11-22T12:00:00Z";
const candidates = (e: PainEntry, history = [prior, e], applied: string | null = appliedAt) =>
  recoveryReassessmentCandidates([e], history, applied);

describe("coach-reviewed recovery reassessment", () => {
  it("allows meaningful linked improvement, zero, or worsening after an edit", () => {
    expect(candidates(next)).toEqual([next]);
    expect(candidates({ ...next, score: 0 })).toHaveLength(1);
    expect(candidates({ ...next, change: "worse", score: 7 })).toHaveLength(1);
  });
  it("requires an applied edit between reports and the same linked concern", () => {
    expect(candidates(next, [prior, next], null)).toEqual([]);
    expect(candidates(next, [prior, next], "2026-11-19T12:00:00Z")).toEqual([]);
    expect(candidates(next, [prior, next], next.at)).toEqual([]);
    expect(candidates({ ...next, sameIssue: false })).toEqual([]);
    expect(candidates({ ...next, side: "R" })).toEqual([]);
    expect(candidates({ ...next, continuesId: null })).toEqual([]);
  });
  it("does not trigger on small changes, unchanged feedback or warning signs", () => {
    expect(candidates({ ...next, score: 5 })).toEqual([]);
    expect(candidates({ ...next, change: "same" })).toEqual([]);
    expect(candidates({ ...next, feel: ["weak"] })).toEqual([]);
    expect(candidates({ ...next, impact: "stopped" })).toEqual([]);
  });
  it("does not reuse an earlier improvement after conflicting newer feedback", () => {
    const later: PainEntry = { ...next, id: "later", at: "2026-11-28T20:00:00Z", change: "worse" };
    expect(candidates(next, [prior, next, later])).toEqual([]);
  });
});
