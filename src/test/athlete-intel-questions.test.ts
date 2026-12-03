import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";
import { dedupeKey, resolveFacts } from "@/lib/athlete-intel/facts";
import { answerProblem, decideQuestions, meetScopedKey, type QuestionInput } from "@/lib/athlete-intel/questions";
import { gameplanIntel, meetRows, recentBodyweight, retrievedLines, uploadedMeets } from "@/lib/athlete-intel/engine-input";
import { buildRecommendations } from "@/lib/athlete-intel/findings";
import { readSource } from "@/lib/athlete-intel/read-log";
import type { Fact, Provider, RawFact, TrainingData } from "@/lib/athlete-intel/types";
import { draftGameplan } from "@/lib/competition/gameplan";
import { readAthleteInfo } from "@/lib/competition/athlete-info";
import { IPF_RULES } from "@/lib/competition/rules";

/**
 * Athlete Intelligence's questions: asked rarely, never twice, reopened only
 * when what prompted them changed, settled for the athlete on every meet,
 * answered only with what they offered, pushed once in meet week; and answers
 * that agree with each other are never a conflict.
 */
const refreshed: string[] = [];
const pushed: any[] = [];
vi.mock("@/lib/competition/worker.server", () => ({
  refreshLive: async (_sb: any, c: any) => {
    refreshed.push(c.id);
    return { before: 400, after: 400, queued: false };
  },
}));
vi.mock("@/lib/competition/load.server", () => ({
  loadLiftEvidence: async () => ({ squat: { nowKg: 150, hardSessions6w: 3 }, bench: { nowKg: 85, hardSessions6w: 3 }, deadlift: { nowKg: 180, hardSessions6w: 3 } }),
}));
vi.mock("@/lib/ai-consent/consent.server", () => ({ clientAllowsAi: async () => ({ ok: true, name: "Mel" }) }));
vi.mock("@/lib/push/push.server", () => ({ sendWebPushToUser: async (_sb: any, to: string, p: any, o: any) => void pushed.push({ to, ...p, key: o?.eventKey, urgent: o?.priority === "urgent" }) }));

const { runIntelTick } = await import("@/lib/athlete-intel/worker.server");
const { answerQuestion, afterChange, loadFacts, dailyQuestions } = await import("@/lib/athlete-intel/intel.server");

const TODAY = "2026-11-26";

/* ------------------------------------------------------------------ */
/* Pure                                                               */

let n = 0;
function fact(raw: Partial<RawFact> & Pick<RawFact, "kind" | "data">, over: Partial<Fact> = {}): Fact {
  const base: RawFact = { lift: null, date: null, quote: null, location: null, confidence: "high", scope: "athlete", ...raw };
  const competition_id = over.competition_id ?? (base.scope === "meet" ? "c1" : null);
  return {
    ...base,
    id: over.id ?? `f${++n}`,
    client_id: "client",
    competition_id,
    source_id: "s1",
    provider: "primary_coach" as Provider,
    provider_name: "Shaina",
    basis: "source",
    status: "active",
    dedupe_key: dedupeKey({ ...base, scope: base.scope }, competition_id),
    received_at: "2026-11-20T15:00:00Z",
    ...over,
  };
}
/** what a note becomes once stored (one source, its provider) */
const fromNote = (text: string, over: Partial<Fact> = {}) =>
  readSource({ kind: "text", name: null, text }, { today: TODAY, declared: [] }).facts.map((r) => fact(r as any, over));
const active = (facts: Fact[]) => {
  const r = resolveFacts(facts);
  return facts.filter((f) => r.status.get(f.id) === "active");
};
const qBase = (over: Partial<QuestionInput> = {}): QuestionInput => ({
  today: TODAY,
  meet: { id: "c1", date: "2026-12-12", incrementKg: 2.5 },
  facts: [],
  conflicts: [],
  sources: [],
  app: {},
  meetBestKg: {},
  attemptsSetBy: {},
  coachContactOk: true,
  athleteReachable: true,
  settled: [],
  ...over,
});
const withConflicts = (facts: Fact[], over: Partial<QuestionInput> = {}) => qBase({ facts: active(facts), conflicts: resolveFacts(facts).conflicts, ...over });

