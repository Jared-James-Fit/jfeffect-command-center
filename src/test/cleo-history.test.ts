/**
 * Program history: Cleo's program changes keep a restore point and Undo puts
 * the day back, without ever touching a day the client has trained.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
let tables: Record<string, Row[]> = {};

/** A tiny in-memory stand-in for the Supabase query builder (what these paths use). */
function fakeDb() {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let op: "select" | "update" | "delete" | "insert" = "select";
      let patch: Row | Row[] = {};
      let order: string | null = null;
      let limit = Infinity;
      const rowsOf = () => (tables[table] ??= []);
      const matches = () => rowsOf().filter((r) => filters.every((f) => f(r)));
      const run = () => {
        if (op === "insert") {
          const list = (Array.isArray(patch) ? patch : [patch]).map((r) => ({ id: r.id ?? `id-${Math.random().toString(36).slice(2, 9)}`, created_at: new Date().toISOString(), ...r }));
          rowsOf().push(...list);
          return list;
        }
        const hit = matches();
        if (op === "update") hit.forEach((r) => Object.assign(r, patch));
        if (op === "delete") tables[table] = rowsOf().filter((r) => !hit.includes(r));
        let out = [...hit];
        if (order) out.sort((a, b) => (a[order!] ?? 0) - (b[order!] ?? 0));
        // A real database hands back copies, never the stored rows.
        return out.slice(0, limit).map((r) => structuredClone(r));
      };
      const q: any = {
        select: () => q,
        eq: (k: string, v: any) => (filters.push((r) => r[k] === v), q),
        neq: (k: string, v: any) => (filters.push((r) => r[k] !== v), q),
        is: (k: string, v: any) => (filters.push((r) => (r[k] ?? null) === v), q),
        in: (k: string, vs: any[]) => (filters.push((r) => vs.includes(r[k])), q),
        gt: (k: string, v: any) => (filters.push((r) => r[k] > v), q),
        gte: (k: string, v: any) => (filters.push((r) => r[k] >= v), q),
        order: (k: string) => ((order = k), q),
        limit: (n: number) => ((limit = n), q),
        update: (p: Row) => ((op = "update"), (patch = p), q),
        delete: () => ((op = "delete"), q),
        insert: (p: Row | Row[]) => ((op = "insert"), (patch = p), q),
        maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
        single: async () => ({ data: run()[0] ?? null, error: null }),
        then: (res: any, rej: any) => Promise.resolve({ data: run(), error: null }).then(res, rej),
      };
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  };
}

const db = fakeDb();
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));

const DAY = "day-1";
const row = (id: string, sort_order: number, exercise_id: string, extra: Row = {}) => ({ id, day_id: DAY, sort_order, exercise_id, sets: 3, reps_text: "8", created_at: "x", updated_at: "x", ...extra });

beforeEach(() => {
  tables = {
    clients: [{ id: "c1" }],
    pl_blocks: [{ id: "b1", client_id: "c1", client_visible: true }],
    pl_weeks: [{ id: "w1", block_id: "b1", week_index: 1 }],
    pl_days: [{ id: DAY, week_id: "w1", day_index: 1, title: "Monday", is_custom: false }],
    pl_exercise_rows: [row("r1", 0, "squat"), row("r2", 1, "bench")],
    pl_day_completions: [],
    pl_row_results: [],
    pl_program_versions: [],
  };
});

