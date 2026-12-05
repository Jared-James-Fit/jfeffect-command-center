import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";

/**
 * Athlete Intelligence's background read never sits stuck (Dec 2 2026): the
 * real worker on an in-memory database, with the model client and the
 * provider's health stubbed so each failure can be played: an upload nobody
 * finished, Read again on an old source, a read cut off or throwing every
 * time, a provider down against a job failing, AI permission given later, a
 * parsed log that names a "session", and an outage that must not redo work.
 */
const refreshed: string[] = [];
let consentOk = true;
let paused = false;
const submitted: string[] = [];
const cancelled: string[] = [];
const replies = new Map<string, string>();
/** What the next submission gets: an answer's text, or an Error to throw. */
let answer: (model: string) => string | Error = () => '{"facts": []}';

vi.mock("@/lib/competition/worker.server", () => ({
  refreshLive: async (_sb: any, c: any) => {
    refreshed.push(c.id);
    return { before: 400, after: 400, queued: false };
  },
}));
vi.mock("@/lib/competition/load.server", () => ({
  loadLiftEvidence: async () => ({
    squat: { nowKg: 150, hardSessions6w: 3 },
    bench: { nowKg: 85, hardSessions6w: 3 },
    deadlift: { nowKg: 180, hardSessions6w: 3 },
  }),
}));
vi.mock("@/lib/ai-consent/consent.server", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/ai-consent/consent.server")>();
  return {
    ...original,
    clientAllowsAi: async () => ({ ok: consentOk, name: "Mel" }),
    requireClientAiConsent: async () => {
      if (!consentOk) throw new original.AiConsentError("External AI is off for Mel.");
    },
  };
});
vi.mock("@/lib/push/push.server", () => ({ sendWebPushToUser: async () => undefined }));
vi.mock("@/lib/ai/ai-health.server", async () => {
  const { AiUnavailableError } = await import("@/lib/ai/ai-errors");
  return {
    recordAiCall: async () => undefined,
    assertProviderUp: async () => {
      if (paused) throw new AiUnavailableError("openai", "outage");
    },
    pausedReason: async () => (paused ? "AI is paused: OpenAI isn't answering right now." : null),
  };
});
vi.mock("@/lib/ai/model-client.server", () => ({
  parseModelRef: (ref: string) => ({
    via: ref.startsWith("gateway:") ? "gateway" : "openai",
    family: "openai",
    id: ref.split(":").slice(1).join(":"),
  }),
  ModelHttpError: class extends Error {
    status = 0;
  },
  submitBackground: async (ref: string) => {
    submitted.push(ref);
    const r = answer(ref);
    if (r instanceof Error) throw r;
    const id = `resp-${submitted.length}`;
    replies.set(id, r);
    return { id };
  },
  pollBackground: async (id: string) => ({
    status: "done",
    reply: { text: replies.get(id) ?? "", usage: null },
  }),
  cancelBackground: async (id: string) => void cancelled.push(id),
  callModel: async () => {
    throw new Error("not used");
  },
}));

const { runIntelTick, readAgain, recheckConsent } =
  await import("@/lib/athlete-intel/worker.server");
const { loadIntel, startUploads } = await import("@/lib/athlete-intel/intel.server");
const { readFailure, inFlight, pollEvery, canReadAgain, FAST_POLL_MS, SLOW_POLL_MS } =
  await import("@/lib/athlete-intel/source-status");
const { ModelsExhausted } = await import("@/lib/ai/staged-call.server");
const { AiUnavailableError } = await import("@/lib/ai/ai-errors");
const { UnreadableAnswer } = await import("@/lib/athlete-intel/ai-read");

const CLIENT = "client-mel";
const COMP = "comp-prov";
const T0 = new Date("2026-11-26T18:00:00Z").getTime();
let db: FakeDb;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const MIN = 60_000;
const DAY = 86_400_000;
const at = (ms: number) => vi.setSystemTime(new Date(T0 + ms));
const source = (id: string, over: Record<string, any>) =>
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
    created_at: ago(MIN),
    updated_at: ago(MIN),
    ...over,
  });
const src = (id: string) => db.rows("athlete_intel_sources").find((s) => s.id === id);
const events = (action: string) =>
  db.rows("athlete_intel_events").filter((e) => e.action === action);
/** Paragraphs only AI can place (the reader keeps nothing from them). */
const NOTES = `${"Her bench gets loose off the chest when she's tired, and she loses her arch when the bar gets heavy on top singles. ".repeat(2)}`;