describe("answers said in pieces are one answer, never a conflict", () => {
  const NOTE = "Openers: squat 170, bench 105, deadlift 200\nSquat attempts 170/180/187.5\nSquat:\nRack 9\nSafeties 4";

  it("an opener on its own and the whole plan with that opener: the plan is used, nothing is asked", () => {
    const facts = fromNote(NOTE);
    const squatPlans = facts.filter((f) => f.kind === "attempt_plan" && f.lift === "squat");
    expect(squatPlans.map((f) => [(f.data as any).opener, (f.data as any).second, (f.data as any).third])).toEqual(
      expect.arrayContaining([
        [170, null, null],
        [170, 180, 187.5],
      ]),
    );
    const r = resolveFacts(facts);
    expect(r.conflicts).toEqual([]);
    const openerOnly = squatPlans.find((f) => (f.data as any).second == null)!;
    expect(r.status.get(openerOnly.id)).toBe("superseded");
    expect(r.why.get(openerOnly.id)).toBe("A fuller version on file covers it");
    expect(decideQuestions(withConflicts(facts))).toEqual([]);
    const g = gameplanIntel(active(facts), "c1");
    expect(g.attempts.squat).toMatchObject({ opener: 170, second: 180, third: 187.5 });
    expect(g.racks.squat).toEqual({ height: "9", safety: "4" });
    // the draft keeps their coach's plan, never "two plans disagree"
    const draft = draftGameplan({ rules: IPF_RULES, info: readAthleteInfo({}), athlete: { name: "Mel" }, intel: { ...g, conflicts: [] } });
    expect(draft.attempts.squat).toMatchObject({ opener: 170, second: 180, third: 187.5, status: "confirmed", source: "existing_coach" });
  });

  it("rack, safeties and blocks on their own lines are all kept", () => {
    const facts = fromNote("Bench:\nRack 4\nSafeties 2\nFoot blocks 1");
    expect(resolveFacts(facts).conflicts).toEqual([]);
    expect(decideQuestions(withConflicts(facts))).toEqual([]);
    expect(gameplanIntel(active(facts), "c1").racks.bench).toEqual({ height: "4", safety: "2", footBlocks: "1" });
  });

  it("two rack heights that disagree are still one question, and the part both agree with stays", () => {
    const a = fact({ kind: "equipment", lift: "squat", data: { rackHeight: "9", safety: null, footBlocks: null, gear: [], text: null } });
    const b = fact({ kind: "equipment", lift: "squat", data: { rackHeight: null, safety: "4", footBlocks: null, gear: [], text: null } });
    const c = fact({ kind: "equipment", lift: "squat", data: { rackHeight: "10", safety: null, footBlocks: null, gear: [], text: null } });
    expect(resolveFacts([a, c]).conflicts).toHaveLength(1);
    const r = resolveFacts([a, b, c]);
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts[0].facts.map((f) => f.id).sort()).toEqual([a.id, c.id].sort());
    expect(r.status.get(b.id)).toBe("active");
    const q = decideQuestions(withConflicts([a, b, c]));
    expect(q.map((x) => x.key)).toEqual(["conflict:rack:squat"]);
    // the gameplan never picks a rack height nobody settled, and keeps the safeties
    expect(gameplanIntel([a, b, c], "c1").racks.squat).toEqual({ height: null, safety: "4" });
  });

  it("two different openers from the same note are still a conflict", () => {
    const a = fact({ kind: "attempt_plan", lift: "squat", scope: "meet", data: { opener: 170, second: null, third: null } });
    const b = fact({ kind: "attempt_plan", lift: "squat", scope: "meet", data: { opener: 172.5, second: 182.5, third: 190 } });
    expect(resolveFacts([a, b]).conflicts).toHaveLength(1);
    expect(decideQuestions(withConflicts([a, b])).map((x) => x.key)).toEqual(["conflict:attempts:c1:squat"]);
  });
});

