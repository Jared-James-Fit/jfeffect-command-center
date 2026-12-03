import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";

/**
 * Athlete Intelligence as a living record (Dec 2 2026): what the coach did
 * (corrections, dismissals, answers) survives reading a file again, replacing
 * it, deleting it and purging it; one version of a file counts at a time; a
 * file from an earlier meet that drives this one is named and openable here;
 * a file's sheet shows everything read from it; two files read at the same
 * moment both get the credit; every kind of fact can be fixed; and findings
 * and Cleo's brief read only what's current. The real server code on an
 * in-memory database; the competition re-read, AI permission and pushes are
 * stubbed, and the server functions run through their real handlers.
 */
const state = vi.hoisted(() => ({ db: null as any }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (d: unknown) => d;
    const b: any = {
      middleware: () => b,
      inputValidator: (v: (d: unknown) => unknown) => ((validate = v), b),
      handler: (h: (o: { data: any; context: any }) => unknown) => (o: { data?: unknown; context: any }) => h({ data: validate(o.data), context: o.context }),
    };
    return b;
  },
  createMiddleware: () => ({ server: () => ({}) }),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.db;
  },
}));
vi.mock("@/lib/staff-client-access.server", () => ({ assertStaffReachesClient: async () => undefined }));
vi.mock("@/lib/competition/worker.server", () => ({ refreshLive: async () => ({ before: 400, after: 400, queued: false }) }));
vi.mock("@/lib/competition/load.server", () => ({
  loadLiftEvidence: async () => ({ squat: { nowKg: 150, hardSessions6w: 3 }, bench: { nowKg: 85, hardSessions6w: 3 }, deadlift: { nowKg: 180, hardSessions6w: 3 } }),
}));
vi.mock("@/lib/ai-consent/consent.server", () => ({ clientAllowsAi: async () => ({ ok: true, name: "Mel" }) }));
vi.mock("@/lib/push/push.server", () => ({ sendWebPushToUser: async () => undefined }));

const { runIntelTick, cleanUp } = await import("@/lib/athlete-intel/worker.server");
const intel = await import("@/lib/athlete-intel/intel.server");
const { answerQuestion, loadIntel, loadFacts, correctFact, setFactDismissed, storeFacts, clearSourceFacts, startUploads } = intel;
const { sourceActionFn, getSourceFactsFn } = await import("@/lib/athlete-intel/intel.functions");
const { resolveFacts, dedupeKey } = await import("@/lib/athlete-intel/facts");
const { strengthRows } = await import("@/lib/athlete-intel/engine-input");
const { meetFileProposals } = await import("@/lib/athlete-intel/meet-files");
const { buildFindings, intelText } = await import("@/lib/athlete-intel/findings");
const { cleanCorrection } = await import("@/lib/athlete-intel/uploads");
const { canFix, fixPatch, fixStart, parseWarmupRows } = await import("@/lib/athlete-intel/fact-edit");
import type { Fact, RawFact } from "@/lib/athlete-intel/types";

const CLIENT = "client-mel";
const COMP = "comp-prov";
const COMP_A = "comp-westerns";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [S1, S2, S3, S4] = [id(1), id(2), id(3), id(4)];
const ctx = { userId: "coach-1", supabase: null };
let db: FakeDb;
let t = 0;

