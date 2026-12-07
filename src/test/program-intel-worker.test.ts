vi.mock("@/lib/ai-consent/consent.server", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/ai-consent/consent.server")>(),
  requireClientAiConsent: async () => undefined,
}));

import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildGeneratorIntel } from "@/lib/program-intel/intelligence";
import { blockStructure, type GenerationSetup } from "@/lib/program-intel/recommend";
import type { IntelRecords } from "@/lib/program-intel/types";
import { homeGym, sparse } from "./program-intel-scenarios";

// The models, answered from the test (never a real call). Each call's model and prompt are kept.
// OpenAI models run in background mode: submitted, then polled; `stillThinking` makes the next polls say "running".
const replies: Array<string | Error> = [];
const calls: Array<{ model: string; system: string; prompt: string }> = [];
const background = new Map<string, string | Error>();
const bg = { stillThinking: 0, submitted: 0 };
vi.mock("@/lib/ai/model-client.server", () => {
  class ModelHttpError extends Error {
    constructor(public status: number, message: string) {
      super(message);
    }
  }
  const answer = () => {
    const r = replies.shift() ?? "{}";
    return r;
  };
  return {
    ModelHttpError,
    parseModelRef: (ref: string) => ({ via: ref.startsWith("openai:") ? "openai" : "gateway", family: "openai", id: ref }),
    callModel: vi.fn(async (model: string, r: any) => {
      calls.push({ model, system: r.system, prompt: r.prompt });
      const x = answer();
      if (x instanceof Error) throw x;
      return { text: x, model, usage: { input: 1000, output: 200, reasoning: null }, ms: 5 };
    }),
    submitBackground: vi.fn(async (model: string, r: any) => {
      calls.push({ model, system: r.system, prompt: r.prompt });
      const id = `resp-${++bg.submitted}`;
      background.set(id, answer());
      return { id };
    }),
    pollBackground: vi.fn(async (id: string) => {
      if (bg.stillThinking > 0) {
        bg.stillThinking--;
        return { status: "running" };
      }
      const x = background.get(id);
      if (x instanceof Error) return { status: "failed", error: x.message };
      return { status: "done", reply: { text: x ?? "{}", usage: { input: 1000, output: 200, reasoning: null } } };
    }),
  };
});
vi.mock("@/lib/pl-programs", () => ({ inferTimeProfileFromExercise: () => "strength" }));
vi.mock("@/lib/exercise-metadata", () => ({ defaultRestSeconds: () => 120 }));