describe("a conflict nothing settled is never decided downstream", () => {
  it("two warm-up ladders nothing tells apart: the draft builds its own, never one of theirs as confirmed", () => {
    const a = fact({ kind: "warmup", lift: "squat", data: { rows: [{ kg: 60, pct: null, reps: 5 }, { kg: 100, pct: null, reps: 3 }, { kg: 140, pct: null, reps: 1 }] } });
    const b = fact({ kind: "warmup", lift: "squat", data: { rows: [{ kg: 70, pct: null, reps: 5 }, { kg: 110, pct: null, reps: 3 }, { kg: 150, pct: null, reps: 1 }] } });
    expect(resolveFacts([a, b]).conflicts).toHaveLength(1);
    const g = gameplanIntel([a, b], "c1");
    expect(g.warmups.squat).toBeUndefined();
    const draft = draftGameplan({ rules: IPF_RULES, info: readAthleteInfo({ attemptsBy: "me", attempts: { squat: [170, 180, 187.5] } }), athlete: { name: "Mel" }, intel: { ...g, conflicts: [] } });
    expect(draft.warmups.squat!.status).toBe("recommended");
    // one ladder: it's theirs
    expect(gameplanIntel([a], "c1").warmups.squat!.rows[2].kg).toBe(140);
  });

  it("a disputed attempt plan is never offered as a recommendation for an approved plan", () => {
    const a = fact({ kind: "attempt_plan", lift: "bench", scope: "meet", data: { opener: 100, second: 105, third: 110 } });
    const b = fact({ kind: "attempt_plan", lift: "bench", scope: "meet", data: { opener: 105, second: 110, third: 115 } }, { source_id: "s2", received_at: "2026-11-20T15:30:00Z" });
    const g = gameplanIntel([a, b], "c1");
    expect(g.attempts.bench).toBeUndefined();
    const approved = draftGameplan({ rules: IPF_RULES, info: readAthleteInfo({ targets: { bench: 120 } }), athlete: { name: "Mel" } });
    expect(buildRecommendations(g, approved).map((r) => r.key)).not.toContain("attempts:bench");
    // once one is settled, it's used
    expect(gameplanIntel([b], "c1").attempts.bench).toMatchObject({ opener: 105 });
  });

  it("the same meet uploaded twice a day apart is one meet; two results for one date nothing tells apart are neither", () => {
    const m = (date: string, s: number, b: number, d: number, over: Partial<Fact> = {}) =>
      fact({ kind: "meet", date, data: { name: "Provincials", federation: "CPU", weightClass: 63, bodyweightKg: 62.4, squat: s, bench: b, deadlift: d, total: s + b + d, place: 1, attempts: null } as any }, over);
    const day1 = m("2026-10-04", 150, 85, 180);
    const day2 = m("2026-10-05", 150, 85, 180, { source_id: "s2", received_at: "2026-11-22T10:00:00Z" });
    expect(meetRows([day1, day2])).toHaveLength(1);
    expect(retrievedLines([day1, day2], 2)[0]).toMatch(/1 meet\b/);
    const x = m("2026-09-12", 140, 80, 170);
    const y = m("2026-09-12", 145, 80, 170, { source_id: "s2", received_at: "2026-11-20T15:20:00Z" });
    expect(resolveFacts([x, y]).conflicts).toHaveLength(1);
    expect(meetRows([x, y])).toEqual([]);
    const kept = uploadedMeets([day1, day2, x, y]);
    expect(kept).toHaveLength(1);
    expect(kept[0].date).toMatch(/^2026-10-0[45]$/);
    // the same date, the same lifts, once in a coach's note and once in a results file: one meet
    expect(meetRows([x, { ...x, id: "x-again", source_id: "s3" }])).toHaveLength(1);
  });

  it("two bodyweights for one day nothing tells apart: neither stands in for a weigh-in", () => {
    const a = fact({ kind: "bodyweight", date: "2026-11-24", data: { kg: 74.1 } });
    const b = fact({ kind: "bodyweight", date: "2026-11-24", data: { kg: 76.3 } }, { source_id: "s2", received_at: "2026-11-20T15:10:00Z" });
    expect(recentBodyweight([a, b], TODAY)).toBeNull();
    expect(recentBodyweight([a], TODAY)).toEqual({ kg: 74.1, date: "2026-11-24" });
  });
});