const source = (sid: string, over: Record<string, any>) => {
  t++;
  db.rows("athlete_intel_sources").push({
    id: sid,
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
const src = (sid: string) => db.rows("athlete_intel_sources").find((s) => s.id === sid)!;
const facts = () => db.rows("athlete_intel_facts");
const openQs = () => db.rows("athlete_intel_questions").filter((q) => q.status === "open");
const live = () => db.rows("athlete_intel_sources").filter((s) => s.status !== "deleted" && s.status !== "replaced").map((s) => s.id).sort();
const tick = (sid: string) => runIntelTick(db as any, sid);
const readAgain = async (sid: string) => {
  src(sid).status = "queued";
  return tick(sid);
};
const backers = (f: any) => [f.source_id, ...(f.also_sources ?? [])];

const LOG = {
  name: "Mel block 3",
  rows: [
    ["Date", "Exercise", "Sets", "Reps", "Prescribed load (kg)", "RPE target", "Actual load", "Actual RPE"],
    ["Nov 16", "Comp Squat", "1", "2", "150", "8", "152.5", "8.5"],
    ["", "Comp Squat", "3", "4", "135", "7", "135", "7"],
    ["", "Paused Bench", "3", "3", "80", "8", "", ""],
    ["Nov 18", "Deadlift", "1", "1", "160", "7", "", ""],
  ],
};
const HEAVY = { ...LOG, rows: LOG.rows.map((r) => (r[1] === "Deadlift" ? ["Nov 18", "Deadlift", "1", "1", "190", "9", "", ""] : r)) };
/** the same program a week on: everything that was in it, and one more completed squat day */
const LATER = { ...HEAVY, rows: [...HEAVY.rows, ["Nov 23", "Comp Squat", "2", "3", "140", "7", "140", "7"]] };

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-26T18:00:00Z"));
});
afterAll(() => vi.useRealTimers());

beforeEach(() => {
  t = 0;
  db = new FakeDb(
    {
      clients: [{ id: CLIENT, first_name: "Mel", user_id: null, assigned_coach_id: null, preferred_weight_unit: "kg", weight_unit_confirmed_at: "2026-01-01" }],
      competitions: [
        { id: COMP, client_id: CLIENT, name: "Provincials", meet_date: "2026-12-12", status: "upcoming", federation: "CPU", rules: null, athlete_info: {}, weigh_in_at: "08:00" },
        { id: COMP_A, client_id: CLIENT, name: "Westerns", meet_date: "2026-09-12", status: "completed", federation: "CPU", rules: null, athlete_info: {} },
      ],
      competition_handling: [{ id: "h1", competition_id: COMP, client_id: CLIENT, handler_user_id: "handler-1", status: "preparing", share_with_coach: "yes" }],
    },
    {
      athlete_intel_facts: [["client_id", "dedupe_key"]],
      athlete_intel_questions: [["client_id", "competition_id", "key"]],
    },
  );
  state.db = db;
});

/* ------------------------------------------------------------------ */

describe("reading a file again never undoes what the coach did (F02)", () => {
  it("a correction, a dismissal and the fact ids all survive Read again; the set counts once", async () => {
    source(S1, { kind: "xlsx", file_name: "log.xlsx", sheets: [LOG] });
    await tick(S1);
    const top = facts().find((f) => f.lift === "squat" && f.data.loadKg === 152.5)!;
    const backoff = facts().find((f) => f.lift === "squat" && f.data.loadKg === 135)!;
    await correctFact(db as any, top.id, { ...top.data, loadKg: 150, load: 150 }, {}, "coach-1");
    await setFactDismissed(db as any, backoff.id, true, "coach-1");
    const before = facts().filter((f) => f.basis === "source").map((f) => f.id).sort();

    expect((await readAgain(S1)).status).toBe("ready");

    expect(facts().filter((f) => f.basis === "source").map((f) => f.id).sort()).toEqual(before);
    expect(facts().find((f) => f.id === top.id)!.status).toBe("dismissed");
    expect(facts().find((f) => f.id === backoff.id)!.status).toBe("dismissed");
    expect(facts().find((f) => f.basis === "coach")!.corrects_id).toBe(top.id);
    const sets = strengthRows(await loadFacts(db as any, CLIENT));
    expect(sets.map((r) => Math.round((r.load / 2.2046226218) * 10) / 10)).toEqual([150]);
  });

  it("an answered conflict's loser stays dismissed when its file is read again, and nothing is disputed", async () => {
    source(S1, { source_text: "Openers: squat 140, bench 75, deadlift 175" });
    await tick(S1);
    source(S2, { source_text: "Openers: squat 142.5, bench 75, deadlift 175", created_at: "2026-11-21T10:20:00Z" });
    await tick(S2);
    const q = openQs()[0];
    expect(q.key).toBe(`conflict:attempts:${COMP}:squat`);
    const [lose, keep] = q.fact_ids;
    await answerQuestion(db as any, q, { value: keep }, { userId: "handler-1", role: "handler" });
    const loserSource = facts().find((f) => f.id === lose)!.source_id;
    await readAgain(loserSource);
    expect(facts().find((f) => f.id === lose)!.status).toBe("dismissed");
    expect(resolveFacts(await loadFacts(db as any, CLIENT)).conflicts).toEqual([]);
    expect(openQs()).toEqual([]);
  });

  it("a meet detail the coach corrected isn't proposed again after its file is cleared and re-stored", async () => {
    source(S1, { status: "ready" });
    const raw: RawFact = {
      kind: "note",
      lift: null,
      date: null,
      data: { text: "Weigh-in: 07:00", meetLogistics: { field: "weigh_in_at", value: "07:00" } },
      quote: "Weigh-ins start 7:00",
      location: null,
      confidence: "high",
      scope: "meet",
    };
    await storeFacts(db as any, src(S1), [raw], null);
    Object.assign(facts()[0], { status: "dismissed", status_reason: "The coach confirmed another value" });
    // the old worker cleared a source before storing it again
    await clearSourceFacts(db as any, S1, CLIENT);
    await storeFacts(db as any, src(S1), [raw], null);
    expect(facts()).toHaveLength(1);
    expect(facts()[0].status).toBe("dismissed");
    const all = await loadFacts(db as any, CLIENT, ["active", "superseded", "dismissed"]);
    expect(meetFileProposals(all, [src(S1)], db.rows("competitions")[0])).toEqual([]);
  });

  it("a new name for who it's from relabels what was read, with no new read; a new provider reads it again", async () => {
    source(S1, { kind: "xlsx", file_name: "log.xlsx", sheets: [LOG] });
    await tick(S1);
    await sourceActionFn({ data: { sourceId: S1, action: "update", provider: "primary_coach", providerName: "Coach Sam", context: null }, context: ctx } as any);
    expect(src(S1).status).toBe("ready");
    expect(facts().every((f) => f.provider_name === "Coach Sam")).toBe(true);
    await sourceActionFn({ data: { sourceId: S1, action: "update", provider: "athlete", providerName: null }, context: ctx } as any);
    expect(src(S1).status).toBe("queued");
  });
});

/* ------------------------------------------------------------------ */

describe("deleting and purging a file keeps what other files also said (F22)", () => {
  it("after a 30-day purge the facts another file also gave, and the coach's correction of one, stay", async () => {
    db.cascades.push({ parent: "athlete_intel_sources", child: "athlete_intel_facts", col: "source_id", mode: "delete" });
    source(S1, { kind: "xlsx", file_name: "v1.xlsx", sheets: [LOG] });
    await tick(S1);
    source(S2, { kind: "xlsx", file_name: "export.xlsx", provider: "athlete", provider_name: null, sheets: [LOG] });
    await tick(S2);
    const top = facts().find((f) => f.data?.loadKg === 152.5)!;
    await correctFact(db as any, top.id, { ...top.data, loadKg: 150, load: 150 }, {}, "coach-1");
    Object.assign(src(S1), { status: "deleted", deleted_at: "2026-10-20T00:00:00Z" });
    const before = (await loadFacts(db as any, CLIENT)).map((f) => f.dedupe_key).sort();
    expect(before.some((k) => k.endsWith("|coach"))).toBe(true);

    await cleanUp(db as any);

    expect(db.rows("athlete_intel_sources").some((s) => s.id === S1)).toBe(false);
    const after = await loadFacts(db as any, CLIENT);
    expect(after.map((f) => f.dedupe_key).sort()).toEqual(before);
    // the file that's left is the one they stand on, and who it's from is that file's
    expect(after.filter((f) => f.basis === "source").every((f) => f.source_id === S2 && f.provider === "athlete")).toBe(true);
    expect(facts().every((f) => !backers(f).includes(S1))).toBe(true);
  });

  it("an id a purged file left behind never keeps a fact counting", async () => {
    source(S1, { status: "ready" });
    facts().push({ id: "f-1", client_id: CLIENT, source_id: S1, also_sources: [S2], kind: "note", data: { text: "x" }, status: "active", basis: "source", dedupe_key: "n|x", created_at: "2026-11-20T00:00:00Z" });
    expect(await loadFacts(db as any, CLIENT)).toHaveLength(1);
    src(S1).status = "deleted"; // S2 was purged: its id is still in also_sources
    expect(await loadFacts(db as any, CLIENT)).toEqual([]);
  });

  it("a deleted file uploaded again owns its facts again", async () => {
    source(S1, { kind: "xlsx", file_name: "log.xlsx", sheets: [LOG] });
    await tick(S1);
    src(S1).status = "deleted";
    source(S2, { kind: "xlsx", file_name: "log (1).xlsx", sheets: [LOG] });
    await tick(S2);
    const own = facts().filter((f) => f.basis === "source");
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((f) => f.source_id === S2 && f.also_sources.includes(S1))).toBe(true);
  });
});