const LOG = {
  name: "Block 3",
  rows: [
    [
      "Date",
      "Exercise",
      "Sets",
      "Reps",
      "Prescribed load (kg)",
      "RPE target",
      "Actual load",
      "Actual RPE",
    ],
    ["Nov 16", "Comp Squat", "1", "2", "150", "8", "152.5", "8.5"],
    ["", "Comp Squat", "3", "4", "135", "7", "135", "7"],
    ["", "Paused Bench", "3", "3", "80", "8", "", ""],
    ["Nov 18", "Deadlift", "1", "1", "160", "7", "", ""],
  ],
};

beforeAll(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterAll(() => vi.useRealTimers());

beforeEach(() => {
  at(0);
  refreshed.length = 0;
  submitted.length = 0;
  cancelled.length = 0;
  replies.clear();
  consentOk = true;
  paused = false;
  answer = () => '{"facts": []}';
  db = new FakeDb(
    {
      clients: [
        {
          id: CLIENT,
          first_name: "Mel",
          user_id: null,
          assigned_coach_id: null,
          preferred_weight_unit: "kg",
          weight_unit_confirmed_at: "2026-01-01",
        },
      ],
      competitions: [
        {
          id: COMP,
          client_id: CLIENT,
          name: "Provincials",
          meet_date: "2026-12-12",
          status: "upcoming",
          federation: "CPU",
          rules: null,
          athlete_info: {},
        },
      ],
      competition_handling: [
        {
          id: "h1",
          competition_id: COMP,
          client_id: CLIENT,
          handler_user_id: "handler-1",
          status: "preparing",
          share_with_coach: "yes",
        },
      ],
    },
    {
      athlete_intel_facts: [["client_id", "dedupe_key"]],
      athlete_intel_questions: [["client_id", "competition_id", "key"]],
    },
  );
});

/* ------------------------------------------------------------------ */

describe("an upload nobody finished (F01)", () => {
  it("a PDF that landed is read, anything else is removed, and a batch still uploading is left alone", async () => {
    db.files.set(`${CLIENT}/u1/plan.pdf`, "%PDF");
    db.files.set(`${CLIENT}/u2/log.xlsx`, "PK");
    source("u1", {
      kind: "pdf",
      file_name: "plan.pdf",
      file_path: `${CLIENT}/u1/plan.pdf`,
      status: "uploading",
      created_at: ago(7 * 3600_000),
      updated_at: ago(7 * 3600_000),
    });
    source("u2", {
      kind: "xlsx",
      file_name: "log.xlsx",
      file_path: `${CLIENT}/u2/log.xlsx`,
      status: "uploading",
      created_at: ago(7 * 3600_000),
      updated_at: ago(7 * 3600_000),
    });
    source("u3", {
      kind: "pdf",
      file_name: "nothing.pdf",
      file_path: `${CLIENT}/u3/nothing.pdf`,
      status: "uploading",
      created_at: ago(7 * 3600_000),
      updated_at: ago(7 * 3600_000),
    });
    source("u4", {
      kind: "pdf",
      file_name: "still-going.pdf",
      file_path: `${CLIENT}/u4/still-going.pdf`,
      status: "uploading",
      created_at: ago(40 * MIN),
      updated_at: ago(40 * MIN),
    });
    const r = await runIntelTick(db as any, null);
    expect(r.status).toBe("idle");
    expect(src("u1")).toMatchObject({ status: "queued" });
    expect(Date.parse(src("u1")!.updated_at)).toBe(Date.now());
    expect(src("u2")).toBeUndefined();
    expect(src("u3")).toBeUndefined();
    expect(src("u4")!.status).toBe("uploading");
    expect(events("upload_recovered").map((e) => e.source_id)).toEqual(["u1"]);
    expect(
      events("upload_abandoned")
        .map((e) => e.detail.source)
        .sort(),
    ).toEqual(["u2", "u3"]);
  });

  it("an unfinished upload stops counting as being read, and the same file can be added again", async () => {
    const hash = "a".repeat(64);
    source("old", {
      kind: "pdf",
      file_name: "plan.pdf",
      file_path: `${CLIENT}/old/plan.pdf`,
      content_hash: hash,
      status: "uploading",
      created_at: ago(45 * MIN),
      updated_at: ago(45 * MIN),
    });
    let view = await loadIntel(db as any, CLIENT, COMP, { staffView: true });
    expect(view.pending).toBe(0);
    const res = await startUploads(db as any, {
      clientId: CLIENT,
      competitionId: COMP,
      provider: "primary_coach",
      providerName: "Shaina",
      purposes: [],
      context: null,
      files: [{ name: "plan.pdf", size: 2000, type: "application/pdf", hash }],
      uploadedBy: "handler-1",
      viaLinkId: null,
      replacesId: null,
    });
    expect(res.files[0]).toMatchObject({ duplicateOf: null, problem: null });
    expect(res.files[0].sourceId).toBeTruthy();
    expect(src("old")).toBeUndefined();
    view = await loadIntel(db as any, CLIENT, COMP, { staffView: true });
    expect(view.pending).toBe(1);
  });

  it("a file still on its way is a duplicate", async () => {
    const hash = "b".repeat(64);
    source("now", {
      kind: "pdf",
      file_name: "plan.pdf",
      file_path: `${CLIENT}/now/plan.pdf`,
      content_hash: hash,
      status: "uploading",
      created_at: ago(5 * MIN),
      updated_at: ago(5 * MIN),
    });
    const res = await startUploads(db as any, {
      clientId: CLIENT,
      competitionId: COMP,
      provider: "primary_coach",
      providerName: null,
      purposes: [],
      context: null,
      files: [{ name: "plan.pdf", size: 2000, type: "application/pdf", hash }],
      uploadedBy: "handler-1",
      viaLinkId: null,
      replacesId: null,
    });
    expect(res.files[0].duplicateOf).toBe("plan.pdf");
    expect(src("now")).toBeTruthy();
  });
});

describe("Read again and consent on an old source (F20)", () => {
  it("Read again on a file that failed 10 days ago is taken and read", async () => {
    source("s1", {
      source_text: NOTES,
      status: "failed",
      attempts: 3,
      error: "It couldn't be read",
      created_at: ago(10 * DAY),
      updated_at: ago(10 * DAY),
    });
    await readAgain(db as any, "s1");
    expect(src("s1")).toMatchObject({ status: "queued", attempts: 0, error: null });
    expect(Date.parse(src("s1")!.updated_at)).toBe(Date.now());
    const r = await runIntelTick(db as any, "s1");
    expect(r.status).toBe("ready");
    expect(submitted.length).toBe(1);
  });

  it("the card opening after the athlete allowed AI, 10 days on, reads it", async () => {
    db.rows("clients")[0].user_id = "mel-login";
    source("s1", {
      source_text: NOTES,
      status: "waiting_consent",
      created_at: ago(10 * DAY),
      updated_at: ago(10 * DAY),
    });
    await recheckConsent(db as any, { clientId: CLIENT });
    expect(src("s1")).toMatchObject({ status: "queued" });
    expect(Date.parse(src("s1")!.updated_at)).toBe(Date.now());
    expect((await runIntelTick(db as any, "s1")).status).toBe("ready");
  });

  it("queues an older PDF once for internal reading without external consent", async () => {
    consentOk = false;
    db.rows("clients")[0].user_id = "mel-login";
    source("older-pdf", { kind: "pdf", file_path: "client/older/document.pdf", status: "waiting_consent" });
    source("checked-pdf", { kind: "pdf", file_path: "client/checked/document.pdf", status: "waiting_consent", summary: { internalPdfChecked: true } });
    expect(await recheckConsent(db as any, { clientId: CLIENT })).toBe(1);
    expect(src("older-pdf")!.status).toBe("queued");
    expect(src("checked-pdf")!.status).toBe("waiting_consent");
    expect(submitted).toEqual([]);
  });

  it("the migration touches a source as it's queued and the due check matches the worker's week", () => {
    const sql = readFileSync(
      "supabase/migrations/20271208090100_athlete_intel_pipeline.sql",
      "utf8",
    );
    expect(sql).toMatch(/BEFORE UPDATE OF status ON public\.athlete_intel_sources/);
    expect(sql).toMatch(/NEW\.status = 'queued' AND OLD\.status IS DISTINCT FROM 'queued'/);
    expect(sql).toMatch(/status = 'queued' AND updated_at > now\(\) - interval '7 days'/);
    expect(sql).toMatch(/status = 'waiting_consent'/);
    expect(sql).toMatch(/status = 'uploading' AND created_at < now\(\) - interval '6 hours'/);
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.athlete_intel_due\(\) FROM PUBLIC, anon, authenticated/,
    );
  });
});