/** A small in-memory stand-in for the service-role client (enough for the worker). */
function memoryDb(seed: Record<string, any[]>, opts: { canCoach?: boolean; failRowsInsert?: boolean } = {}) {
  const t: Record<string, any[]> = JSON.parse(JSON.stringify(seed));
  let n = 0;
  const table = (name: string) => (t[name] ??= []);
  class Q {
    f: Array<(r: any) => boolean> = [];
    op = "select";
    payload: any;
    want: "one" | "maybe" | null = null;
    rng: [number, number] | null = null;
    lim: number | null = null;
    constructor(public name: string) {}
    select() { return this; }
    insert(p: any) { this.op = "insert"; this.payload = p; return this; }
    update(p: any) { this.op = "update"; this.payload = p; return this; }
    upsert(p: any) { this.op = "insert"; this.payload = p; return this; }
    delete() { this.op = "delete"; return this; }
    eq(c: string, v: any) { this.f.push((r) => r[c] === v); return this; }
    neq(c: string, v: any) { this.f.push((r) => r[c] !== v); return this; }
    in(c: string, vs: any[]) { this.f.push((r) => vs.includes(r[c])); return this; }
    is(c: string, v: any) { this.f.push((r) => (v === null ? r[c] == null : r[c] === v)); return this; }
    gt(c: string, v: any) { this.f.push((r) => r[c] > v); return this; }
    gte(c: string, v: any) { this.f.push((r) => r[c] >= v); return this; }
    lt(c: string, v: any) { this.f.push((r) => r[c] < v); return this; }
    not() { return this; }
    order() { return this; }
    limit(x: number) { this.lim = x; return this; }
    range(a: number, b: number) { this.rng = [a, b]; return this; }
    maybeSingle() { this.want = "maybe"; return this; }
    single() { this.want = "one"; return this; }
    then(res: any, rej: any) { return Promise.resolve().then(() => this.exec()).then(res, rej); }
    exec() {
      const rows = table(this.name).filter((r) => this.f.every((fn) => fn(r)));
      let data: any;
      if (this.op === "select") {
        data = rows;
        if (this.rng) data = data.slice(this.rng[0], this.rng[1] + 1);
        if (this.lim != null) data = data.slice(0, this.lim);
      } else if (this.op === "insert") {
        if (this.name === "pl_exercise_rows" && opts.failRowsInsert) return { data: null, error: { message: "insert failed" } };
        const list = (Array.isArray(this.payload) ? this.payload : [this.payload]).map((p: any) => ({ id: `${this.name}-${++n}`, created_at: new Date(Date.now() + n).toISOString(), updated_at: new Date().toISOString(), ...p }));
        table(this.name).push(...list);
        data = list;
      } else if (this.op === "update") {
        for (const r of rows) Object.assign(r, JSON.parse(JSON.stringify(this.payload)), { updated_at: new Date(Date.now() + 1).toISOString() });
        data = rows;
      } else {
        t[this.name] = table(this.name).filter((r) => !rows.includes(r));
        if (this.name === "pl_blocks") {
          const gone = new Set(rows.map((r) => r.id));
          const weeks = table("pl_weeks").filter((w) => gone.has(w.block_id)).map((w) => w.id);
          t.pl_weeks = table("pl_weeks").filter((w) => !gone.has(w.block_id));
          const days = table("pl_days").filter((d) => weeks.includes(d.week_id)).map((d) => d.id);
          t.pl_days = table("pl_days").filter((d) => !weeks.includes(d.week_id));
          t.pl_exercise_rows = table("pl_exercise_rows").filter((r) => !days.includes(r.day_id));
        }
        data = rows;
      }
      if (this.want) data = Array.isArray(data) ? data[0] ?? null : data;
      return { data, error: null };
    }
  }
  return {
    tables: t,
    from: (name: string) => new Q(name),
    rpc: async (name: string, args: any) => {
      if (name === "program_intel_can_coach") return { data: opts.canCoach ?? true, error: null };
      if (name === "resolve_exercise_id") return { data: args._name === "Hamstring Curl" ? "e-hcurl" : null, error: null };
      return { data: null, error: null };
    },
  };
}

function seed(rec: IntelRecords, job: any) {
  return {
    clients: [{ ...rec.client, user_id: null }],
    client_goals_setup: rec.goals ? [{ ...rec.goals, client_id: "client-1" }] : [],
    pl_blocks: rec.blocks.map((b) => ({ ...b, client_id: "client-1" })),
    pl_weeks: rec.weeks.map((w) => ({ ...w, archived: false, deleted_at: null })),
    pl_days: rec.days.map((d) => ({ ...d, archived: false, deleted_at: null })),
    pl_exercise_rows: rec.rows,
    pl_row_results: rec.results.map((r) => ({ ...r, client_id: "client-1" })),
    pl_day_completions: rec.completions.map((c) => ({ ...c, client_id: "client-1" })),
    pl_workout_feedback: rec.feedback.map((f) => ({ ...f, client_id: "client-1" })),
    exercises: rec.exercises.map((e) => ({ ...e, archived: false })),
    pl_preps: rec.preps.map((p) => ({ ...p, client_id: "client-1" })),
    global_ai_config: [{ default_model: "test-model" }],
    program_intel_jobs: [job],
    program_intel_observations: [],
    program_intel_job_calls: [],
  };
}

const rec = homeGym();
const intel = buildGeneratorIntel(rec);
// a 4-week program of the coach's own length (the default is 12; this fixture's blocks are 4 weeks)
const recommended: GenerationSetup = { ...intel.recommendation.setup, weeks: 4, durationMode: "custom", blocks: blockStructure(intel.recommendation.setup.brain, 4, null) };
const job = (over: any = {}) => ({ id: "job-1", client_id: "client-1", kind: "generate", status: "pending", stage: null, scope: { kind: "history" }, brain: recommended.brain, instructions: null, options: { setup: recommended, edited: [], dataHash: intel.dataHash }, privacy_safe: false, attempts: 0, created_by: "coach-1", created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...over });