/* ------------------------------------------------------------------ */

describe("one version of a file counts at a time (F41)", () => {
  it("A → B, use A again, then B again", async () => {
    source(S1, { kind: "xlsx", file_name: "v1.xlsx", sheets: [LOG] });
    await tick(S1);
    source(S2, { kind: "xlsx", file_name: "v2.xlsx", sheets: [HEAVY], replaces_id: S1 });
    await tick(S2);
    expect(live()).toEqual([S2]);
    await sourceActionFn({ data: { sourceId: S1, action: "restore_version" }, context: ctx } as any);
    expect(live()).toEqual([S1]);
    await sourceActionFn({ data: { sourceId: S2, action: "restore_version" }, context: ctx } as any);
    expect(live()).toEqual([S2]);
  });

  it("A → B → C, then A again: only A counts", async () => {
    source(S1, { kind: "xlsx", file_name: "v1.xlsx", sheets: [LOG] });
    await tick(S1);
    source(S2, { kind: "xlsx", file_name: "v2.xlsx", sheets: [HEAVY], replaces_id: S1 });
    await tick(S2);
    source(S3, { kind: "xlsx", file_name: "v3.xlsx", sheets: [LATER], replaces_id: S2 });
    await tick(S3);
    expect(live()).toEqual([S3]);
    await sourceActionFn({ data: { sourceId: S1, action: "restore_version" }, context: ctx } as any);
    expect(live()).toEqual([S1]);
    expect(src(S1).status).toBe("ready");
  });

  it("two new versions of one file: the last one read is the one that counts", async () => {
    source(S1, { kind: "xlsx", file_name: "v1.xlsx", sheets: [LOG] });
    await tick(S1);
    source(S2, { kind: "xlsx", file_name: "v2a.xlsx", sheets: [HEAVY], replaces_id: S1 });
    source(S3, { kind: "xlsx", file_name: "v2b.xlsx", sheets: [LATER], replaces_id: S1 });
    await tick(S2);
    await tick(S3);
    expect(live()).toEqual([S3]);
  });

  it("bringing back a deleted current version makes it the current one again", async () => {
    source(S1, { kind: "xlsx", file_name: "v1.xlsx", sheets: [LOG] });
    await tick(S1);
    source(S2, { kind: "xlsx", file_name: "v2.xlsx", sheets: [HEAVY], replaces_id: S1 });
    await tick(S2);
    await sourceActionFn({ data: { sourceId: S2, action: "delete" }, context: ctx } as any);
    await sourceActionFn({ data: { sourceId: S1, action: "restore_version" }, context: ctx } as any);
    expect(live()).toEqual([S1]);
    await sourceActionFn({ data: { sourceId: S2, action: "restore" }, context: ctx } as any);
    expect(live()).toEqual([S2]);
  });
});

