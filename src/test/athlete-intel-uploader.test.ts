import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";

/**
 * Athlete Intelligence's uploader: what a file goes up and is stored as (the
 * bucket never refuses a file the picker offered; a photo the model can't
 * read is converted on the phone or refused up front, never sent to OpenAI),
 * what a batch with a failure says and keeps, who information is attributed
 * to, and the line the card says once a file is read.
 */
const uploads: Array<{ path: string; contentType?: string; name: string; type: string }> = [];
const uploadFails = new Set<string>();
let photoOpens = true;
let modelCalls = 0;
vi.mock("@/lib/upload-with-progress", () => ({
  uploadFileToSignedUrlWithProgress: async (o: any) => {
    uploads.push({ path: o.path, contentType: o.contentType, name: o.file.name, type: o.file.type });
    if (uploadFails.has(o.path)) throw new Error("Network error during upload");
    return { path: o.path };
  },
}));
vi.mock("@/lib/photo-for-upload", async (importOriginal) => {
  const orig: any = await importOriginal();
  return {
    ...orig,
    photoAsJpeg: async (f: File) => (photoOpens ? new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], orig.jpegName(f.name), { type: "image/jpeg" }) : null),
  };
});
vi.mock("@/lib/competition/worker.server", () => ({ refreshLive: async () => ({ before: null, after: null, queued: false }) }));
vi.mock("@/lib/competition/load.server", () => ({
  loadLiftEvidence: async () => ({ squat: { nowKg: 150, hardSessions6w: 3 }, bench: { nowKg: 85, hardSessions6w: 3 }, deadlift: { nowKg: 180, hardSessions6w: 3 } }),
}));
vi.mock("@/lib/ai-consent/consent.server", () => ({ clientAllowsAi: async () => ({ ok: true, name: "Mel" }) }));
vi.mock("@/lib/push/push.server", () => ({ sendWebPushToUser: async () => undefined }));
vi.mock("@/lib/ai/staged-call.server", () => ({
  stagedCall: async () => {
    modelCalls++;
    throw new Error("no model in tests");
  },
  WaitingForModel: class extends Error {},
  ModelsExhausted: class extends Error {},
}));

const { BUCKET_MIMES, SPREADSHEET_MIME, needsPhotoConversion, uploadMimeFor, uploadProblem, visionMime } = await import("@/lib/athlete-intel/upload-mime");
const { ACCEPT } = await import("@/lib/athlete-intel/uploads");
const { jpegName } = await import("@/lib/photo-for-upload");
const { batchOutcome, sendFiles } = await import("@/components/athlete-intel/upload");
const { startUploads, answerQuestion } = await import("@/lib/athlete-intel/intel.server");
const { runIntelTick } = await import("@/lib/athlete-intel/worker.server");
const { summarize } = await import("@/lib/athlete-intel/findings");
const { latestLine } = await import("@/lib/athlete-intel/latest-line");
const { PROVIDER_LABEL } = await import("@/lib/athlete-intel/types");
const { attributedName, nameForProvider, PROVIDER_PICK_LABEL, rememberEntry, staffDisplayName } = await import("@/lib/athlete-intel/attribution");
const { gameplanIntel } = await import("@/lib/athlete-intel/engine-input");

const CLIENT = "client-mel";
const COMP = "comp-prov";