describe("a read the worker can't get through (F21)", () => {
  it("something that throws every time: picked up again, three times at most, then stopped with why and Read again", async () => {
    source("s1", { kind: "xlsx", file_name: "Block 3.xlsx", sheets: [LOG] });
    const from = db.from.bind(db);
    let broken = true;
    db.from = ((t: string) => {
      if (broken && t === "athlete_intel_facts") throw new Error("connection reset by peer");
      return from(t);
    }) as any;
    let r = await runIntelTick(db as any, "s1");
    expect(r).toEqual({ status: "error", id: "s1" });
    expect(src("s1")).toMatchObject({ status: "reading", attempts: 0 });
    expect(src("s1")!.error).toMatch(
      /^Something went wrong while reading it \(connection reset by peer\)/,
    );
    for (const n of [1, 2]) {
      at(n * 5 * MIN);
      r = await runIntelTick(db as any, null);
      expect(r.status).toBe("error");
      expect(src("s1")!.attempts).toBe(n);
    }
    at(15 * MIN);
    r = await runIntelTick(db as any, null);
    expect(r).toEqual({ status: "failed", id: "s1" });
    expect(src("s1")).toMatchObject({ status: "failed", attempts: 3, progress: null });
    expect(src("s1")!.error).toBe(
      "Something went wrong while reading it (connection reset by peer). Read it again, or type the key details.",
    );
    expect(canReadAgain(src("s1") as any)).toBe(true);
    // nothing left to pick up: the cron goes quiet
    at(20 * MIN);
    expect((await runIntelTick(db as any, null)).status).toBe("idle");
    // fixed, Read again reads it
    broken = false;
    await readAgain(db as any, "s1");
    expect((await runIntelTick(db as any, "s1")).status).toBe("ready");
  });

  it("a read cut off three times stops (a big PDF is told to split), and its background call is stopped", async () => {
    source("s1", {
      kind: "pdf",
      file_name: "scan.pdf",
      bytes: 20 * 1024 * 1024,
      status: "reading",
      attempts: 2,
      progress: { pending: { read: { id: "resp-old", model: "openai:gpt-5.5", at: T0 } } },
      updated_at: ago(5 * MIN),
    });
    const r = await runIntelTick(db as any, null);
    expect(r).toEqual({ status: "failed", id: "s1" });
    expect(src("s1")!.error).toMatch(/kept getting cut off.*Split it into smaller files/);
    expect(cancelled).toEqual(["resp-old"]);
    expect(events("source_failed")).toHaveLength(1);
  });

  it("a read cut off once is taken again and counted, a queued one never is", async () => {
    source("s1", {
      source_text: "Squat rack 9 safeties 6",
      status: "reading",
      attempts: 0,
      updated_at: ago(5 * MIN),
    });
    expect((await runIntelTick(db as any, null)).status).toBe("ready");
    expect(src("s1")!.attempts).toBe(0); // reset once read
    source("s2", {
      source_text: "Squat rack 9 safeties 6",
      status: "reading",
      attempts: 0,
      updated_at: ago(1 * MIN),
    });
    expect((await runIntelTick(db as any, null)).status).toBe("idle"); // not stale yet: nobody takes it
  });

  it("Read again on a stuck queued read; never on one being read right now", async () => {
    source("s1", { source_text: NOTES, status: "queued", updated_at: ago(20 * MIN) });
    source("s2", { source_text: NOTES, status: "queued", updated_at: ago(1 * MIN) });
    await readAgain(db as any, "s1");
    expect(Date.parse(src("s1")!.updated_at)).toBe(Date.now());
    await expect(readAgain(db as any, "s2")).rejects.toThrow("It's being read now");
  });

  it("a read nothing got to for a week stops with Read again (and the card stops spinning)", async () => {
    source("s1", { source_text: NOTES, status: "queued", updated_at: ago(8 * DAY) });
    expect(inFlight(src("s1") as any)).toBe(false);
    expect((await loadIntel(db as any, CLIENT, COMP, { staffView: true })).pending).toBe(0);
    expect((await runIntelTick(db as any, null)).status).toBe("idle");
    expect(src("s1")).toMatchObject({
      status: "failed",
      error: "It wasn't read in time. Read it again.",
    });
  });
});