/* ------------------------------------------------------------------ */

describe("a new version keeps the coach's work on the old one (F42)", () => {
  it("the correction and the answered single still count, nothing is asked again, and the old version still has them", async () => {
    source(S1, { kind: "xlsx", file_name: "v1.xlsx", sheets: [HEAVY] });
    await tick(S1);
    const top = facts().find((f) => f.data?.loadKg === 152.5)!;
    await correctFact(db as any, top.id, { ...top.data, loadKg: 150, load: 150 }, {}, "coach-1");
    const single = openQs().find((q) => q.key.startsWith("single:"))!;
    await answerQuestion(db as any, single, { value: "yes" }, { userId: "handler-1", role: "handler" });

    source(S2, { kind: "xlsx", file_name: "v2.xlsx", sheets: [LATER], replaces_id: S1 });
    await tick(S2);
    expect(src(S1).status).toBe("replaced");

    const now = await loadFacts(db as any, CLIENT);
    const correction = now.find((f) => f.basis === "coach")!;
    const answer = now.find((f) => f.basis === "answer")!;
    expect((correction.data as any).loadKg).toBe(150);
    expect((answer.data as any).completion).toBe("completed");
    expect(correction.also_sources).toContain(S2);
    expect(now.some((f) => f.basis === "source" && (f.data as any).loadKg === 152.5)).toBe(false);
    expect(openQs()).toEqual([]);

    await sourceActionFn({ data: { sourceId: S1, action: "restore_version" }, context: ctx } as any);
    expect((await loadFacts(db as any, CLIENT)).some((f) => f.basis === "coach")).toBe(true);
  });

  it("a new version is filed with the old one's meet and keeps its unit and start date; another athlete's file can't be replaced", async () => {
    source(S1, { competition_id: COMP_A, status: "ready", unit_answer: "lb", start_date: "2026-10-05" });
    const r = await startUploads(db as any, {
      clientId: CLIENT,
      competitionId: COMP,
      provider: "primary_coach",
      providerName: "Shaina",
      purposes: [],
      context: null,
      files: [{ name: "v2.xlsx", size: 2000, type: "", hash: null }],
      uploadedBy: "coach-1",
      viaLinkId: null,
      replacesId: S1,
    });
    const made = src(r.files[0].sourceId!);
    expect(made).toMatchObject({ competition_id: COMP_A, unit_answer: "lb", start_date: "2026-10-05", replaces_id: S1 });
    db.rows("athlete_intel_sources").push({ id: S4, client_id: "someone-else", status: "ready", created_at: "2026-11-01T00:00:00Z" });
    await expect(
      startUploads(db as any, { clientId: CLIENT, competitionId: COMP, provider: "athlete", providerName: null, purposes: [], context: null, files: [{ name: "x.xlsx", size: 10, type: "" }], uploadedBy: "coach-1", viaLinkId: null, replacesId: S4 }),
    ).rejects.toThrow(/isn't this athlete's/);
  });

  it("whether sets were done carries to rows the old version had, never to a week that's new", async () => {
    source(S1, { status: "replaced", completion_answer: "completed" });
    const set = (date: string, kg: number, completion: "completed" | "unknown"): RawFact => ({
      kind: "training",
      lift: "squat",
      date,
      data: { exercise: "Comp Squat", standard: "competition", sets: 3, reps: 3, loadKg: kg, load: kg, unit: "kg", pct: null, rpe: 8, rir: null, completion },
      quote: null,
      location: null,
      confidence: "high",
      scope: "athlete",
    });
    await storeFacts(db as any, src(S1), [set("2026-11-02", 140, "completed")], null);
    source(S2, { status: "reading", replaces_id: S1 });
    await storeFacts(db as any, src(S2), [set("2026-11-02", 140, "unknown"), set("2026-11-24", 145, "unknown")], null);
    const rows = facts();
    expect(rows).toHaveLength(2);
    expect(rows.find((f) => f.date === "2026-11-02")).toMatchObject({ source_id: S2, also_sources: [S1] });
    expect(rows.find((f) => f.date === "2026-11-02")!.data.completion).toBe("completed");
    expect(rows.find((f) => f.date === "2026-11-24")!.data.completion).toBe("unknown");
  });
});