const strategyJson = (setup: GenerationSetup, over: any = {}) =>
  JSON.stringify({
    athlete_read: "Intermediate lifter, 4 days a week in a home gym with one cable column.",
    previous_program: { intent: "Strength + hypertrophy", outcome: "Every set done; squat and bench progressed." },
    keep: [{ item: "Competition Squat 1×/week, 5–8 reps", why: "Progressed with every set done", evidence: ["Competition Squat"] }],
    change: [{ item: "Bench top set then back-offs", why: "Bench progressed slower", evidence: [] }],
    prioritize: [],
    reduce: [],
    progression: { model: "Double progression at RPE 7–8", expected: "Load up on the main lifts", fatigue: "Week 4 lighter", success_criteria: ["Squat top set +5 kg"] },
    structure: { weeks: setup.weeks, days_per_week: setup.daysPerWeek, session_minutes: setup.sessionMinutes, blocks: (setup.blocks.length ? setup.blocks : [{ name: "Strength + hypertrophy", weeks: setup.weeks, objective: "Progress the main lifts" }]).map((b) => ({ name: b.name, weeks: b.weeks, objective: b.objective, phases: [{ week: b.weeks, phase: "Deload" }] })) },
    weekly_layout: Array.from({ length: setup.daysPerWeek }, (_, i) => ({ day: i + 1, title: ["Lower A", "Upper A", "Lower B", "Upper B"][i] ?? `Day ${i + 1}`, focus: "", primary: ["Competition Squat"], notes: "" })),
    frequency_targets: [{ target: "Squat", per_week: 2 }],
    volume_targets: [],
    intensity: "RPE 7–8 main, 8–9 accessories",
    exercise_plan: { retain: [{ exercise_id: "e-csq", name: "Competition Squat", why: "" }], replace: [], add: [] },
    decisions: [{ area: "squat", observation: "Competition Squat progressed over the block", evidence: ["Competition Squat"], change: "Keep squat once a week at 5–8 reps", benefit: "Keeps what worked", monitor: "Top set load at RPE 8", basis: "fact", confidence: "high" }],
    coach_requirements: [],
    conflicts: [],
    data_limits: [],
    monitor: ["Session length"],
    ...over,
  });

const e = (id: string, name: string, extra: any = {}) => ({ exercise_id: id, exercise_name: name, role: null, station: null, superset: null, sets: 3, reps: "8-10", rpe: "8", rest_seconds: 90, tempo: null, progression: "Reps to the top of the range, then +2.5 kg", substitutions: [], notes: null, weeks: [{ week: 4, sets: 2, rpe: "6" }], ...extra });
const blockJson = (days = 4, extra: any = {}) =>
  JSON.stringify({
    name: "Strength + hypertrophy",
    objective: "Progress the main lifts; accessories by double progression",
    weeks: 4,
    week_phases: [{ week: 4, phase: "Deload" }],
    deload_rule: "Week 4: fewer sets, RPE 6",
    progression_rules: ["Double progression"],
    days: [
      { day: 1, title: "Lower A", exercises: [e("e-csq", "Competition Squat", { role: "Primary Squat", reps: "5-8", rest_seconds: 150 }), e("e-bss", "Dumbbell Bulgarian Split Squat", { reps: "8-12 each leg" }), e("e-hcurl", "Bench Hamstring Curl Attachment"), ...(extra.lowerA ?? [])] },
      { day: 2, title: "Upper A", exercises: [e("e-idb", "Incline Bench Press - Dumbbell"), e("e-pull", "Wide-Grip Lat Pulldown"), e("e-row", "Cable Seated On Floor Row")] },
      { day: 3, title: "Lower B", exercises: [e("e-rdl", "Romanian Deadlift"), e("e-lbs", "Landmine Belt Squat"), e("e-lext", "Bench Leg Extension Attachment")] },
      { day: 4, title: "Upper B", exercises: [e("e-bbb", "Barbell Bench Press", { role: "Primary Bench", reps: "5-8", rest_seconds: 150 }), e("e-bor", "Bent-Over Barbell Row"), e("e-lat", "Lateral Raises Dumbbell")] },
    ].slice(0, days),
  });

async function runToEnd(db: any, max = 20) {
  const { runIntelJob } = await import("@/lib/program-intel/jobs.server");
  let r: any = null;
  for (let i = 0; i < max; i++) {
    r = await runIntelJob(db, "job-1");
    if (r.status !== "pending") break;
  }
  return r;
}