describe("Cleo program history", () => {
  it("keeps a restore point for an edit and Undo puts the day back exactly", async () => {
    const h = await import("@/lib/cleo-history.server");
    const cap = await h.captureBefore(db, "edit_program_day", { day_id: DAY, scope: "this", changes: [] });
    expect(cap?.clientId).toBe("c1");

    // What the edit did: added calf raises as the 3rd exercise and changed bench to 5 sets.
    tables.pl_exercise_rows.push(row("r3", 2, "calf"));
    tables.pl_exercise_rows.find((r) => r.id === "r2")!.sets = 5;
    await h.saveVersion(db, cap!, "edit_program_day", { day_id: DAY }, "Add calf raises", "action-1", "u1");
    const v = tables.pl_program_versions[0];
    expect(v).toMatchObject({ client_id: "c1", kind: "edit_program_day", cleo_action_id: "action-1" });

    const out = await h.restoreVersion({ supabase: db, userId: "u1" }, v.id);
    expect(out).toMatch(/Put back 1 day/);
    expect(tables.pl_exercise_rows.map((r) => r.id).sort()).toEqual(["r1", "r2"]);
    expect(tables.pl_exercise_rows.find((r) => r.id === "r2")!.sets).toBe(3);
    // Marked undone, and the state before the undo is itself a restore point.
    expect(tables.pl_program_versions.find((x) => x.id === v.id)!.restored_at).toBeTruthy();
    expect(tables.pl_program_versions.some((x) => x.source === "restore")).toBe(true);
    await expect(h.restoreVersion({ supabase: db, userId: "u1" }, v.id)).rejects.toThrow(/already undone/);
  });

  it("never rewrites a day the client has since trained", async () => {
    const h = await import("@/lib/cleo-history.server");
    const cap = await h.captureBefore(db, "edit_program_day", { day_id: DAY, scope: "this", changes: [] });
    tables.pl_exercise_rows.push(row("r3", 2, "calf"));
    await h.saveVersion(db, cap!, "edit_program_day", { day_id: DAY }, "Add calf raises", null, "u1");
    tables.pl_row_results.push({ row_id: "r3", client_id: "c1" });

    const v = tables.pl_program_versions[0];
    await expect(h.restoreVersion({ supabase: db, userId: "u1" }, v.id)).rejects.toThrow(/stays as trained/);
    expect(tables.pl_exercise_rows.map((r) => r.id)).toContain("r3");
    // A failed undo can be tried again later.
    expect(tables.pl_program_versions[0].restored_at).toBeNull();
  });

  it("deletes an extra workout card completely, and Undo puts it back", async () => {
    tables.pl_days.push({ id: "extra", week_id: "w1", day_index: 6, title: "Calf Finisher", is_custom: true, scheduled_date: "2026-10-12" });
    tables.pl_exercise_rows.push(row("rx", 0, "calf", { day_id: "extra" }));
    tables.pl_scheduled_workouts = [{ id: "s-extra", client_id: "c1", source_day_id: "extra", scheduled_date: "2026-10-12" }];
    const program = await import("@/lib/cleo-program.server");
    const h = await import("@/lib/cleo-history.server");

    const card = await program.describeProgramAction(db, "remove_workout", { workout_id: "s-extra" }, "2026-10-12");
    expect(card).toMatch(/Delete .*extra workout "Calf Finisher".*whole card/);

    const cap = await h.captureBefore(db, "remove_workout", { workout_id: "s-extra" });
    expect(await program.executeProgramAction({ supabase: db, userId: "u1" }, "remove_workout", { workout_id: "s-extra" }, "2026-10-12")).toBe("Workout card deleted.");
    expect(tables.pl_days.some((d) => d.id === "extra")).toBe(false);
    expect(tables.pl_scheduled_workouts).toHaveLength(0);
    // The Monday workout is untouched.
    expect(tables.pl_days.some((d) => d.id === DAY)).toBe(true);

    await h.saveVersion(db, cap!, "remove_workout", { workout_id: "s-extra" }, card, null, "u1");
    expect(await h.restoreVersion({ supabase: db, userId: "u1" }, tables.pl_program_versions[0].id)).toBe("Workout card put back.");
    expect(tables.pl_days.find((d) => d.id === "extra")?.title).toBe("Calf Finisher");
    expect(tables.pl_scheduled_workouts.map((x) => x.id)).toEqual(["s-extra"]);
  });

  it("won't delete a workout that was started", async () => {
    tables.pl_days.push({ id: "extra", week_id: "w1", day_index: 6, title: "Calf Finisher", is_custom: true });
    tables.pl_scheduled_workouts = [{ id: "s-extra", client_id: "c1", source_day_id: "extra", scheduled_date: "2026-10-12" }];
    tables.pl_day_completions.push({ day_id: "extra", scheduled_workout_id: "s-extra", started_at: "2026-10-12T20:00:00Z" });
    const program = await import("@/lib/cleo-program.server");
    await expect(program.describeProgramAction(db, "remove_workout", { workout_id: "s-extra" }, "2026-10-12")).rejects.toThrow(/started or logged/);
  });

  it("only versions program and nutrition changes", async () => {
    const h = await import("@/lib/cleo-history.server");
    expect(h.isVersionedKind("edit_program_day")).toBe(true);
    expect(h.isVersionedKind("set_nutrition_targets")).toBe(true);
    expect(h.isVersionedKind("send_message")).toBe(false);
    expect(await h.captureBefore(db, "send_message" as any, {})).toBeNull();
  });
});