/* ------------------------------------------------------------------ */

describe("a file from an earlier meet that drives this one (F43)", () => {
  it("is listed apart, with its meet, and findings name it", async () => {
    source(S1, { competition_id: COMP_A, kind: "xlsx", file_name: "Mel block 2.xlsx", sheets: [LOG] });
    await tick(S1);
    const view: any = await loadIntel(db as any, CLIENT, COMP, { staffView: true });
    expect(view.sources).toEqual([]);
    expect(view.earlier.map((s: any) => [s.id, s.meet_name])).toEqual([[S1, "Westerns"]]);
    expect(view.findings.find((f: any) => f.key === "best:squat").sourceIds).toEqual([S1]);
  });
});

/* ------------------------------------------------------------------ */

describe("a file's sheet (C7)", () => {
  it("loads everything read from it, past the athlete's 600 newest facts, merged duplicates included", async () => {
    source(S1, { status: "ready" });
    source(S2, { status: "ready" });
    for (let i = 0; i < 700; i++)
      facts().push({ id: `t-${i}`, client_id: CLIENT, source_id: S1, also_sources: [], kind: "note", data: { text: `n${i}` }, status: "active", basis: "source", dedupe_key: `n|${i}`, created_at: `2026-11-01T00:${String(i % 60).padStart(2, "0")}:00Z` });
    for (let i = 0; i < 5; i++)
      facts().push({ id: `m-${i}`, client_id: CLIENT, source_id: S2, also_sources: [S1], kind: "note", data: { text: `m${i}` }, status: i ? "active" : "dismissed", basis: "source", dedupe_key: `m|${i}`, created_at: "2026-11-02T00:00:00Z" });
    // the athlete's newest 600 facts are someone else's file
    for (let i = 0; i < 650; i++)
      facts().push({ id: `o-${i}`, client_id: CLIENT, source_id: S2, also_sources: [], kind: "note", data: { text: `o${i}` }, status: "active", basis: "source", dedupe_key: `o|${i}`, created_at: "2026-11-20T00:00:00Z" });
    const r: any = await getSourceFactsFn({ data: { sourceId: S1 }, context: ctx } as any);
    expect(r.facts).toHaveLength(705);
    expect(r.inUse).toBe(704);
  });
});