describe("Generate Next Program pipeline (background, service role, one stage per request)", () => {
  beforeEach(async () => {
    // the wall clock can be in a quarter-hour rush, when the worker doesn't pick runs up
    const { workerGuards } = await import("@/lib/program-intel/jobs.server");
    workerGuards.quarterRush = false;
    replies.length = 0;
    calls.length = 0;
    background.clear();
    bg.submitted = 0;
    bg.stillThinking = 0;
  });

  it("fast path: context → strategy → block → audit → hidden draft, with a snapshot and every model call logged", async () => {
    replies.push("```json\n" + strategyJson(recommended) + "\n```", blockJson());
    const db = memoryDb(seed(rec, job()));
    const r = await runToEnd(db);
    expect(r.error ?? null).toBeNull();
    const j = db.tables.program_intel_jobs[0];
    expect(j.status).toBe("ready");
    expect(j.stage).toBe("done");
    expect(j.progress.stages.map((s: any) => [s.key, s.status])).toEqual([["context", "done"], ["strategy", "done"], ["construct:0", "done"], ["audit", "done"], ["review", "done"], ["save", "done"]]);
    // the coaching brain writes the strategy from the whole history; building reads the compact brief
    // the strategy and the review on the top tier, the block built by the building model
    expect(calls.map((c) => c.model)).toEqual(["openai:gpt-6-astra", "openai:gpt-5.5", "openai:gpt-6-astra"]);
    // the coaching review read the built program with the measured facts, after the automatic checks
    expect(calls[2].system).toContain("reviewing a");
    expect(calls[2].prompt).toContain("## The program to review (4 weeks, 4 days");
    expect(j.result.review).toMatchObject({ verdict: "sound", issues: [] });
    expect(calls[0].prompt.length).toBeGreaterThan(70_000);
    expect(calls[1].prompt).not.toContain("## Previous program: full log, set by set");
    expect(calls[1].prompt).toContain("How it was laid out (its first full week, as written)");
    expect(calls[0].prompt).toContain("Write the programming strategy for the next 4-week, 4-day program.");
    expect(calls[0].prompt).toContain("## Previous program: full log, set by set");
    expect(calls[1].prompt).toContain("## The approved strategy");
    expect(calls[1].prompt).toContain("Station 2 — High cable");
    // the library catalog the builder saw only holds what their equipment allows
    expect(calls[1].prompt).not.toMatch(/\| Leg Press \|/);
    expect(db.tables.program_intel_job_calls.map((c: any) => [c.stage, c.ok])).toEqual([["strategy", true], ["construct:0", true], ["review", true]]);
    expect(db.tables.program_intel_job_calls[0].input_tokens).toBe(1000);
    // the snapshot: what the run used
    expect(j.context.data_hash).toBe(intel.dataHash);
    expect(j.context.records_changed).toBe(false);
    expect(j.context.brief.sections.map((s: any) => s.key)).toContain("log");
    expect(j.context.sources.previous_program).toBe("Home Gym 4-Day Strength + Hypertrophy");
    expect(j.context.model.routes.strategy).toMatchObject({ models: ["openai:gpt-6-astra", "openai:gpt-5.5"], effort: "high", strongOnly: true });
    expect(j.context.brief.sections.map((s: any) => s.key)).toContain("timeline");
    expect(j.result.calls).toEqual({});
    // the draft: hidden, undated, every week written from its own prescription
    const draft = db.tables.pl_blocks.find((b: any) => b.id === j.block_id);
    expect(draft).toMatchObject({ client_visible: false, status: "Draft", start_date: null, end_date: null, created_by: "coach-1" });
    const weeks = db.tables.pl_weeks.filter((w: any) => w.block_id === draft.id);
    expect(weeks.map((w: any) => [w.week_index, w.phase])).toEqual([[1, null], [2, null], [3, null], [4, "Deload"]]);
    const days = db.tables.pl_days.filter((d: any) => weeks.some((w: any) => w.id === d.week_id));
    expect(days).toHaveLength(16);
    const squat = db.tables.pl_exercise_rows.filter((x: any) => x.exercise_id === "e-csq" && days.some((d: any) => d.id === x.day_id));
    expect(squat.map((x: any) => [x.sets, x.rpe])).toEqual([[3, "8"], [3, "8"], [3, "8"], [2, "6"]]);
    expect(squat[0].notes).toContain("Progress: Reps to the top of the range");
    // scorecard stored, decisions as proposed hypotheses, the original program untouched, nothing created in the library
    expect(j.result.audit.scorecard).toHaveLength(15);
    expect(j.result.audit.scorecard.find((x: any) => x.criterion === "equipment").status).toBe("passed");
    expect(j.result.strategySource).toBe("auto");
    expect(db.tables.program_intel_observations).toEqual([expect.objectContaining({ kind: "decision", status: "proposed", source: "ai", confidence: "hypothesis", block_id: draft.id })]);
    expect(db.tables.pl_blocks.filter((b: any) => b.client_visible !== false)).toHaveLength(3);
    expect(db.tables.exercises).toHaveLength(rec.exercises.length);
  });

  it("adapts a stopped internal continuation into a hidden reviewed draft without calling a model", async () => {
    const setup: GenerationSetup = { ...recommended, daysPerWeek: 3, trainingDays: [], sessionMinutes: 90, maxSessionMinutes: 90, cardio: null };
    const db = memoryDb(seed(rec, job({ options: { setup, edited: ["frequency"], engine: "history" }, status: "pending", stage: "context" })));
    const result = await runToEnd(db);
    expect(result.error ?? null).toBeNull();
    expect(result.status).toBe("ready");
    const saved = db.tables.program_intel_jobs[0];
    expect(saved.result.adaptedProgram).toBe(true);
    expect(saved.result.audit.overall).toBe("failed");
    expect(saved.result.program.blocks.every((b: any) => b.days.length === 3)).toBe(true);
    expect(db.tables.pl_blocks.filter((b: any) => saved.result.blockIds.includes(b.id)).every((b: any) => b.client_visible === false)).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("review the strategy first: a strategy run stops with the strategy and builds nothing", async () => {
    replies.push(strategyJson(recommended));
    const db = memoryDb(seed(rec, job({ kind: "strategy" })));
    const r = await runToEnd(db);
    expect(r.status).toBe("ready");
    const j = db.tables.program_intel_jobs[0];
    expect(j.result.strategy.decisions).toHaveLength(1);
    expect(db.tables.pl_blocks).toHaveLength(3);
    expect(j.progress.stages.map((s: any) => s.key)).toEqual(["context", "strategy"]);
  });

  it("an approved strategy is used as the coach left it (no strategy call)", async () => {
    replies.push(blockJson());
    const approved = JSON.parse(strategyJson(recommended, { decisions: [{ area: "bench", observation: "o", evidence: [], change: "Coach's own wording", benefit: "", monitor: "", basis: "hypothesis", confidence: "medium" }] }));
    const db = memoryDb(seed(rec, job({ options: { setup: recommended, edited: [], strategy: approved, strategyJobId: "s-1" } })));
    const r = await runToEnd(db);
    expect(r.status).toBe("ready");
    expect(calls).toHaveLength(2);
    expect(calls[0].prompt).toContain("Coach's own wording");
    const j = db.tables.program_intel_jobs[0];
    expect(j.result.strategySource).toBe("coach");
    expect(j.progress.stages.find((s: any) => s.key === "strategy").status).toBe("skipped");
  });

  it("the audit's repairable failures go back for a targeted repair; the reliable parts stay", async () => {
    // block 1 puts a leg press (not in their home gym) on Lower A
    replies.push(strategyJson(recommended), blockJson(4, { lowerA: [e("e-legpress", "Leg Press")] }), blockJson());
    const db = memoryDb(seed(rec, job()));
    const r = await runToEnd(db);
    expect(r.status).toBe("ready");
    const j = db.tables.program_intel_jobs[0];
    expect(j.result.repairs).toHaveLength(1);
    expect(j.result.repairs[0].issues.join(" ")).toMatch(/Leg Press needs/);
    expect(calls[2].prompt).toContain("Fix ONLY these problems");
    expect(db.tables.program_intel_job_calls.map((c: any) => c.stage)).toEqual(["strategy", "construct:0", "repair:block 1:1", "review"]);
    expect(j.result.audit.scorecard.find((x: any) => x.criterion === "equipment").status).toBe("passed");
    expect(JSON.stringify(j.result.program)).not.toContain("Leg Press\"");
  });

  it("a failed stage stops cleanly and Try again resumes at that stage (finished stages aren't redone)", async () => {
    replies.push(strategyJson(recommended), "not json", "still not json");
    const db = memoryDb(seed(rec, job()));
    const r = await runToEnd(db);
    expect(r.status).toBe("error");
    const j = db.tables.program_intel_jobs[0];
    expect(j.stage).toBe("construct:0");
    expect(j.progress.stages.find((s: any) => s.key === "construct:0").status).toBe("error");
    expect(j.progress.stages.find((s: any) => s.key === "strategy").status).toBe("done");
    expect(db.tables.pl_blocks.filter((b: any) => b.status === "Draft")).toHaveLength(0);
    // retry
    Object.assign(j, { status: "pending", attempts: 0 });
    calls.length = 0;
    replies.push(blockJson());
    const r2 = await runToEnd(db);
    expect(r2.status).toBe("ready");
    expect(calls).toHaveLength(2);
    expect(calls[0].prompt).toContain("## Build block 1 of 1");
  });

  it("4 → 3 days: the setup reaches the AI; a strategy that ignores it is sent back with the problem named", async () => {
    const three: GenerationSetup = { ...recommended, daysPerWeek: 3, trainingDays: [] };
    replies.push(strategyJson(recommended), strategyJson(three), blockJson(3));
    const db = memoryDb(seed(rec, job({ options: { setup: three, edited: ["daysPerWeek"] } })));
    const r = await runToEnd(db);
    expect(r.status).toBe("ready");
    expect(calls[0].prompt).toContain("Write the programming strategy for the next 4-week, 3-day program.");
    expect(calls[0].prompt).toContain("Days per week: the coach changed it");
    expect(calls[0].prompt).toContain("4 → 3 days");
    expect(calls[1].prompt).toContain("structure.days_per_week is 4; the coach's setup is 3 days.");
    const j = db.tables.program_intel_jobs[0];
    expect(j.context.redistribution.toDays).toBe(3);
    const days = db.tables.pl_days.filter((d: any) => db.tables.pl_weeks.some((w: any) => w.id === d.week_id && w.block_id === j.block_id));
    expect(days).toHaveLength(12);
  });

  it("blocking conflicts stop the run before any AI call", async () => {
    const bad: GenerationSetup = { ...recommended, required: [{ id: "e-csq", name: "Competition Squat" }], excluded: [{ id: "e-csq", name: "Competition Squat" }] };
    const db = memoryDb(seed(rec, job({ options: { setup: bad, edited: ["required", "excluded"] } })));
    const r = await runToEnd(db);
    expect(r.status).toBe("error");
    expect(db.tables.program_intel_jobs[0].error).toMatch(/Resolve before generating: Competition Squat is both required and excluded/);
    expect(calls).toHaveLength(0);
  });

  it("the coaching review's genuine problem goes to a targeted repair of that block; a 'consider' stays on the scorecard for you", async () => {
    const review = JSON.stringify({
      verdict: "needs_fixes",
      summary: "Solid layout; Lower A stacks too much knee-dominant work after a heavy squat for someone with knee pain.",
      issues: [
        { block: 1, area: "individual", severity: "must_fix", problem: "Bulgarian split squats right after the heavy squat on Lower A aggravate the knee they reported.", fix: "Swap them for a hamstring-dominant hinge on Lower A." },
        { block: 1, area: "progression", severity: "consider", problem: "Accessories could progress a rep a week instead of by range.", fix: "Optional." },
      ],
    });
    replies.push(strategyJson(recommended), blockJson(), review, blockJson());
    const db = memoryDb(seed(rec, job()));
    const r = await runToEnd(db);
    expect(r.status).toBe("ready");
    const j = db.tables.program_intel_jobs[0];
    expect(db.tables.program_intel_job_calls.map((c: any) => c.stage)).toEqual(["strategy", "construct:0", "review", "repair:block 1:1"]);
    expect(calls[3].prompt).toContain("Fix ONLY these problems");
    expect(calls[3].prompt).toContain("Coaching review (individual): Bulgarian split squats right after the heavy squat");
    expect(j.result.review.repaired).toEqual([0]);
    const reasons = j.result.audit.scorecard.flatMap((x: any) => x.reasons);
    expect(reasons).toContain("Fixed after the coaching review: Bulgarian split squats right after the heavy squat on Lower A aggravate the knee they reported.");
    expect(j.result.audit.scorecard.find((x: any) => x.criterion === "progression").status).toBe("review");
    // reviewed once: no second review after the repair
    expect(db.tables.program_intel_job_calls.filter((c: any) => c.stage === "review")).toHaveLength(1);
  });

  it("the strategy falls back only to another top-tier model, and both tries are logged", async () => {
    const small = sparse();
    const smallSetup = buildGeneratorIntel(small).recommendation.setup;
    replies.push(new Error("model not available"), strategyJson(smallSetup));
    const db = memoryDb(seed(small, job({ kind: "strategy", brain: smallSetup.brain, options: { setup: smallSetup, edited: [] } })));
    const r = await runToEnd(db);
    expect(r.error ?? null).toBeNull();
    expect(r.status).toBe("ready");
    expect(calls.map((c) => c.model)).toEqual(["openai:gpt-6-astra", "openai:gpt-5.5"]);
    expect(db.tables.program_intel_job_calls.map((c: any) => [c.model, c.ok])).toEqual([["openai:gpt-6-astra", false], ["openai:gpt-5.5", true]]);
  });

  it("a coaching decision is never handed to a weaker model: when the top tier is down it stops and says so", async () => {
    const small = sparse();
    const smallSetup = buildGeneratorIntel(small).recommendation.setup;
    replies.push(new Error("down"), new Error("down too"));
    const db = memoryDb(seed(small, job({ kind: "strategy", brain: smallSetup.brain, options: { setup: smallSetup, edited: [] } })));
    const r = await runToEnd(db);
    expect(r.status).toBe("error");
    expect(db.tables.program_intel_jobs[0].error).toMatch(/Coaching decisions aren't handed to a weaker model/);
    expect(calls.map((c) => c.model)).not.toContain("gateway:google/gemini-3-flash-preview");
  });

  it("a long think: the job waits and the next request resumes the same background call (never submitted twice)", async () => {
    const { pollConfig } = await import("@/lib/program-intel/pipeline.server");
    const before = { ...pollConfig };
    Object.assign(pollConfig, { every: 0, ms: 0 });
    try {
      replies.push(strategyJson(recommended));
      bg.stillThinking = 2;
      const db = memoryDb(seed(rec, job({ kind: "strategy" })));
      const { runIntelJob } = await import("@/lib/program-intel/jobs.server");
      const statuses: string[] = [];
      for (let i = 0; i < 8; i++) {
        const x = await runIntelJob(db, "job-1");
        statuses.push(x.status);
        if (x.status !== "pending") break;
      }
      expect(statuses.at(-1)).toBe("ready");
      expect(statuses.filter((x) => x === "pending").length).toBeGreaterThanOrEqual(2);
      expect(bg.submitted).toBe(1);
      const j = db.tables.program_intel_jobs[0];
      expect(j.status).toBe("ready");
      expect(j.attempts).toBeLessThan(3);
      expect(j.result.strategy.decisions).toHaveLength(1);
    } finally {
      Object.assign(pollConfig, before);
      bg.stillThinking = 0;
    }
  });

  it("a request the host cut off: a model stage is picked up after 2 min, a code stage not before 5", async () => {
    const { runIntelJob } = await import("@/lib/program-intel/jobs.server");
    const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    const stuck = memoryDb(seed(rec, job({ kind: "strategy", status: "running", stage: "strategy", attempts: 1, updated_at: ago(2.5), progress: { stages: [], current: "strategy" }, result: {} })));
    replies.push(strategyJson(recommended));
    // its context was never written in this fixture: the stage reads what's there; what matters is it was claimed
    await runIntelJob(stuck, "job-1");
    expect(stuck.tables.program_intel_jobs[0].attempts).toBe(2);
    const reading = memoryDb(seed(rec, job({ kind: "generate", status: "running", stage: "context", attempts: 1, updated_at: ago(2.5) })));
    expect((await runIntelJob(reading, "job-1")).status).toBe("idle");
    expect(reading.tables.program_intel_jobs[0].attempts).toBe(1);
  });

  it("a run cut off on every attempt stops with Try again, never spinning forever", async () => {
    const { runIntelJob } = await import("@/lib/program-intel/jobs.server");
    const db = memoryDb(seed(rec, job({ kind: "strategy", status: "running", stage: "strategy", attempts: 3, updated_at: new Date(Date.now() - 3 * 60_000).toISOString(), progress: { stages: [{ key: "strategy", label: "Programming strategy", status: "running" }], current: "strategy" }, result: { pending: { strategy: { id: "resp-x", model: "openai:gpt-6-astra", at: Date.now() - 5 * 60_000 } } } })));
    expect((await runIntelJob(db, null)).status).toBe("idle");
    const j = db.tables.program_intel_jobs[0];
    expect(j.status).toBe("error");
    expect(j.error).toMatch(/kept getting cut off/);
    expect(j.progress.stages[0].status).toBe("error");
    expect(j.result.pending).toEqual({});
  });

  it("a run discarded while a request holds it stays discarded", async () => {
    const { pollConfig } = await import("@/lib/program-intel/pipeline.server");
    const before = { ...pollConfig };
    Object.assign(pollConfig, { every: 0, ms: 0 });
    try {
      replies.push(strategyJson(recommended));
      bg.stillThinking = 50;
      const db = memoryDb(seed(rec, job({ kind: "strategy" })));
      const { runIntelJob } = await import("@/lib/program-intel/jobs.server");
      // context, then the strategy is submitted and still thinking
      for (let i = 0; i < 3; i++) await runIntelJob(db, "job-1");
      const j = db.tables.program_intel_jobs[0];
      expect(j.stage).toBe("strategy");
      // the coach discards it, then a request that was already holding it hands back
      j.status = "discarded";
      const r = await runIntelJob(db, "job-1");
      expect(r.status).toBe("idle");
      expect(j.status).toBe("discarded");
    } finally {
      Object.assign(pollConfig, before);
      bg.stillThinking = 0;
    }
  });

  it("a block that misses the strategy's own frequency target goes back for repair", async () => {
    const strat = JSON.parse(strategyJson(recommended, { frequency_targets: [{ target: "Bench", per_week: 2 }] }));
    // first build has bench once (Upper B only); the repair adds the incline press back as bench work on Upper A
    const once = JSON.parse(blockJson());
    once.days[1].exercises = once.days[1].exercises.filter((x: any) => x.exercise_id !== "e-idb");
    replies.push(JSON.stringify(strat), JSON.stringify(once), blockJson());
    const db = memoryDb(seed(rec, job()));
    const r = await runToEnd(db);
    expect(r.status).toBe("ready");
    const j = db.tables.program_intel_jobs[0];
    expect(j.result.repairs[0].issues.join(" ")).toMatch(/Bench: 1×\/week in block 1; the strategy targets 2×/);
    expect(j.result.audit.scorecard.find((x: any) => x.criterion === "frequency").status).toBe("passed");
  });

  it("refuses when the coach who asked no longer coaches the client", async () => {
    const db = memoryDb(seed(rec, job()), { canCoach: false });
    const r = await runToEnd(db);
    expect(r.status).toBe("error");
    expect(db.tables.program_intel_jobs[0].error).toContain("no longer coaches");
    expect(db.tables.pl_blocks).toHaveLength(3);
  });

  it("leaves nothing behind if writing the draft fails part-way", async () => {
    replies.push(strategyJson(recommended), blockJson());
    const db = memoryDb(seed(rec, job()), { failRowsInsert: true });
    const r = await runToEnd(db);
    expect(r.status).toBe("error");
    expect(db.tables.pl_blocks).toHaveLength(3);
    expect(db.tables.program_intel_jobs[0].stage).toBe("save");
  });

  it("privacy-safe runs send no name, notes or check-ins", async () => {
    replies.push(strategyJson(recommended));
    const named = homeGym();
    named.client.full_name = "Marcus Example";
    const db = memoryDb(seed(named, job({ kind: "strategy", privacy_safe: true })));
    await runToEnd(db);
    expect(calls[0].prompt).not.toContain("Marcus");
    expect(calls[0].prompt).toContain("Name: Athlete");
  });

  it("interpret: proposals stored as hypotheses waiting for review, with their evidence", async () => {
    replies.push(JSON.stringify({ observations: [{ statement: "Squat may respond to 2x frequency", category: "squat", evidence: ["B1·W2 squat e1RM"] }], questions: ["Sleep?"] }));
    const db = memoryDb(seed(rec, job({ kind: "interpret", scope: { kind: "program" } })));
    const r = await runToEnd(db);
    expect(r.status).toBe("ready");
    expect(db.tables.program_intel_observations).toEqual([expect.objectContaining({ kind: "observation", status: "proposed", source: "ai", confidence: "hypothesis", evidence: ["B1·W2 squat e1RM"] })]);
  });

  it("a job already running elsewhere (and fresh) isn't taken twice", async () => {
    const db = memoryDb(seed(rec, job({ status: "running", updated_at: new Date().toISOString() })));
    const { runIntelJob } = await import("@/lib/program-intel/jobs.server");
    expect(await runIntelJob(db, "job-1")).toEqual({ status: "idle" });
  });
});