describe("Program archive (coach saves and deleted blocks)", () => {
  const saved = (rows: Row[]) => ({ id: "v-save", client_id: "c1", block_id: "b1", kind: "block_save", source: "coach", summary: "Before edits to Peak", payload: { v: 1, days: [{ id: DAY, rows }] }, created_at: new Date().toISOString(), restored_at: null });

  it("Restore puts a saved version's exercises back, and keeps the current state as a Redo", async () => {
    const h = await import("@/lib/cleo-history.server");
    tables.pl_program_versions.push(saved(structuredClone(tables.pl_exercise_rows)));
    // the coach's next save: bench removed, squat changed, calf raises added
    tables.pl_exercise_rows = tables.pl_exercise_rows.filter((r) => r.id !== "r2");
    tables.pl_exercise_rows[0].sets = 9;
    tables.pl_exercise_rows.push(row("r3", 1, "calf"));

    const out = await h.restoreVersion({ supabase: db, userId: "coach-1" }, "v-save");
    expect(out).toMatch(/Put back 1 workout\./);
    expect(tables.pl_exercise_rows.map((r) => r.id).sort()).toEqual(["r1", "r2"]);
    expect(tables.pl_exercise_rows.find((r) => r.id === "r1")!.sets).toBe(3);
    const redo = tables.pl_program_versions.find((x) => x.source === "restore")!;
    expect(redo).toMatchObject({ kind: "block_save", block_id: "b1", created_by: "coach-1" });
    expect(redo.payload.days[0].rows.map((r: Row) => r.id).sort()).toEqual(["r1", "r3"]);
  });

  it("leaves trained workouts alone and says so when nothing could be put back", async () => {
    const h = await import("@/lib/cleo-history.server");
    tables.pl_program_versions.push(saved([row("r1", 0, "squat")]));
    tables.pl_row_results.push({ row_id: "r2", client_id: "c1" });
    await expect(h.restoreVersion({ supabase: db, userId: "coach-1" }, "v-save")).rejects.toThrow(/stay as trained/);
    expect(tables.pl_exercise_rows.map((r) => r.id)).toContain("r2");
    expect(tables.pl_program_versions[0].restored_at).toBeNull();
  });

  it("can't put exercises back into a workout that's gone from the block", async () => {
    const h = await import("@/lib/cleo-history.server");
    tables.pl_program_versions.push(saved([row("r1", 0, "squat")]));
    tables.pl_days[0].deleted_at = "2026-12-12T00:00:00Z";
    await expect(h.restoreVersion({ supabase: db, userId: "coach-1" }, "v-save")).rejects.toThrow(/aren't on the block any more/);
  });

  it("Cleo's delete labels the block the database already kept, instead of keeping it twice", async () => {
    const h = await import("@/lib/cleo-history.server");
    const startedAt = new Date(Date.now() - 5000).toISOString();
    tables.pl_program_versions.push({ id: "v-del", client_id: "c1", block_id: "b1", kind: "delete_block", source: "delete", summary: "Deleted block: Peak", payload: { v: 1, deletedBlock: { block: { id: "b1" }, weeks: [], days: [], rows: [], scheduled: [] } }, created_at: new Date().toISOString(), restored_at: null });
    await h.saveVersion(db, { clientId: "c1", blockId: "b1", snapshot: { v: 1, deletedBlock: { block: { id: "b1" }, weeks: [], days: [], rows: [], scheduled: [] } }, startedAt }, "delete_block", { block_id: "b1" }, "Delete Peak", "action-9", "u1");
    expect(tables.pl_program_versions).toHaveLength(1);
    expect(tables.pl_program_versions[0]).toMatchObject({ id: "v-del", source: "cleo", cleo_action_id: "action-9", summary: "Delete Peak" });
  });

  it("the database keeps every deleted block and a restore point before each editing session", () => {
    const sql = readFileSync("drizzle/migrations/0063_program_archive.sql", "utf8");
    const journal = JSON.parse(readFileSync("drizzle/migrations/meta/_journal.json", "utf8"));
    expect(journal.entries.map((e: any) => e.tag)).toContain("0063_program_archive");
    expect(sql).toMatch(/CREATE TRIGGER pl_keep_deleted_block BEFORE DELETE ON public\.pl_blocks/);
    // triggers fire by name: the logged-history guard runs first, so a refused delete keeps nothing
    expect("pl_guard_history_delete" < "pl_keep_deleted_block").toBe(true);
    // a client being deleted takes its history with it (no orphan row breaks that delete)
    expect(sql).toMatch(/NOT EXISTS \(SELECT 1 FROM public\.clients WHERE id = OLD\.client_id\)/);
    expect(sql).toMatch(/interval '10 minutes'/);
    expect(sql).toMatch(/coached_client_ids\(\)/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.pl_keep_block_version\(uuid\) FROM PUBLIC, anon/);

    const builder = readFileSync("src/routes/_authenticated/admin/blocks.$blockId.tsx", "utf8");
    const persist = builder.slice(builder.indexOf("const persist = async () => {"));
    expect(persist.indexOf("await keepVersionBeforeSave()")).toBeGreaterThan(-1);
    expect(persist.indexOf("await keepVersionBeforeSave()")).toBeLessThan(persist.indexOf("updateBlock("));
    expect(builder).toMatch(/rpc\("pl_keep_block_version"/);
    expect(builder).toMatch(/<ProgramHistorySheet/);
  });
});

describe("Cleo's models", () => {
  it("Cleo's brain is the routing table's assistant route: the OpenAI key, a fallback, never Lovable credits", async () => {
    const { cleoRoute } = await import("@/lib/cleo-model.server");
    const r = cleoRoute(null);
    expect(r.models.length).toBeGreaterThan(1);
    for (const m of r.models) expect(m).toMatch(/^openai:/);
    // an admin override naming an OpenAI model wins; one naming a gateway model is dropped (no Lovable credits, Nov 24 2026)
    expect(cleoRoute({ assistant: ["openai:gpt-5-mini"] }).models).toEqual(["openai:gpt-5-mini"]);
    expect(cleoRoute({ assistant: ["gateway:google/gemini-3-flash-preview"] }).models).toEqual(r.models);
    // only the benchmark's own list compares gateway models; its list and effort replace the route's
    expect(cleoRoute(null, { models: ["openai:gpt-5-mini"], effort: "medium" })).toMatchObject({ models: ["openai:gpt-5-mini"], effort: "medium" });
    expect(cleoRoute(null, { models: ["not a model"] }).models).toEqual(r.models);
  });

  it("on the OpenAI key: Responses API, reasoning carried between look-ups, nothing stored, a per-person cache", async () => {
    const prev = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "test";
    try {
      const { cleoModel } = await import("@/lib/cleo-model.server");
      const m = await cleoModel("openai:gpt-5.5", { effort: "low", userId: "u1" });
      expect(m.providerOptions?.openai).toMatchObject({ store: false, reasoningEffort: "low", include: ["reasoning.encrypted_content"], promptCacheKey: "cleo:u1" });
      expect(String(m.model.provider)).toContain("responses");
      const mini = await cleoModel("openai:gpt-4.1-mini", { effort: "low", userId: "u1" });
      expect(mini.providerOptions?.openai.reasoningEffort).toBeUndefined();
    } finally {
      process.env.OPENAI_API_KEY = prev;
    }
  });

  it("moves to the next model when one is refused, rate limited, down or slow; never when the account is out of credit", async () => {
    const { cleoFailure } = await import("@/lib/cleo-model.server");
    expect(cleoFailure({ statusCode: 500 }).retry).toBe(true);
    expect(cleoFailure({ statusCode: 429 }).retry).toBe(true);
    expect(cleoFailure({ name: "TimeoutError" }).retry).toBe(true);
    expect(cleoFailure({ statusCode: 401 }).retry).toBe(false);
    expect(cleoFailure({ statusCode: 429, responseBody: '{"error":{"code":"insufficient_quota"}}' })).toMatchObject({ retry: false, quota: true });
  });

  it("the answer path reads its context at once and keeps the time with the question, so the prompt caches", () => {
    const server = readFileSync("src/lib/summer.server.ts", "utf8");
    expect(server).not.toContain("createOpenAICompatible");
    // the benchmark's models first, else the Control Center's model and effort ahead of the route's fallbacks
    expect(server).toContain("cleoRoute(override, opts.bench ?? { models: [cfg.model.primary");
    // the books and the owed read run alongside the rest, not after it
    expect(server).toContain("const [booksPart, app, links, history");
    const system = server.slice(server.indexOf("const system = wellFormed(["), server.indexOf('].join("\\n"));', server.indexOf("const system = wellFormed([")));
    expect(system.length).toBeGreaterThan(100);
    expect(system.indexOf("buildVoicePrompt")).toBeLessThan(system.indexOf("booksSection"));
    expect(system.indexOf("booksSection")).toBeLessThan(system.indexOf("buildAppContext"));
    expect(system).not.toContain("toLocaleString");
    expect(server).toContain("const ask = wellFormed(`${now}\\n${input.message.trim()");
  });

  it("Cleo's tools aren't strict, so the model never fills an optional field with a placeholder", () => {
    const server = readFileSync("src/lib/summer.server.ts", "utf8");
    expect(server).toContain("[name, { ...(t as any), strict: false }]");
  });
});

describe("Cleo's voices", () => {
  it("maps picker values to server voices, defaulting to Smooth (old saved picks too)", async () => {
    const { serverVoiceOf, serverVoiceValue } = await import("@/lib/cleo-voices");
    expect(serverVoiceOf("summer")).toBe("smooth");
    expect(serverVoiceOf("summer:warm")).toBe("warm");
    expect(serverVoiceOf("summer:deep")).toBe("smooth");
    expect(serverVoiceOf("summer:neutral")).toBe("smooth");
    expect(serverVoiceOf("com.apple.voice.Samantha")).toBeNull();
    expect(serverVoiceValue("smooth")).toBe("summer");
    expect(serverVoiceValue("soft")).toBe("summer:soft");
  });

  it("asks for a smooth, natural voice and never gives Cleo a gender (each voice id sets the sound)", async () => {
    const { SUMMER_VOICE_STYLE } = await import("@/lib/summer.server");
    expect(SUMMER_VOICE_STYLE).toMatch(/smooth, warm, natural voice/);
    expect(SUMMER_VOICE_STYLE).not.toMatch(/female|woman|girl|\bmale\b/i);
  });

  it("speaks with OpenAI's voices only (the Lovable gateway's Google voices are gone)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/lib/summer.server.ts", "utf8");
    expect(src).toContain('name: "openai:gpt-4o-mini-tts"');
    expect(src).not.toContain("lovable:");
    expect(src).not.toContain("LOVABLE_API_KEY");
    expect(src).toContain('smooth: { openai: ["marin", "nova"]');
  });
});