describe("never asked twice, asked again only when it changed", () => {
  it("an answered conflict comes back only when the plans that disagree are different ones; every other answer is final", () => {
    const a = fact({ kind: "attempt_plan", lift: "bench", scope: "meet", data: { opener: 100, second: 105, third: 110 } });
    const b = fact({ kind: "attempt_plan", lift: "bench", scope: "meet", data: { opener: 105, second: 110, third: 115 } }, { source_id: "s2", received_at: "2026-11-20T15:30:00Z" });
    const input = withConflicts([a, b]);
    const [q] = decideQuestions(input);
    expect(decideQuestions({ ...input, settled: [{ key: q.key, fingerprint: q.fingerprint, status: "answered" }] })).toEqual([]);
    expect(decideQuestions({ ...input, settled: [{ key: q.key, fingerprint: "an-older-pair", status: "answered" }] }).map((x) => x.key)).toEqual([q.key]);
    // a non-conflict answer is final whatever changed
    const single = qBase({ facts: [fact({ kind: "risk", lift: "squat", date: "2026-11-18", data: { text: "hip pain", place: "hip", status: "unknown" } })] });
    const [rq] = decideQuestions(single);
    expect(decideQuestions({ ...single, settled: [{ key: rq.key, fingerprint: "old", status: "answered" }] })).toEqual([]);
  });

  it("settled on one meet holds on all of them when the question isn't about one meet", () => {
    expect(meetScopedKey("conflict:attempts:c1:squat")).toBe(true);
    expect(meetScopedKey("conflict:onboarding:c1:bench")).toBe(true);
    expect(meetScopedKey("completion:s1")).toBe(false);
    expect(meetScopedKey("conflict:rack:squat")).toBe(false);
    // several rows for one key (one per meet): any that settles it settles it
    const pain = fact({ kind: "risk", lift: "squat", date: "2026-11-18", data: { text: "hip pain", place: "hip", status: "unknown" } });
    const input = qBase({ facts: [pain] });
    const [q] = decideQuestions(input);
    const settled = [
      { key: q.key, fingerprint: "old", status: "dismissed" as const },
      { key: q.key, fingerprint: q.fingerprint, status: "dismissed" as const },
    ];
    expect(decideQuestions({ ...input, settled })).toEqual([]);
    expect(decideQuestions({ ...input, settled: [...settled].reverse() })).toEqual([]);
  });
});

describe("a pain question is about the note, never about its answer", () => {
  const note = fact({ kind: "risk", lift: "squat", date: "2026-11-18", data: { text: "left hip pain on squats", place: "left hip", status: "unknown" } });
  const answered = { key: `risk:${note.dedupe_key}`, fingerprint: "x", status: "answered" as const };
  const answer = (status: "current" | "resolved", over: Partial<Fact> = {}) =>
    fact({ kind: "risk", lift: "squat", date: TODAY, data: { text: "Still there, manageable", place: "left hip", status } }, { basis: "answer", provider: "handler", provider_name: null, ...over });

  it("answering 'still there, manageable' raises nothing new", () => {
    expect(decideQuestions(qBase({ facts: [note, answer("current")], settled: [answered] }))).toEqual([]);
  });

  it("an earlier note on the same place is settled by the answer too; a new note after it is asked", () => {
    const earlier = fact({ kind: "risk", lift: "squat", date: "2026-11-20", data: { text: "hip still sore on squats", place: "left hip", status: "unknown" } });
    expect(decideQuestions(qBase({ facts: [note, earlier, answer("current")], settled: [answered] }))).toEqual([]);
    const later = fact({ kind: "risk", lift: "squat", date: TODAY, data: { text: "hip flared up again", place: "left hip", status: "unknown" } }, { received_at: "2026-11-26T20:00:00Z" });
    // dated the same day as the answer: it can't be told apart, so the answer settles it; the next day it's asked
    expect(decideQuestions(qBase({ facts: [note, answer("current"), later], settled: [answered] }))).toEqual([]);
    const tomorrow = { ...later, id: "later2", date: "2026-11-27", dedupe_key: "r|2026-11-27|hip flared up again|unknown" };
    expect(decideQuestions(qBase({ today: "2026-11-27", facts: [note, answer("current"), tomorrow], settled: [answered] })).map((q) => q.key)).toEqual([
      `risk:${tomorrow.dedupe_key}`,
    ]);
  });

  it("an answer about one place never settles a different place on the same lift", () => {
    const knee = fact({ kind: "risk", lift: "squat", date: "2026-11-20", data: { text: "knee pain on squats", place: "knee", status: "unknown" } });
    expect(decideQuestions(qBase({ facts: [note, knee, answer("current")], settled: [answered] })).map((q) => q.key)).toEqual([`risk:${knee.dedupe_key}`]);
  });

  it("a coach's correction of a note is still asked about (it's the only copy of that note)", () => {
    const corrected = fact({ kind: "risk", lift: "squat", date: "2026-11-18", data: { text: "left hip pain on squats and deadlifts", place: "left hip", status: "unknown" } }, { basis: "coach" });
    expect(decideQuestions(qBase({ facts: [corrected] }))).toHaveLength(1);
  });
});