/* ------------------------------------------------------------------ */

describe("two files read at the same moment (C8)", () => {
  it("both are credited with what they both said, so deleting the first keeps it counting", async () => {
    source(S1, { status: "reading", provider: "primary_coach" });
    source(S2, { status: "reading", provider: "athlete", provider_name: null });
    const raws: RawFact[] = [100, 110, 120].map((kg) => ({
      kind: "training",
      lift: "squat",
      date: "2026-11-10",
      data: { exercise: "Comp Squat", standard: "competition", sets: 1, reps: 3, loadKg: kg, load: kg, unit: "kg", pct: null, rpe: 8, rir: null, completion: "completed" },
      quote: null,
      location: null,
      confidence: "high",
      scope: "athlete",
    }));
    const [a, b] = await Promise.all([storeFacts(db as any, src(S1), raws, null), storeFacts(db as any, src(S2), raws, null)]);
    expect(facts()).toHaveLength(3);
    expect(facts().every((f) => backers(f).includes(S1) && backers(f).includes(S2))).toBe(true);
    expect(a.added + b.added).toBe(3);
    const owner = facts()[0].source_id;
    src(owner).status = "deleted";
    expect(await loadFacts(db as any, CLIENT)).toHaveLength(3);
  });
});

/* ------------------------------------------------------------------ */