describe("a meet's words in a log the reader took whole (F25)", () => {
  it("a parsed log named 'Session plan' is ready with no AI and no permission asked", async () => {
    db.rows("clients")[0].user_id = "mel-login";
    consentOk = false;
    source("s1", {
      kind: "xlsx",
      file_name: "Mel block 3 - Session plan.xlsx",
      sheets: [LOG],
      source_text: "Session 1 schedule",
    });
    const r = await runIntelTick(db as any, "s1");
    expect(r.status).toBe("ready");
    expect(submitted).toEqual([]);
    expect(
      db.rows("athlete_intel_facts").filter((f) => f.kind === "training").length,
    ).toBeGreaterThan(0);
  });

  it("a coach's short note that says 'meet day' is read with no AI", async () => {
    source("s1", {
      source_text:
        "Bench warm-ups: bar x5, 50x3, 60x2, 70x1\nShe tends to rush the walkout, remind her to take her time on meet day.",
    });
    expect((await runIntelTick(db as any, "s1")).status).toBe("ready");
    expect(submitted).toEqual([]);
  });

  it("finishes an internally readable ladder and preserves meet details as original evidence", async () => {
    db.rows("clients")[0].user_id = "mel-login";
    consentOk = false;
    source("s1", {
      source_text: "Weigh-in 7:00 AM Saturday, Flight B\nBench warm-ups: bar x5, 50x3, 60x2, 70x1",
    });
    const r = await runIntelTick(db as any, "s1");
    expect(r.status).toBe("ready");
    expect(src("s1")!.summary.notes.join(" ")).toMatch(/Read inside JF Effect/);
    expect(submitted).toEqual([]);
  });
});