describe("the athlete's own word on pain in the app counts before asking", () => {
  const note = fact({ kind: "risk", lift: "squat", date: "2026-11-20", data: { text: "left knee pain on squats", place: "left knee", status: "unknown" } });

  it("a report of that knee in the app since the note: nothing to ask", () => {
    expect(decideQuestions(qBase({ facts: [note], appPain: [{ region: "knee", side: "L", date: "2026-11-24" }] }))).toEqual([]);
    expect(decideQuestions(qBase({ facts: [note], appPain: [{ region: "knee", side: null, date: "2026-11-24" }] }))).toEqual([]);
  });

  it("an older report, the other knee, or no report: still asked", () => {
    expect(decideQuestions(qBase({ facts: [note], appPain: [{ region: "knee", side: "L", date: "2026-11-18" }] }))).toHaveLength(1);
    expect(decideQuestions(qBase({ facts: [note], appPain: [{ region: "knee", side: "R", date: "2026-11-24" }] }))).toHaveLength(1);
    expect(decideQuestions(qBase({ facts: [note], appPain: [{ region: "low_back", side: null, date: "2026-11-24" }] }))).toHaveLength(1);
    expect(decideQuestions(qBase({ facts: [note] }))).toHaveLength(1);
  });
});

describe("an answer has to fit the question as it is now", () => {
  const choice = { kind: "choice", options: [{ value: "f1" }, { value: "f2" }, { value: "unknown" }] };
  it("checks it against the options, the conflict's facts, a date and a weight", () => {
    expect(answerProblem(choice, { value: "f1" }, { key: "conflict:attempts:c1:squat", factIds: ["f1", "f2"] })).toBeNull();
    expect(answerProblem(choice, { value: "x" }, { key: "conflict:attempts:c1:squat", factIds: ["f1", "f2"] })).toMatch(/changed/);
    expect(answerProblem(choice, { value: "f1" }, { key: "conflict:attempts:c1:squat", factIds: ["f2", "f3"] })).toMatch(/changed/);
    expect(answerProblem(choice, { value: "unknown" }, { key: "conflict:attempts:c1:squat", factIds: [] })).toBeNull();
    expect(answerProblem({ kind: "date" }, { value: "date", date: "2026-10-05" }, { key: "start_date:s1" })).toBeNull();
    expect(answerProblem({ kind: "date" }, { value: "date", date: null }, { key: "start_date:s1" })).toBe("Pick a date");
    expect(answerProblem({ kind: "date" }, { value: "2026-10-05" }, { key: "start_date:s1" })).toBe("Pick a date");
    const single = { kind: "choice", options: [{ value: "yes" }, { value: "other" }, { value: "no" }, { value: "unknown" }] };
    expect(answerProblem(single, { value: "other", number: null }, { key: "single:x" })).toBe("Enter the weight");
    expect(answerProblem(single, { value: "other", number: 195 }, { key: "single:x" })).toBeNull();
    expect(answerProblem({ kind: "unit", options: [{ value: "kg" }, { value: "lb" }] }, { value: "stone" }, { key: "unit:s1" })).toMatch(/changed/);
  });
});