describe("fixing any kind of fact (F32)", () => {
  const base = { id: "x", client_id: CLIENT, competition_id: null, source_id: S1, quote: null, location: null, confidence: "high", scope: "athlete", provider: "primary_coach", provider_name: null, basis: "source", status: "active", dedupe_key: "k", received_at: "2026-11-20T00:00:00Z", date: null } as const;
  const fact = (kind: Fact["kind"], data: any, lift: Fact["lift"] = null): Fact => ({ ...base, kind, data, lift }) as any;

  it("every kind has a Fix but a meet detail (confirmed in the meet-file review)", () => {
    expect(canFix(fact("attempt_plan", { opener: 100 }, "bench"))).toBe(true);
    expect(canFix(fact("warmup", { rows: [] }, "squat"))).toBe(true);
    expect(canFix(fact("risk", { text: "hip", place: "hip", status: "current" }))).toBe(true);
    expect(canFix(fact("note", { text: "x" }))).toBe(true);
    expect(canFix(fact("note", { text: "x", meetLogistics: { field: "flight", value: "A" } }))).toBe(false);
    expect(canFix({ ...fact("cue", { text: "x" }), status: "dismissed" })).toBe(false);
  });

  it("a set whose unit couldn't be told keeps its weight when only Done is tapped, and takes a unit when one is picked", () => {
    const f = fact("training", { exercise: "Comp Squat", standard: "competition", sets: 1, reps: 3, loadKg: null, load: 225, unit: null, pct: null, rpe: null, rir: null, completion: "unknown" }, "squat");
    const start = fixStart(f);
    expect(start).toMatchObject({ load: "225", unit: "", reps: "3" });
    const done = fixPatch(f, start, start, { completion: "completed" }) as any;
    expect(done.data).toEqual({ completion: "completed" });
    expect(cleanCorrection("training", f.data, done.data)).toMatchObject({ load: 225, unit: null, loadKg: null, completion: "completed" });
    const lb = fixPatch(f, start, { ...start, unit: "lb" }) as any;
    expect(lb.data).toEqual({ load: "225", unit: "lb" });
    expect(cleanCorrection("training", f.data, lb.data)).toMatchObject({ load: 225, unit: "lb", loadKg: 102.06 });
    expect((fixPatch(f, start, { ...start, load: "230" }) as any).problem).toMatch(/kg or lb/);
    // an empty reps box never sends 0
    expect((fixPatch(f, start, { ...start, reps: "" }, { completion: "prescribed" }) as any).data).toEqual({ completion: "prescribed" });
  });

  it("attempt plans, warm-ups, meets, bodyweight and notes correct as typed (a comma decimal reads)", () => {
    const plan = fact("attempt_plan", { opener: 107.5, second: 112.5, third: 117.5 }, "bench");
    const p = fixPatch(plan, fixStart(plan), { ...fixStart(plan), opener: "170", lift: "squat" }) as any;
    expect(p).toEqual({ data: { opener: "170" }, lift: "squat" });
    expect(cleanCorrection("attempt_plan", plan.data, p.data)).toEqual({ opener: 170, second: 112.5, third: 117.5 });
    expect(cleanCorrection("attempt_plan", plan.data, { opener: "abc" })).toBeNull();

    expect(parseWarmupRows("bar×5, 60x3, 102,5 x 1, 80% x 1")).toEqual([
      { kg: 20, pct: null, reps: 5 },
      { kg: 60, pct: null, reps: 3 },
      { kg: 102.5, pct: null, reps: 1 },
      { kg: null, pct: 80, reps: 1 },
    ]);
    expect(parseWarmupRows("sixty x 3")).toBeNull();
    const wu = fact("warmup", { rows: [{ kg: 60, pct: null, reps: 3 }, { kg: 80, pct: null, reps: 2 }] }, "squat");
    const w = fixPatch(wu, fixStart(wu), { ...fixStart(wu), rows: "60×3, 90×2, 110×1" }) as any;
    expect(cleanCorrection("warmup", wu.data, w.data)).toEqual({ rows: [{ kg: 60, pct: null, reps: 3 }, { kg: 90, pct: null, reps: 2 }, { kg: 110, pct: null, reps: 1 }] });
    expect(cleanCorrection("warmup", wu.data, { rows: [{ kg: 60, pct: 50, reps: 3 }] })).toBeNull();

    const meet = fact("meet", { name: "Westerns", squat: 150, bench: 80, deadlift: 180, total: 410, bodyweightKg: 62 });
    expect(cleanCorrection("meet", meet.data, { squat: "155" })).toMatchObject({ squat: 155, total: 415 });
    expect(cleanCorrection("meet", meet.data, { bench: "8" })).toBeNull();
    expect(cleanCorrection("bodyweight", { kg: 62 }, { kg: "61,8" })).toEqual({ kg: 61.8 });
    const note = fact("instruction", { text: "Rush the walkout" });
    expect((fixPatch(note, fixStart(note), { text: "Take the walkout slowly" }) as any).data).toEqual({ text: "Take the walkout slowly" });
  });

  it("a corrected attempt plan is the current one and the gameplan reads it", async () => {
    source(S1, { source_text: "Openers: squat 140, bench 107.5, deadlift 175" });
    await tick(S1);
    const bench = facts().find((f) => f.kind === "attempt_plan" && f.lift === "bench")!;
    const next = cleanCorrection("attempt_plan", bench.data, { opener: "110" })!;
    await correctFact(db as any, bench.id, next as any, {}, "coach-1");
    const now = (await loadFacts(db as any, CLIENT)).filter((f) => f.kind === "attempt_plan" && f.lift === "bench");
    expect(now.map((f) => [(f.data as any).opener, f.basis])).toEqual([[110, "coach"]]);
  });
});

/* ------------------------------------------------------------------ */