/** The bucket's allowed_mime_types as the migration writes them. */
function bucketFromMigration(): string[] {
  const sql = readFileSync("supabase/migrations/20270604090000_athlete_intelligence.sql", "utf8");
  const m = sql.match(/VALUES \('athlete-intel'[\s\S]*?ARRAY\[([\s\S]*?)\]\)/);
  if (!m) throw new Error("bucket not found in the migration");
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

/* ------------------------------------------------------------------ */
/* F24: what a file goes up as                                         */

describe("what a file goes up and is stored as", () => {
  it("knows the bucket's own list", () => {
    expect([...BUCKET_MIMES].sort()).toEqual(bucketFromMigration().sort());
  });

  it("every extension the picker offers goes up as a type the bucket takes", () => {
    const bucket = bucketFromMigration();
    const exts = ACCEPT.split(",").filter((x) => x.startsWith("."));
    expect(exts.length).toBeGreaterThan(10);
    for (const ext of exts) {
      const mime = uploadMimeFor(`file${ext}`, "");
      expect(mime, ext).not.toBeNull();
      expect(bucket, ext).toContain(mime);
    }
    // HEIC isn't asked for by name, so an iPhone hands over a JPEG
    expect(ACCEPT).not.toMatch(/heic|heif/i);
  });

  it("files typed the way real browsers type them go up as the bucket's types", () => {
    const cases: Array<[string, string, string | null]> = [
      ["log.csv", "application/vnd.ms-excel", "text/csv"], // Windows with Excel installed
      ["log.csv", "text/csv", "text/csv"],
      ["block.tsv", "text/tab-separated-values", "text/csv"],
      ["program.xlsm", "application/vnd.ms-excel.sheet.macroEnabled.12", SPREADSHEET_MIME],
      ["program.xlsx", "", SPREADSHEET_MIME],
      ["notes.md", "", "text/plain"],
      ["call.vtt", "text/vtt", "text/plain"],
      ["lift.m4v", "video/x-m4v", "video/mp4"],
      ["lift.mov", "video/quicktime", "video/quicktime"],
      ["photo.jpg", "", "image/jpeg"],
      ["shot.PNG", "image/png", "image/png"],
      ["IMG_1234.HEIC", "image/heic", null],
      ["anim.gif", "image/gif", null],
      ["clip.mkv", "video/x-matroska", null],
      ["old.xls", "application/vnd.ms-excel", null],
      ["thing.exe", "application/octet-stream", null],
    ];
    const bucket = bucketFromMigration();
    for (const [name, type, want] of cases) {
      const got = uploadMimeFor(name, type);
      expect(got, `${name} ${type}`).toBe(want);
      if (got) expect(bucket).toContain(got);
    }
  });

  it("only photos the model can't read are converted, and the reasons are said in words", () => {
    expect(needsPhotoConversion("IMG_1234.HEIC", "image/heic")).toBe(true);
    expect(needsPhotoConversion("IMG_1234.heif", "")).toBe(true);
    expect(needsPhotoConversion("anim.gif", "image/gif")).toBe(true);
    expect(needsPhotoConversion("screen.png", "image/png")).toBe(false);
    expect(needsPhotoConversion("page.jpg", "image/jpeg")).toBe(false);
    expect(needsPhotoConversion("plan.pdf", "application/pdf")).toBe(false);
    expect(uploadProblem("IMG_1234.HEIC", "image/heic")).toMatch(/HEIC.*JPEG/);
    expect(uploadProblem("clip.mkv", "video/x-matroska")).toMatch(/MP4, MOV or WebM/);
    expect(uploadProblem("old.xls", "application/vnd.ms-excel")).toMatch(/\.xlsx/);
    expect(uploadProblem("log.csv", "application/vnd.ms-excel")).toBeNull();
    expect(jpegName("IMG_1234.HEIC")).toBe("IMG_1234.jpg");
    expect(jpegName("noext")).toBe("noext.jpg");
  });

  it("the model is only ever sent JPEG, PNG or WebP", () => {
    expect(visionMime("image/heic", "a.heic")).toBeNull();
    expect(visionMime("image/gif", "a.gif")).toBeNull();
    expect(visionMime("image/jpg", "a.jpg")).toBe("image/jpeg");
    expect(visionMime("", "A.PNG")).toBe("image/png");
    expect(visionMime(null, "a.webp")).toBe("image/webp");
    expect(visionMime(null, "a.heic")).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* F24 + F29: sending a batch                                          */

const file = (name: string, type: string, bytes = "a,b\n1,2\n") => new File([bytes], name, { type });
const picked = (...files: File[]) => files.map((f, i) => ({ file: f, key: `k${i}` }));
type Meta = { name: string; size: number; type: string; hash: string | null };

describe("sending a batch from the phone", () => {
  beforeEach(() => {
    uploads.length = 0;
    uploadFails.clear();
    photoOpens = true;
  });

  it("a Windows CSV goes up as text/csv and an iPhone HEIC as a JPEG", async () => {
    const metas: Meta[] = [];
    const finished: string[] = [];
    const r = await sendFiles(
      picked(file("log.csv", "application/vnd.ms-excel"), file("IMG_1234.HEIC", "image/heic", "heic-bytes")),
      async (ms) => {
        metas.push(...ms);
        return { files: ms.map((m, i) => ({ name: m.name, sourceId: `s${i}`, path: `c/s${i}/${m.name}`, token: "t", signedUrl: "https://x", duplicateOf: null, problem: null, kind: null })) };
      },
      async (id) => void finished.push(id),
      () => undefined,
    );
    expect(metas.map((m) => [m.name, m.type])).toEqual([
      ["log.csv", "text/csv"],
      ["IMG_1234.jpg", "image/jpeg"],
    ]);
    expect(uploads.map((u) => u.contentType)).toEqual(["text/csv", "image/jpeg"]);
    expect(uploads[1].name).toBe("IMG_1234.jpg");
    expect(r).toMatchObject({ sent: 2, duplicates: 0, failed: [], doneKeys: ["k0", "k1"] });
    expect(finished).toEqual(["s0", "s1"]);
  });

  it("a photo this browser can't open is refused up front, never uploaded, and the rest still go", async () => {
    photoOpens = false;
    const metas: Meta[] = [];
    const r = await sendFiles(
      picked(file("IMG_1234.HEIC", "image/heic", "heic"), file("log.csv", "text/csv")),
      async (ms) => {
        metas.push(...ms);
        return { files: ms.map((m, i) => ({ name: m.name, sourceId: `s${i}`, path: `c/s${i}/${m.name}`, token: "t", signedUrl: "https://x", duplicateOf: null, problem: null, kind: null })) };
      },
      async () => undefined,
      () => undefined,
    );
    expect(metas.map((m) => m.name)).toEqual(["log.csv"]);
    expect(uploads.map((u) => u.name)).toEqual(["log.csv"]);
    expect(r.failed).toEqual([{ key: "k0", name: "IMG_1234.HEIC", reason: expect.stringMatching(/HEIC/) }]);
    expect(r.doneKeys).toEqual(["k1"]);
  });

  it("nothing is asked of the server when nothing can go", async () => {
    photoOpens = false;
    const start = vi.fn();
    const r = await sendFiles(picked(file("a.heic", "image/heic", "x"), file("b.gif", "image/gif", "y")), start as any, async () => undefined, () => undefined);
    expect(start).not.toHaveBeenCalled();
    expect(r.failed.map((f) => f.key)).toEqual(["k0", "k1"]);
    expect(r.sent).toBe(0);
  });

  it("a batch the server didn't take keeps every file listed with why, each refused photo with its own reason", async () => {
    photoOpens = false;
    const r = await sendFiles(
      picked(file("a.heic", "image/heic", "x"), file("log.csv", "text/csv")),
      async () => {
        throw new Error("This link doesn't work any more");
      },
      async () => undefined,
      () => undefined,
    );
    expect(r.failed.map((f) => [f.key, f.reason])).toEqual([
      ["k0", expect.stringMatching(/HEIC/)],
      ["k1", "This link doesn't work any more"],
    ]);
    expect(r.doneKeys).toEqual([]);
  });

  it("a mixed batch reports every file: what went, what was already on file, and each failure with its reason", async () => {
    const cancelled: string[] = [];
    let progress: any = {};
    uploadFails.add("c/s2/flaky.csv");
    const r = await sendFiles(
      picked(file("good.csv", "text/csv"), file("again.csv", "text/csv"), file("flaky.csv", "text/csv"), file("weird.csv", "text/csv"), file("lost.csv", "text/csv")),
      async (ms) => ({
        files: [
          { name: ms[0].name, sourceId: "s0", path: "c/s0/good.csv", token: "t", signedUrl: "u", duplicateOf: null, problem: null, kind: "csv" },
          { name: ms[1].name, sourceId: null, path: null, token: null, duplicateOf: "Block 3.csv", problem: null, kind: "csv" },
          { name: ms[2].name, sourceId: "s2", path: "c/s2/flaky.csv", token: "t", signedUrl: "u", duplicateOf: null, problem: null, kind: "csv" },
          { name: ms[3].name, sourceId: null, path: null, token: null, duplicateOf: null, problem: "Files up to 25 MB", kind: "csv" },
          // the server answered for four of five: the fifth is a failure, never skipped silently
        ],
      }),
      async (id, _x, failed) => void (failed && cancelled.push(id)),
      (p) => (progress = p),
    );
    expect(r.sent).toBe(1);
    expect(r.duplicates).toBe(1);
    expect(r.doneKeys).toEqual(["k0", "k1"]);
    expect(r.failed.map((f) => [f.key, f.reason])).toEqual([
      ["k2", "Network error during upload"],
      ["k3", "Files up to 25 MB"],
      ["k4", expect.stringMatching(/didn't start/)],
    ]);
    expect(cancelled).toEqual(["s2"]);
    expect(progress.k2).toMatchObject({ state: "failed", note: "Network error during upload" });
    expect(progress.k4.state).toBe("failed");
  });
});

describe("what a batch says, and whether the sheet closes", () => {
  it("a failure keeps the sheet open and says everything in one message", () => {
    const o = batchOutcome({ sent: 2, duplicates: 1, failed: [{ key: "k", name: "old.xls", reason: "Old Excel (.xls): save it as .xlsx and add it again" }] }, { noteAdded: true });
    expect(o).toEqual({ tone: "error", title: "1 didn't go, 3 added, 1 already added", description: "old.xls: Old Excel (.xls): save it as .xlsx and add it again", close: false });
  });

  it("several failures point to the list", () => {
    const o = batchOutcome({ sent: 0, duplicates: 0, failed: [{ key: "a", name: "a.csv", reason: "x" }, { key: "b", name: "b.csv", reason: "y" }] });
    expect(o.tone).toBe("error");
    expect(o.title).toBe("2 didn't go");
    expect(o.description).toMatch(/and 1 more, listed below/);
    expect(o.close).toBe(false);
  });

  it("a note that didn't go keeps the sheet open too", () => {
    const o = batchOutcome({ sent: 1, duplicates: 0, failed: [] }, { noteFailed: "Network error" });
    expect(o).toMatchObject({ tone: "error", title: "1 didn't go, 1 added", description: "Your note: Network error", close: false });
  });

  it("only when everything went does it close, with what was already on file in the same message", () => {
    expect(batchOutcome({ sent: 2, duplicates: 1, failed: [] })).toEqual({ tone: "success", title: "2 added: Cleo is reading them · 1 already added", description: null, close: true });
    expect(batchOutcome({ sent: 0, duplicates: 1, failed: [] })).toMatchObject({ tone: "message", title: "Already added: not read twice", close: true });
    expect(batchOutcome({ sent: 1, duplicates: 0, failed: [] }, { sentTitle: () => "Sent. Thank you!" }).title).toBe("Sent. Thank you!");
    expect(batchOutcome({ sent: 0, duplicates: 0, failed: [] }).tone).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* F24: the server stores the type that went up; the worker never sends HEIC */

describe("the server", () => {
  let db: FakeDb;
  beforeEach(() => {
    modelCalls = 0;
    db = new FakeDb({
      clients: [{ id: CLIENT, first_name: "Mel", user_id: null, preferred_weight_unit: "kg", weight_unit_confirmed_at: "2026-01-01" }],
      competitions: [{ id: COMP, client_id: CLIENT, name: "Provincials", meet_date: "2026-12-12", status: "upcoming", athlete_info: {} }],
    });
    (db as any).storage = {
      from: () => ({
        createSignedUploadUrl: async (p: string) => ({ data: { token: "tok", signedUrl: `https://upload.test/${p}` }, error: null }),
      }),
    };
  });
  const base = { clientId: CLIENT, competitionId: COMP, provider: "primary_coach", providerName: "Shaina", purposes: [], context: null, uploadedBy: "coach-1", viaLinkId: null, replacesId: null };

  it("stores the canonical type, whatever the browser called it, and refuses what can't be stored up front", async () => {
    const r = await startUploads(db as any, {
      ...base,
      files: [
        { name: "log.csv", size: 100, type: "application/vnd.ms-excel", hash: null },
        { name: "IMG_1234.HEIC", size: 100, type: "image/heic", hash: null },
        { name: "clip.mkv", size: 100, type: "video/x-matroska", hash: null },
      ],
    });
    expect(r.files[0].sourceId).toBeTruthy();
    expect(db.rows("athlete_intel_sources")).toHaveLength(1);
    expect(db.rows("athlete_intel_sources")[0]).toMatchObject({ kind: "csv", mime: "text/csv" });
    expect(r.files[1]).toMatchObject({ sourceId: null, problem: expect.stringMatching(/HEIC.*JPEG/) });
    expect(r.files[2]).toMatchObject({ sourceId: null, problem: expect.stringMatching(/MP4, MOV or WebM/) });
  });

  it("a HEIC photo already stored fails with why, without a model call or an attempt", async () => {
    db.rows("athlete_intel_sources").push({
      id: "s-heic",
      client_id: CLIENT,
      competition_id: COMP,
      kind: "image",
      file_name: "IMG_1234.HEIC",
      file_path: `${CLIENT}/s-heic/IMG_1234.HEIC`,
      mime: "image/heic",
      provider: "athlete",
      provider_name: null,
      purposes: [],
      status: "queued",
      attempts: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    const r = await runIntelTick(db as any, "s-heic");
    const row = db.rows("athlete_intel_sources")[0];
    expect(r.status).toBe("failed");
    expect(row.status).toBe("failed");
    expect(row.error).toMatch(/HEIC.*JPEG/);
    expect(row.attempts).toBe(0);
    expect(modelCalls).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* F30: who it's from                                                   */

describe("who information is attributed to", () => {
  it("a name never follows the coach to another role", () => {
    const remembered = { provider: "other_coach" as const, name: "Mike" };
    expect(nameForProvider("primary_coach", { remembered, coachName: "Sarah" })).toBe("Sarah");
    expect(nameForProvider("other_coach", { remembered, coachName: "Sarah" })).toBe("Mike");
    expect(nameForProvider("other", { remembered, coachName: "Sarah" })).toBe("");
    expect(nameForProvider("athlete", { remembered, coachName: "Sarah" })).toBe("");
    expect(nameForProvider("primary_coach", { remembered: { provider: "primary_coach", name: "Sarah K" }, coachName: "Sarah" })).toBe("Sarah K");
    expect(nameForProvider("primary_coach", { remembered: null, coachName: null })).toBe("");
  });

  it("a name is remembered only with a role that takes one", () => {
    expect(rememberEntry("handler", "Mike")).toEqual({ provider: "handler", name: "" });
    expect(rememberEntry("athlete", "Mike")).toEqual({ provider: "athlete", name: "" });
    expect(rememberEntry("other_coach", " Mike ")).toEqual({ provider: "other_coach", name: "Mike" });
  });

  it("the handler is stored by their own name, never one typed in", () => {
    expect(attributedName("handler", "Mike", "Coach Jared")).toBe("Coach Jared");
    expect(attributedName("handler", "Mike", null)).toBeNull();
    expect(attributedName("other_coach", " Mike ", "Coach Jared")).toBe("Mike");
    expect(attributedName("primary_coach", "", "Coach Jared")).toBeNull();
  });

  it("a staff member's name comes from their records", async () => {
    const db = new FakeDb({ coaches: [{ user_id: "u1", first_name: "Jared", full_name: "Jared James" }], profiles: [{ id: "u2", full_name: "Sam Lee" }] });
    expect(await staffDisplayName(db as any, "u1")).toBe("Coach Jared");
    expect(await staffDisplayName(db as any, "u2")).toBe("Coach Sam");
    expect(await staffDisplayName(db as any, "u3")).toBeNull();
    expect(await staffDisplayName(db as any, null)).toBeNull();
  });

  it("'Me (handler)' is only the picker's word: everyone else reads who it was", () => {
    expect(PROVIDER_PICK_LABEL.handler).toBe("Me (handler)");
    expect(PROVIDER_LABEL.handler).not.toMatch(/\bme\b/i);
    const fact = (provider: any, provider_name: string | null) =>
      ({
        id: `f-${provider}-${provider_name}`,
        client_id: CLIENT,
        competition_id: COMP,
        source_id: "s1",
        kind: "instruction",
        lift: null,
        date: null,
        data: { text: "Take your time on the opener" },
        quote: null,
        location: null,
        confidence: "high",
        scope: "meet",
        provider,
        provider_name,
        basis: "source",
        status: "active",
        dedupe_key: `k-${provider}-${provider_name}`,
        received_at: "2026-11-26T00:00:00Z",
      }) as any;
    expect(gameplanIntel([fact("handler", null)], COMP).instructions).toEqual(["Game day handler: Take your time on the opener"]);
    expect(gameplanIntel([fact("handler", "Coach Jared")], COMP).instructions).toEqual(["Coach Jared: Take your time on the opener"]);
  });

  describe("an answer given by someone else", () => {
    beforeAll(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-11-26T18:00:00Z"));
    });
    afterAll(() => vi.useRealTimers());

    it("never keeps the original provider's name", async () => {
      const db = new FakeDb(
        {
          clients: [{ id: CLIENT, first_name: "Mel", user_id: null, preferred_weight_unit: "kg", weight_unit_confirmed_at: "2026-01-01" }],
          competitions: [{ id: COMP, client_id: CLIENT, name: "Provincials", meet_date: "2026-12-12", status: "upcoming", athlete_info: {} }],
          athlete_intel_facts: [
            {
              id: "f-risk",
              client_id: CLIENT,
              competition_id: null,
              source_id: null,
              kind: "risk",
              lift: "squat",
              date: "2026-11-20",
              data: { text: "Left hip tight in the hole", place: "hip", status: "current" },
              provider: "primary_coach",
              provider_name: "Mike",
              basis: "source",
              status: "active",
              scope: "athlete",
              confidence: "high",
              dedupe_key: "risk|hip",
              received_at: "2026-11-20T00:00:00Z",
            },
          ],
          athlete_intel_questions: [{ id: "q1", client_id: CLIENT, competition_id: COMP, key: "risk:hip", fact_ids: ["f-risk"], answer_spec: { kind: "choice", options: [{ value: "manageable" }] }, status: "open", ask_who: ["handler"], priority: 80 }],
        },
        { athlete_intel_facts: [["client_id", "dedupe_key"]], athlete_intel_questions: [["client_id", "competition_id", "key"]] },
      );
      await answerQuestion(db as any, db.rows("athlete_intel_questions")[0], { value: "manageable" }, { userId: "handler-1", role: "handler" });
      const answer = db.rows("athlete_intel_facts").find((f) => f.basis === "answer");
      expect(answer).toMatchObject({ provider: "handler", provider_name: null });
    });
  });
});

/* ------------------------------------------------------------------ */
/* F31: what's said once a file is read                                 */

describe("a file's summary", () => {
  const meet = (field: string, value: string) => ({ kind: "note" as const, data: { text: `${field} ${value}`, meetLogistics: { field, value } } as any });
  it("counts a meet file's details instead of 'nothing new'", () => {
    const s = summarize([meet("weigh_in_at", "07:00"), meet("lifting_start", "09:00")], "ai");
    expect(s.line).toBe("Read 2 meet details");
    expect(s.meetDetails).toBe(2);
  });
  it("counts notes read from a file", () => {
    expect(summarize([{ kind: "note", data: { text: "Sleeping better this week" } as any }], "ai").line).toBe("Read 1 note");
    expect(summarize([{ kind: "note", data: { text: "Sleeping better this week" } as any }], "none").line).toBe("Kept for reference");
    expect(summarize([], "ai").line).toBe("Nothing new for the meet in it");
  });
});

describe("the card's line once a file is read", () => {
  const now = Date.parse("2026-11-26T18:00:00Z");
  const at = (h: number) => new Date(now - h * 3600_000).toISOString();
  const o = { now, athleteFirst: "Mel", meetDetailsToConfirm: false };

  it("the newest file that failed is said, with why, over an older one that was read", () => {
    const l = latestLine(
      [
        { id: "new", status: "failed", file_name: "scan.pdf", error: "It couldn't be read (timeout). Try again, or type the key details.", updated_at: at(30) },
        { id: "old", status: "ready", file_name: "log.xlsx", summary: { line: "Read 4 completed sets", counts: { training: 2 } } as any, analyzed_at: at(0.5) },
      ],
      o,
    );
    expect(l).toMatchObject({ sourceId: "new", tone: "failed", text: "couldn't be read.", tail: expect.stringMatching(/timeout/) });
  });

  it("files still being read are skipped for the newest finished one", () => {
    const l = latestLine(
      [
        { id: "q", status: "queued", file_name: "b.pdf" },
        { id: "r", status: "ready", file_name: "log.xlsx", summary: { line: "Read 4 completed sets", counts: { training: 2 } } as any, analyzed_at: at(1) },
      ],
      o,
    );
    expect(l).toMatchObject({ sourceId: "r", tone: "ok", text: "Read 4 completed sets.", tail: "Incorporated into Mel's preparation." });
  });

  it("a partly read file says why it's waiting", () => {
    const l = latestLine([{ id: "w", status: "waiting_consent", file_name: "notes.pdf", error: "This file can only be read with AI, and Mel hasn't allowed AI processing.", summary: { line: "Kept for reference" } as any, updated_at: at(1) }], o);
    expect(l).toMatchObject({ tone: "partial", text: "partly read: Kept for reference.", tail: expect.stringMatching(/allowed AI/) });
    expect(JSON.stringify(l)).not.toMatch(/Read and organized/);
  });

  it("footage kept for reference is only that", () => {
    const l = latestLine([{ id: "v", status: "stored", file_name: "squat.mov", summary: { line: "Footage kept for reference", counts: {} } as any, analyzed_at: at(1) }], o);
    expect(l).toEqual({ sourceId: "v", name: "squat.mov", tone: "ok", text: "Footage kept for reference.", tail: null });
  });

  it("a meet file asks for confirmation only when there are meet details to confirm", () => {
    const src = { id: "m", status: "ready", file_name: "schedule.pdf", summary: { line: "Read 3 meet details", counts: { note: 3 }, meetDetails: 3 } as any, analyzed_at: at(1) };
    expect(latestLine([src], { ...o, meetDetailsToConfirm: true })?.tail).toBe("Confirm the meet details below.");
    expect(latestLine([src], o)?.tail).toBeNull();
    const log = { id: "l", status: "ready", file_name: "log.xlsx", summary: { line: "Read 4 completed sets", counts: { training: 2 } } as any, analyzed_at: at(1) };
    expect(latestLine([log], { ...o, meetDetailsToConfirm: true })?.tail).toBe("Incorporated into Mel's preparation.");
  });

  it("a moved forecast is said instead; an old read says nothing", () => {
    const moved = { id: "i", status: "ready", file_name: "log.xlsx", summary: { line: "Read 6 completed sets", counts: { training: 3 }, impact: { competitionId: COMP, before: 400, after: 412.5 } } as any, analyzed_at: at(1) };
    expect(latestLine([moved], o)?.tail).toBe("Expected total 400 → 412.5 kg.");
    expect(latestLine([{ ...moved, analyzed_at: at(7) }], o)).toBeNull();
  });
});