describe("wiring", () => {
  it("the share link answers only what it shows, and the daily scan decides questions again", () => {
    const fns = readFileSync("src/lib/athlete-intel/intel.functions.ts", "utf8");
    const share = fns.slice(fns.indexOf("export const answerShareFn"), fns.indexOf("export const answerShareFn") + 1400);
    expect(share).toMatch(/row\.competition_id && q\.competition_id !== row\.competition_id/);
    expect(share).toMatch(/q\.visible_from > s\.todayWinnipeg\(\)/);
    expect(share).toMatch(/data\.value === "unknown"/);
    const worker = readFileSync("src/lib/competition/worker.server.ts", "utf8");
    expect(worker.slice(worker.indexOf('if (opts.scan === "daily")'))).toMatch(/dailyQuestions\(sb/);
  });
});

/* ------------------------------------------------------------------ */
/* On the database                                                    */

const CLIENT = "client-mel";
const COMP = "comp-prov";
const NATS = "comp-nats";
let db: FakeDb;
let t = 0;
const source = (id: string, over: Record<string, any>) => {
  t++;
  db.rows("athlete_intel_sources").push({
    id,
    client_id: CLIENT,
    competition_id: COMP,
    kind: "text",
    file_name: null,
    file_path: null,
    provider: "primary_coach",
    provider_name: "Shaina",
    purposes: [],
    detected_purposes: [],
    status: "queued",
    attempts: 0,
    created_at: `2026-11-2${Math.min(5, t)}T1${t}:00:00Z`,
    updated_at: new Date().toISOString(),
    ...over,
  });
};
let fid = 0;
/** a fact stored straight on a source (the way storeFacts writes one) */
const putFact = (raw: Partial<RawFact> & Pick<RawFact, "kind" | "data">, over: Record<string, any> = {}) => {
  const base = { lift: null, date: null, scope: "athlete", ...raw } as any;
  const row = {
    id: `fact-${++fid}`,
    client_id: CLIENT,
    competition_id: null,
    source_id: "s1",
    kind: base.kind,
    lift: base.lift,
    date: base.date,
    data: base.data,
    quote: null,
    location: null,
    confidence: "high",
    scope: base.scope,
    provider: "primary_coach",
    provider_name: "Shaina",
    basis: "source",
    status: "active",
    dedupe_key: dedupeKey(base, null),
    received_at: "2026-11-20T15:00:00Z",
    created_at: new Date().toISOString(),
    ...over,
  };
  db.rows("athlete_intel_facts").push(row);
  return row;
};
const heavySet = (date: string, kg: number): Pick<RawFact, "kind" | "data" | "lift" | "date"> => ({
  kind: "training",
  lift: "squat",
  date,
  data: { exercise: "Comp Squat", standard: "competition", sets: 1, reps: 1, load: kg, unit: "kg", loadKg: kg, pct: null, rpe: 9, rir: null, completion: "unknown" } as TrainingData,
});
const qs = () => db.rows("athlete_intel_questions");
const openQs = () => qs().filter((q) => q.status === "open");
const handler = { userId: "handler-1", role: "handler" as const };

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-26T18:00:00Z"));
});
afterAll(() => vi.useRealTimers());

beforeEach(() => {
  refreshed.length = 0;
  pushed.length = 0;
  t = 0;
  db = new FakeDb(
    {
      clients: [{ id: CLIENT, first_name: "Mel", user_id: null, assigned_coach_id: null, preferred_weight_unit: "kg", weight_unit_confirmed_at: "2026-01-01" }],
      competitions: [{ id: COMP, client_id: CLIENT, name: "Provincials", meet_date: "2026-12-12", status: "upcoming", federation: "CPU", rules: null, athlete_info: {} }],
      competition_handling: [{ id: "h1", competition_id: COMP, client_id: CLIENT, handler_user_id: "handler-1", status: "preparing", share_with_coach: "yes" }],
    },
    {
      athlete_intel_facts: [["client_id", "dedupe_key"]],
      athlete_intel_questions: [["client_id", "competition_id", "key"]],
    },
  );
});

describe("a closed question raised again is reopened, never silently ignored", () => {
  it("a skip holds until what prompted it changes, then the same question is open again", async () => {
    source("s1", { kind: "xlsx", file_name: "Block 3.xlsx", status: "ready" });
    putFact(heavySet("2026-11-20", 205));
    await afterChange(db as any, CLIENT);
    const [q] = openQs();
    expect(q.key).toBe("completion:s1");
    const asked = q.fingerprint;
    await answerQuestion(db as any, q, { value: "unknown" }, handler);
    expect(qs().find((x) => x.id === q.id)!.status).toBe("dismissed");
    // nothing changed: the skip holds
    await afterChange(db as any, CLIENT);
    expect(openQs()).toEqual([]);
    // another unknown heavy single in the same file: what prompted it changed
    putFact(heavySet("2026-11-22", 207.5));
    await afterChange(db as any, CLIENT);
    const again = openQs();
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ id: q.id, status: "open", answer: null, answered_at: null });
    expect(again[0].fingerprint).not.toBe(asked);
    expect(db.rows("athlete_intel_events").some((e) => e.action === "question_raised" && e.detail.reopened && e.detail.previous === "dismissed")).toBe(true);
  });

  it("a conflict settled by a newer upload comes back when that upload is deleted", async () => {
    source("s1", { source_text: "Openers: squat 140, bench 75, deadlift 175" });
    await runIntelTick(db as any, "s1");
    source("s2", { source_text: "Openers: squat 142.5, bench 75, deadlift 175", created_at: "2026-11-21T10:20:00Z" });
    await runIntelTick(db as any, "s2");
    const [q] = openQs();
    expect(q.key).toBe(`conflict:attempts:${COMP}:squat`);
    source("s3", { source_text: "Openers: squat 145, bench 75, deadlift 175", created_at: "2026-11-24T12:00:00Z" });
    await runIntelTick(db as any, "s3");
    expect(qs().find((x) => x.id === q.id)!.status).toBe("resolved");
    db.rows("athlete_intel_sources").find((s) => s.id === "s3")!.status = "deleted";
    await afterChange(db as any, CLIENT);
    expect(openQs().map((x) => x.id)).toEqual([q.id]);
  });

  it("an answered conflict is asked again when a new plan disagrees with the one kept", async () => {
    source("s1", { source_text: "Openers: squat 140, bench 75, deadlift 175" });
    await runIntelTick(db as any, "s1");
    source("s2", { source_text: "Openers: squat 142.5, bench 75, deadlift 175", created_at: "2026-11-21T10:20:00Z" });
    await runIntelTick(db as any, "s2");
    const [q] = openQs();
    const keep = db.rows("athlete_intel_facts").find((f) => f.kind === "attempt_plan" && f.lift === "squat" && f.source_id === "s2")!.id;
    await answerQuestion(db as any, q, { value: keep }, handler);
    expect(openQs()).toEqual([]);
    await afterChange(db as any, CLIENT);
    expect(openQs()).toEqual([]);
    // a third plan uploaded minutes from the kept one: nothing tells them apart
    source("s4", { source_text: "Openers: squat 147.5, bench 75, deadlift 175", created_at: "2026-11-21T10:40:00Z" });
    await runIntelTick(db as any, "s4");
    const [again] = openQs();
    expect(again.id).toBe(q.id);
    const s4 = db.rows("athlete_intel_facts").find((f) => f.kind === "attempt_plan" && f.lift === "squat" && f.source_id === "s4")!.id;
    expect(again.fact_ids.sort()).toEqual([keep, s4].sort());
  });
});