describe("findings and Cleo's brief read only what's current (F40)", () => {
  let n = 0;
  const mk = (raw: Partial<RawFact> & Pick<RawFact, "kind" | "data">, over: Partial<Fact> = {}): Fact => {
    const b: RawFact = { lift: null, date: null, quote: null, location: null, confidence: "high", scope: "athlete", ...raw };
    const competition_id = over.competition_id !== undefined ? over.competition_id : b.scope === "meet" ? COMP : null;
    return {
      ...b,
      id: `g${++n}`,
      client_id: CLIENT,
      competition_id,
      source_id: S1,
      provider: "primary_coach",
      provider_name: "Shaina",
      basis: "source",
      status: "active",
      dedupe_key: dedupeKey(b, competition_id),
      received_at: "2026-11-20T15:00:00Z",
      ...over,
    } as Fact;
  };
  const TODAY = "2026-11-26";

  it("a later 'no longer an issue' takes the pain off the findings; 'still there' is one finding, not two", () => {
    const hip = mk({ kind: "risk", lift: "squat", date: "2026-11-15", data: { text: "left hip pinches", place: "left hip", status: "current" } });
    const ok = mk({ kind: "risk", lift: "squat", date: "2026-11-24", data: { text: "No longer an issue", place: "left hip", status: "resolved" } }, { basis: "answer", provider: "handler", provider_name: null });
    expect(buildFindings([hip, ok], TODAY).filter((f) => f.key.startsWith("risk:"))).toEqual([]);
    const still = mk({ kind: "risk", lift: "squat", date: "2026-11-24", data: { text: "Still there, manageable", place: "left hip", status: "current" } }, { basis: "answer" });
    const risks = buildFindings([hip, still], TODAY).filter((f) => f.key.startsWith("risk:"));
    expect(risks.map((f) => f.factIds)).toEqual([[still.id]]);
  });

  it("openers name who set each lift, leave out a disputed lift, and read this meet's own plan first", () => {
    const squat = mk({ kind: "attempt_plan", lift: "squat", scope: "meet", data: { opener: 140, second: 150, third: 157.5 } });
    const bench = mk({ kind: "attempt_plan", lift: "bench", scope: "meet", data: { opener: 75, second: 80, third: 82.5 } }, { provider: "athlete", provider_name: null });
    const text = buildFindings([squat, bench], TODAY, { competitionId: COMP }).find((f) => f.key === "attempt_plan")!.text;
    expect(text).toBe("Openers: squat 140 kg (Shaina), bench 75 kg (athlete)");

    const dl1 = mk({ kind: "attempt_plan", lift: "deadlift", scope: "meet", data: { opener: 175, second: 185, third: 192.5 } }, { source_id: S1 });
    const dl2 = mk({ kind: "attempt_plan", lift: "deadlift", scope: "meet", data: { opener: 180, second: 190, third: 197.5 } }, { source_id: S2, received_at: "2026-11-20T15:20:00Z" });
    const f = buildFindings([squat, dl1, dl2], TODAY, { competitionId: COMP }).find((x) => x.key === "attempt_plan")!;
    expect(f.text).toBe("Shaina's openers: squat 140 kg");

    const general = mk({ kind: "attempt_plan", lift: "squat", data: { opener: 130, second: 140, third: 145 } }, { competition_id: null });
    expect(buildFindings([squat, general], TODAY, { competitionId: COMP }).find((x) => x.key === "attempt_plan")!.text).toMatch(/squat 140 kg/);
  });

  it("Cleo's brief leaves out a past meet's attempt plan and notes, and says which meet a current note is for", () => {
    const past = mk({ kind: "attempt_plan", lift: "squat", scope: "meet", data: { opener: 120, second: 130, third: 135 } }, { competition_id: COMP_A });
    const pastNote = mk({ kind: "instruction", scope: "meet", data: { text: "Slow walkout at Westerns" } }, { competition_id: COMP_A });
    const nowNote = mk({ kind: "instruction", scope: "meet", data: { text: "Call the bench start early" } }, { competition_id: COMP });
    const longTerm = mk({ kind: "cue", lift: "bench", data: { text: "Drive the feet" } }, { competition_id: null });
    const text = intelText([past, pastNote, nowNote, longTerm], TODAY, [{ id: COMP, name: "Provincials", date: "2026-12-12", primary: true }])!;
    expect(text).not.toMatch(/120|Westerns/);
    expect(text).toMatch(/instruction from Shaina \(for Provincials\): Call the bench start early/);
    expect(text).toMatch(/Drive the feet/);
    expect(intelText([past, pastNote], TODAY, [])).toBeNull();
  });

  it("the athlete's own choice is never labelled with their coach's name", async () => {
    source(S1, { status: "ready" });
    db.rows("competitions")[0].athlete_info = { attempts: { squat: [137.5, 147.5, 155] } };
    facts().push({ id: "coach-plan", client_id: CLIENT, competition_id: COMP, source_id: S1, also_sources: [], kind: "attempt_plan", lift: "squat", data: { opener: 140, second: 150, third: 157.5 }, provider: "primary_coach", provider_name: "Shaina", basis: "source", status: "active", scope: "meet", dedupe_key: "a|comp|squat|140", received_at: "2026-11-20T15:00:00Z", created_at: "2026-11-20T15:00:00Z" });
    const oq = { id: "q1", client_id: CLIENT, competition_id: COMP, key: `conflict:onboarding:${COMP}:squat`, fact_ids: ["coach-plan"], status: "open", answer_spec: { kind: "choice", options: [{ value: "athlete" }] } };
    db.rows("athlete_intel_questions").push(oq);
    await answerQuestion(db as any, oq, { value: "athlete" }, { userId: "handler-1", role: "handler" });
    const ans = facts().find((f) => f.basis === "answer")!;
    expect(ans).toMatchObject({ provider: "athlete", provider_name: null });
  });
});