describe("Cleo's thinking music", () => {
  it("is subtle lo-fi chill: soft seventh chords with a few rounded notes, fading in after a pause", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/lib/app-sounds.ts", "utf8");
    expect(src).toContain("export function thinkingMusic(");
    expect(src).toMatch(/Dmaj7: A3 D4 F#4 A4 \| D5 F#5 A5 C#6/);
    expect(src).toMatch(/Gmaj7: G3 B3 D4 F#4/);
    // Sparse, unhurried notes with a soft attack (no plinky music box).
    expect(src).toContain("const STEP = 0.6;");
    expect(src).toContain("rand() < 0.3");
    expect(src).toContain("g.gain.linearRampToValueAtTime(vel * level, t + 0.06)");
    expect(src).toContain("master.gain.linearRampToValueAtTime(1, t0 + 1.2)");
    // Still follows the sounds toggle and stays quiet for quick answers.
    expect(src).toMatch(/startThinkingSound\(\): \(\) => void \{\n  if \(typeof window === "undefined" \|\| !appSoundsEnabled\(\)\) return/);
    expect(src).toMatch(/\}, 350\);/);
  });

  it("never puts two notes a semitone apart (inside a chord, or where one chord fades into the next)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/lib/app-sounds.ts", "utf8");
    const pads = [...src.matchAll(/\{ pad: \[([\d., ]+)\], tones: \[([\d., ]+)\] \}/g)].map((m) => ({
      pad: m[1].split(",").map(Number),
      tones: m[2].split(",").map(Number),
    }));
    expect(pads).toHaveLength(4);
    const semis = (a: number, b: number) => Math.abs(Math.round(12 * Math.log2(a / b)));
    const clash = (notes: number[]) => notes.some((a, i) => notes.some((b, j) => i < j && semis(a, b) % 12 === 1 && semis(a, b) < 12));
    pads.forEach((p, i) => {
      expect(clash(p.pad)).toBe(false);
      expect(clash([...p.pad, ...p.tones])).toBe(false);
      expect(clash([...p.pad, ...pads[(i + 1) % pads.length].pad])).toBe(false);
    });
  });
});