describe("a question that isn't about one meet is asked once for the athlete", () => {
  beforeEach(() => {
    db.rows("competitions").push({ id: NATS, client_id: CLIENT, name: "Nationals", meet_date: "2027-01-09", status: "upcoming", federation: "CPU", rules: null, athlete_info: {} });
  });

  it("a skip on one meet closes it on the other, and it isn't raised there again", async () => {
    source("s1", { kind: "xlsx", file_name: "Block 3.xlsx", status: "ready" });
    putFact(heavySet("2026-11-20", 205));
    await afterChange(db as any, CLIENT);
    expect(openQs().map((q) => q.competition_id).sort()).toEqual([COMP, NATS].sort());
    await answerQuestion(db as any, openQs().find((q) => q.competition_id === COMP)!, { value: "unknown" }, handler);
    expect(openQs()).toEqual([]);
    expect(qs().every((q) => q.status === "dismissed")).toBe(true);
    await afterChange(db as any, CLIENT);
    expect(openQs()).toEqual([]);
  });

  it("a 'No' that writes no fact holds on every meet", async () => {
    source("s1", { kind: "xlsx", file_name: "Block 3.xlsx", status: "ready" });
    putFact({ ...heavySet("2026-11-20", 190), lift: "deadlift", data: { ...(heavySet("2026-11-20", 190).data as TrainingData), exercise: "Deadlift", completion: "prescribed" } });
    await afterChange(db as any, CLIENT);
    const single = openQs().filter((q) => q.key.startsWith("single:"));
    expect(single).toHaveLength(2);
    await answerQuestion(db as any, single[0], { value: "no" }, handler);
    expect(openQs()).toEqual([]);
    await afterChange(db as any, CLIENT);
    expect(openQs()).toEqual([]);
  });
});

describe("answering a pain question", () => {
  it("'still there, manageable' settles it: nothing new is asked, and the answer is the handler's, not the note's author", async () => {
    source("s1", { kind: "text", status: "ready" });
    putFact({ kind: "risk", lift: "squat", date: "2026-11-20", data: { text: "left hip pain on squats", place: "left hip", status: "unknown" } });
    await afterChange(db as any, CLIENT);
    const [q] = openQs();
    expect(q.key.startsWith("risk:")).toBe(true);
    await answerQuestion(db as any, q, { value: "manageable" }, handler);
    expect(openQs()).toEqual([]);
    const ans = (await loadFacts(db as any, CLIENT)).find((f) => f.kind === "risk" && f.basis === "answer")!;
    expect(ans).toMatchObject({ provider: "handler", provider_name: null });
    await afterChange(db as any, CLIENT);
    expect(openQs()).toEqual([]);
  });

  it("isn't asked when the athlete reported that place in the app since the note", async () => {
    source("s1", { kind: "text", status: "ready" });
    putFact({ kind: "risk", lift: "squat", date: "2026-11-20", data: { text: "left knee pain on squats", place: "left knee", status: "unknown" } });
    db.rows("pain_reports").push({ id: "pr-1", client_id: CLIENT, reported_on: "2026-11-24", reported_at: "2026-11-24T18:00:00Z", source: "review", region: "knee", side: "L", severity: "mild", score: 3 });
    await afterChange(db as any, CLIENT);
    expect(openQs()).toEqual([]);
    // without it, it's asked
    db.rows("pain_reports").length = 0;
    await afterChange(db as any, CLIENT);
    expect(openQs()).toHaveLength(1);
  });
});