describe("provider failures against job failures (F26)", () => {
  it("both models down (503): waiting for AI, no attempt used", async () => {
    answer = (m) => new Error(`${m}: 503 server_error`);
    source("s1", { source_text: NOTES });
    const r = await runIntelTick(db as any, "s1");
    expect(r.status).toBe("waiting_ai");
    expect(src("s1")!.attempts).toBe(0);
    expect(src("s1")!.error).toMatch(/^Waiting for AI: OpenAI wasn't answering/);
  });

  it("a rate limit on both models: the retry asks a model again and is read", async () => {
    answer = (m) => new Error(`${m}: 429 rate limit exceeded`);
    source("s1", { source_text: NOTES });
    expect((await runIntelTick(db as any, "s1")).status).toBe("waiting_ai");
    expect(src("s1")).toMatchObject({ attempts: 1 });
    expect(src("s1")!.error).toBe("OpenAI was busy (rate limit): reading it again shortly.");
    expect(src("s1")!.progress?.pending).toBeUndefined();
    expect(Date.parse(src("s1")!.retry_at) - Date.now()).toBe(60_000);
    const before = submitted.length;
    answer = () => '{"facts": []}';
    at(61_000);
    expect((await runIntelTick(db as any, null)).status).toBe("ready");
    expect(submitted.length).toBeGreaterThan(before);
  });

  it("three rate limits in a row stop it in plain words (never 'No model answered')", async () => {
    answer = (m) => new Error(`${m}: 429 rate limit exceeded`);
    source("s1", { source_text: NOTES });
    await runIntelTick(db as any, "s1");
    at(2 * MIN);
    await runIntelTick(db as any, null);
    expect(src("s1")).toMatchObject({ status: "waiting_ai", attempts: 2 });
    at(10 * MIN);
    await runIntelTick(db as any, null);
    expect(src("s1")).toMatchObject({ status: "failed", attempts: 3 });
    expect(src("s1")!.error).toBe(
      "It couldn't be read: OpenAI was busy (rate limit). Read it again, or type the key details.",
    );
    expect(submitted.length).toBe(6); // both models asked on every try
  });

  it("an answer that can't be used is asked for again on the retry, never re-read", async () => {
    let n = 0;
    answer = () => (++n <= 2 ? "not json" : '{"facts": []}');
    source("s1", { source_text: NOTES });
    expect((await runIntelTick(db as any, "s1")).status).toBe("waiting_ai");
    expect(src("s1")!.progress?.calls?.read).toBeUndefined();
    at(6 * MIN);
    expect((await runIntelTick(db as any, null)).status).toBe("ready");
    expect(submitted.length).toBe(3);
  });

  it("reads each failure for what it is", () => {
    expect(
      readFailure(
        new ModelsExhausted(
          [],
          ["openai:gpt-5.5: 503 server_error", "openai:gpt-6-astra: fetch failed"],
          false,
        ),
      ),
    ).toEqual({ provider: true, kind: "outage", answered: false });
    expect(
      readFailure(
        new ModelsExhausted(
          ["openai:gpt-5.5"],
          ["openai:gpt-5.5: 429 rate limit", "openai:gpt-6-astra: 503 server_error"],
          false,
        ),
      ),
    ).toEqual({ provider: false, kind: "rate", answered: false });
    expect(readFailure(new ModelsExhausted([], ["429 insufficient_quota"], true))).toMatchObject({
      provider: true,
      kind: "credits",
    });
    expect(readFailure(new ModelsExhausted(["a", "b"], [], false))).toEqual({
      provider: false,
      kind: "other",
      answered: false,
    });
    expect(readFailure(new AiUnavailableError("openai", "outage"))).toMatchObject({
      provider: true,
      kind: "paused",
    });
    expect(readFailure(new UnreadableAnswer("No facts in the answer"))).toMatchObject({
      provider: false,
      answered: true,
    });
  });
});

describe("AI permission given later (F27)", () => {
  it("checked every 10 minutes without anyone opening the card; still refused changes nothing else", async () => {
    db.rows("clients")[0].user_id = "mel-login";
    consentOk = false;
    source("s1", { source_text: NOTES });
    expect((await runIntelTick(db as any, "s1")).status).toBe("waiting_consent");
    const updated = src("s1")!.updated_at;
    const evts = db.rows("athlete_intel_events").length;
    at(11 * MIN);
    expect((await runIntelTick(db as any, null)).status).toBe("idle");
    expect(src("s1")).toMatchObject({ status: "waiting_consent", updated_at: updated });
    expect(Date.parse(src("s1")!.retry_at)).toBe(Date.now() + 10 * MIN);
    expect(db.rows("athlete_intel_events").length).toBe(evts);
    expect(submitted).toEqual([]);
    consentOk = true;
    at(22 * MIN);
    const r = await runIntelTick(db as any, null);
    expect(r).toMatchObject({ status: "ready", id: "s1" });
    expect(events("source_consent_resumed")).toHaveLength(1);
    expect(submitted.length).toBe(1);
  });
});

describe("an outage doesn't redo work (F28)", () => {
  it("a source waiting on AI while it's still down: nothing re-read, re-stored, re-evaluated or logged", async () => {
    answer = (m) => new Error(`${m}: 503 server_error`);
    source("s1", { source_text: `Squat rack 9 safeties 6\n${NOTES}` });
    await runIntelTick(db as any, "s1");
    expect(src("s1")!.status).toBe("waiting_ai");
    const fact = db.rows("athlete_intel_facts").find((f) => f.kind === "equipment")!;
    fact.status = "dismissed";
    const facts = db.rows("athlete_intel_facts").length;
    const evts = db.rows("athlete_intel_events").length;
    refreshed.length = 0;
    // the breaker has tripped
    paused = true;
    at(11 * MIN);
    expect((await runIntelTick(db as any, null)).status).toBe("waiting_ai");
    // not tripped yet, but still failing: the same, no attempt used
    paused = false;
    at(22 * MIN);
    expect((await runIntelTick(db as any, null)).status).toBe("waiting_ai");
    expect(src("s1")!.attempts).toBe(0);
    expect(db.rows("athlete_intel_facts").length).toBe(facts);
    expect(db.rows("athlete_intel_facts").find((f) => f.id === fact.id)!.status).toBe("dismissed");
    expect(refreshed).toEqual([]);
    expect(db.rows("athlete_intel_events").length).toBe(evts);
  });

  it("the card refreshes quickly while something moves, slowly while only waiting on AI, never for a dead upload", () => {
    const now = Date.now();
    const iso = (ms: number) => new Date(now - ms).toISOString();
    expect(pollEvery([{ status: "uploading", created_at: iso(MIN) }], now)).toBe(FAST_POLL_MS);
    expect(
      pollEvery(
        [
          { status: "queued", updated_at: iso(MIN) },
          { status: "waiting_ai", updated_at: iso(MIN) },
        ],
        now,
      ),
    ).toBe(FAST_POLL_MS);
    expect(
      pollEvery(
        [
          { status: "waiting_ai", updated_at: iso(MIN) },
          { status: "ready", updated_at: iso(MIN) },
        ],
        now,
      ),
    ).toBe(SLOW_POLL_MS);
    expect(pollEvery([{ status: "uploading", created_at: iso(45 * MIN) }], now)).toBe(false);
    expect(pollEvery([{ status: "ready" }, { status: "waiting_consent" }], now)).toBe(false);
  });
});