describe("an answer is checked before anything is written", () => {
  it("a value the question didn't offer changes nothing and leaves it open", async () => {
    source("s1", { source_text: "Openers: squat 140, bench 75, deadlift 175" });
    await runIntelTick(db as any, "s1");
    source("s2", { source_text: "Openers: squat 142.5, bench 75, deadlift 175", created_at: "2026-11-21T10:20:00Z" });
    await runIntelTick(db as any, "s2");
    const [q] = openQs();
    await expect(answerQuestion(db as any, q, { value: "x" }, handler)).rejects.toThrow(/changed/);
    await expect(answerQuestion(db as any, q, { value: "fact-not-in-this-question" }, handler)).rejects.toThrow(/changed/);
    expect(qs().find((x) => x.id === q.id)!.status).toBe("open");
    const squat = (await loadFacts(db as any, CLIENT)).filter((f) => f.kind === "attempt_plan" && f.lift === "squat");
    expect(squat).toHaveLength(2);
    // answered once; a second tap applies nothing
    await answerQuestion(db as any, q, { value: q.fact_ids[0] }, handler);
    expect(await answerQuestion(db as any, q, { value: q.fact_ids[1] }, handler)).toEqual({ already: true });
    const left = (await loadFacts(db as any, CLIENT)).filter((f) => f.kind === "attempt_plan" && f.lift === "squat");
    expect(left.map((f) => f.id)).toEqual([q.fact_ids[0]]);
  });
});

describe("the daily look at questions", () => {
  it("a question raised weeks out pushes the handler once its meet is within a week, and only once", async () => {
    source("s1", { source_text: "Openers: squat 140, bench 75, deadlift 175" });
    await runIntelTick(db as any, "s1");
    source("s2", { source_text: "Openers: squat 142.5, bench 75, deadlift 175", created_at: "2026-11-21T10:20:00Z" });
    await runIntelTick(db as any, "s2");
    expect(openQs()).toHaveLength(1);
    expect(pushed).toEqual([]);
    const r = await dailyQuestions(db as any, { today: "2026-12-07" });
    expect(r.synced).toBe(1);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatchObject({ to: "handler-1", title: "One thing to confirm before the meet" });
    expect(pushed[0].key).toBe(`intel_q:${CLIENT}:${openQs()[0].key}:${openQs()[0].fingerprint}`);
    expect(openQs()[0].notified_at).toBeTruthy();
    await dailyQuestions(db as any, { today: "2026-12-08" });
    expect(pushed).toHaveLength(1);
  });

  it("a question on a meet that was cancelled closes by itself", async () => {
    source("s1", { source_text: "Openers: squat 140, bench 75, deadlift 175" });
    await runIntelTick(db as any, "s1");
    source("s2", { source_text: "Openers: squat 142.5, bench 75, deadlift 175", created_at: "2026-11-21T10:20:00Z" });
    await runIntelTick(db as any, "s2");
    expect(openQs()).toHaveLength(1);
    db.rows("competitions")[0].status = "cancelled";
    await dailyQuestions(db as any, { today: TODAY });
    expect(openQs()).toEqual([]);
    expect(qs()[0].status).toBe("resolved");
    expect(pushed).toEqual([]);
  });

  it("a meet that moved moves the question's window", async () => {
    source("s1", { source_text: "Openers: squat 140, bench 75, deadlift 175" });
    await runIntelTick(db as any, "s1");
    source("s2", { source_text: "Openers: squat 142.5, bench 75, deadlift 175", created_at: "2026-11-21T10:20:00Z" });
    await runIntelTick(db as any, "s2");
    expect(openQs()[0].visible_from).toBe("2026-10-31");
    db.rows("competitions")[0].meet_date = "2027-02-13";
    await dailyQuestions(db as any, { today: TODAY });
    expect(openQs()[0].visible_from).toBe("2027-01-02");
  });
});
