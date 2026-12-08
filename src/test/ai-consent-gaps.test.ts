/**
 * Nov 25 2026: the AI paths merged after the consent check (Support Cleo, Autopilot Re-create) and every other
 * server path that sends a person's data to a model ask first (src/lib/ai-consent). Refused, or unreadable:
 * no model is called.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ asked: 0, allowUser: true, allowClient: true, offline: false }));
vi.mock("@/lib/ai/model-client.server", () => ({
  callModelNow: async (_model: string, request: { scope: import("@/lib/ai-consent/execution.server").AiScope; tag?: string }) => {
    const { requireAiTransfer } = await import("@/lib/ai-consent/execution.server");
    await requireAiTransfer(request.scope);
    h.asked++;
    if (h.offline) throw new Error("503 service unavailable");
    const text = request.tag === "checkin_recreate" ? "Cutting back to one change sounds good. What will you start with on Monday?"
      : JSON.stringify({ answer: "Open Settings.", escalate: false, confident: true, category: "unsure", summary: "", tried: "", next_action: "" });
    return { text, model: "m", usage: { input: 1, output: 1 } };
  },
}));
vi.mock("@/lib/coach-voice.functions", () => ({ voicePromptForClient: async () => "", loadCoachVoice: async () => undefined }));
vi.mock("@/lib/push/app-events.server", () => ({ notifyAppEvent: async () => undefined }));
vi.mock("@/lib/ai-consent/consent.server", () => {
  class AiConsentError extends Error {
    readonly aiConsent = true;
  }
  return {
    AiConsentError,
    userAllowsAi: async () => h.allowUser,
    clientAllowsAi: async () => ({ ok: h.allowClient, name: "Sam" }),
    requireOwnAiConsent: async () => {
      if (!h.allowUser) throw new AiConsentError("no");
    },
    requireClientAiConsent: async () => {
      if (!h.allowClient) throw new AiConsentError("no");
    },
  };
});

import { runCleoSupportTurn } from "@/lib/support-cleo/cleo-support.server";
import { recreateReply } from "@/lib/autopilot/reply.server";
import { recapCheckin } from "@/lib/messenger-checkins.functions";

type Row = Record<string, any>;
/** A tiny in-memory database: select/eq/neq/order/limit/insert/update on named tables. */
function fakeDb(tables: Record<string, Row[]>) {
  const log: Array<{ table: string; op: string; row: Row }> = [];
  const from = (table: string) => {
    let rows = tables[table] ?? (tables[table] = []);
    let op = "select";
    let patch: Row = {};
    const filters: Array<(r: Row) => boolean> = [];
    const run = () => {
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "update") for (const r of hit) (Object.assign(r, patch), log.push({ table, op, row: patch }));
      return hit;
    };
    const b: any = {
      select: () => b,
      order: () => b,
      limit: () => b,
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
      neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), b),
      gte: (k: string, v: any) => (filters.push((r) => r[k] != null && r[k] >= v), b),
      lte: (k: string, v: any) => (filters.push((r) => r[k] != null && r[k] <= v), b),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), b),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), b),
      not: (k: string, operator: string, v: unknown) => (filters.push((r) => operator === "is" ? (r[k] ?? null) !== v : r[k] !== v), b),
      update: (p: Row) => ((op = "update"), (patch = p), b),
      upsert: async (row: Row) => { log.push({ table, op: "upsert", row }); return { error: null }; },
      insert: (r: Row) => {
        rows.push(r);
        log.push({ table, op: "insert", row: r });
        return { select: () => ({ single: async () => ({ data: r, error: null }) }), then: (f: any) => f({ error: null }) };
      },
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      single: async () => ({ data: run()[0] ?? null, error: null }),
      then: (f: any, g: any) => Promise.resolve({ data: run(), error: null }).then(f, g),
    };
    return b;
  };
  return { from, tables, log };
}

beforeEach(() => {
  h.asked = 0;
  h.allowUser = true;
  h.allowClient = true;
  h.offline = false;
});

describe("Support Cleo asks before the model reads a member's message", () => {
  const db = () =>
    fakeDb({
      member_support_threads: [{ id: "t1", member_id: "m1", client_id: null, handler: "cleo", status: "open", cleo_turns: 0, unread_for_team: 0 }],
      member_support_messages: [{ thread_id: "t1", sender_role: "member", body: "How do I change units?", created_at: "2026-11-25T10:00:00Z" }],
      app_members: [{ id: "m1", user_id: "u1" }],
    });

  it("no consent: no AI call, the chat goes to the team with a plain note the member can read", async () => {
    h.allowUser = false;
    const d = db();
    const r = await runCleoSupportTurn(d, "t1", "u1");
    expect(r.outcome).toBe("escalated");
    expect(h.asked).toBe(0);
    expect(d.tables.member_support_threads[0]).toMatchObject({ handler: "human" });
    expect(d.tables.member_support_threads[0].escalation.category).toBe("no_ai_consent");
    const note = d.tables.member_support_messages.at(-1)!;
    expect(note.body).toMatch(/a person on the JF Effect team will answer this/);
  });

  it("no login to ask about (no actor, no member login): fails closed the same way", async () => {
    const d = db();
    d.tables.app_members[0].user_id = null;
    const r = await runCleoSupportTurn(d, "t1", null);
    expect(r.outcome).toBe("escalated");
    expect(h.asked).toBe(0);
  });

  it("with consent Cleo answers as before", async () => {
    const d = db();
    const r = await runCleoSupportTurn(d, "t1", "u1");
    expect(r.outcome).toBe("answered");
    expect(h.asked).toBe(1);
  });
});

describe("Autopilot Re-create asks before the model reads the client's answers", () => {
  const db = () =>
    fakeDb({
      messenger_checkins: [{ id: "c1", client_id: "cl1", task_type: "weekly", status: "completed", answers: { help: "Meal prep on Sunday", next_week_goal: "Pack a lunch for Monday" }, ai_analysis: { suggested_response: "Good week." } }],
      autopilot_decisions: [],
    });

  it.each(["declined", "unanswered", "withdrawn"])("regenerates a historical reply when permission is %s", async () => {
    h.allowClient = false;
    const d = db();
    const out = await recreateReply(d, { checkinId: "c1", style: "direct", userId: "coach" });
    expect(out.body).toContain("Meal prep on Sunday");
    expect(out.body).not.toBe("Good week.");
    expect(h.asked).toBe(0);
    expect(d.tables.messenger_checkins[0].ai_error).toBeNull();
    expect(d.log.every((l) => ["messenger_checkins", "autopilot_reply_versions"].includes(l.table))).toBe(true);
  });

  it("uses the internal draft during a provider outage and keeps the history", async () => {
    h.offline = true;
    const d = db();
    const first = await recreateReply(d, { checkinId: "c1", style: "redo", userId: "coach" });
    expect(h.asked).toBeGreaterThan(0);
    expect(first.body).toContain("Meal prep on Sunday");
    expect(first.version).toMatchObject({ model: null, style: "redo" });
    expect(d.tables.autopilot_reply_versions.some((row) => row.body === "Good week.")).toBe(true);
  });

  it("uses the external route when permitted", async () => {
    const out = await recreateReply(db(), { checkinId: "c1", style: "redo", userId: "coach" });
    expect(out.body).toContain("Monday");
    expect(h.asked).toBe(1);
    expect(out.version).toMatchObject({ model: "m" });
  });
});

describe("weekly check-in redo uses the original scheduled week", () => {
  function historicalDb(missed = false) {
    const dates = ["2024-02-05", "2024-02-06", "2024-02-08"];
    return fakeDb({
      messenger_checkins: [{
        id: "c1", client_id: "cl1", task_type: "weekly_checkin", status: "completed",
        created_at: "2024-02-09T12:00:00Z", submitted_at: "2024-02-11T12:00:00Z", occurrence_id: "occ1",
        ai_status: "ready", answers: { help: "Meal prep on Sunday" },
        ai_analysis: { suggested_response: "Only one workout logged." },
        context_snapshot: { completed_workouts_this_checkin_period: 1 },
      }],
      clients: [{ id: "cl1", user_id: "u1", timezone: "America/Winnipeg" }],
      client_task_occurrences: [{ id: "occ1", client_id: "cl1", due_local_date: "2024-02-11", client_tz: "America/Winnipeg" }],
      pl_scheduled_workouts: [
        ...dates.map((date, i) => ({ id: `sw${i}`, client_id: "cl1", source_day_id: `d${i}`, scheduled_date: date })),
        { id: "next", client_id: "cl1", source_day_id: "next-day", scheduled_date: "2024-02-12" },
      ],
      pl_days: [
        ...dates.map((date, i) => ({ id: `d${i}`, scheduled_date: date })),
        { id: "extra-day", scheduled_date: "2024-02-07" },
      ],
      pl_day_completions: [
        ...dates.map((date, i) => ({ id: `c${i}`, client_id: "cl1", day_id: `d${i}`, scheduled_workout_id: `sw${i}`, completed_at: missed && i === 2 ? null : i === 2 ? "2024-03-02T12:00:00Z" : `${date}T19:00:00Z` })),
        { id: "dup", client_id: "cl1", day_id: "d0", scheduled_workout_id: null, completed_at: "2024-02-05T21:00:00Z" },
        { id: "extra", client_id: "cl1", day_id: "extra-day", scheduled_workout_id: null, completed_at: "2024-02-07T21:00:00Z" },
        { id: "future", client_id: "cl1", day_id: "next-day", scheduled_workout_id: "next", completed_at: "2024-02-12T19:00:00Z" },
      ],
      progress_bodyweight: [
        { user_id: "u1", logged_date: "2024-02-09", weight_value: 70, weight_unit: "kg" },
        { user_id: "u1", logged_date: "2024-02-12", weight_value: 90, weight_unit: "kg" },
      ],
    });
  }

  it("refreshes corrected and late-linked completions, dedupes, excludes the next week and saves the new draft", async () => {
    const d = historicalDb();
    const out = await recreateReply(d, { checkinId: "c1", style: "redo", userId: "coach" });
    expect(out.body).toContain("all your training days");
    expect(d.tables.messenger_checkins[0].ai_analysis.suggested_response).toBe(out.body);
    expect(d.tables.messenger_checkins[0].context_snapshot).toMatchObject({
      checkin_period_start: "2024-02-05", checkin_period_end: "2024-02-11",
      planned_workouts_this_checkin_period: 3, completed_workouts_this_checkin_period: 3,
      additional_completed_workouts_this_checkin_period: 1, bodyweight_latest: { value: 70 },
    });
  });

  it("does not let an extra workout or an unfinished session cover a missed planned day", async () => {
    const d = historicalDb(true);
    const out = await recreateReply(d, { checkinId: "c1", style: "redo", userId: "coach" });
    expect(out.body).not.toContain("all your training days");
    expect(d.tables.messenger_checkins[0].context_snapshot).toMatchObject({
      planned_workouts_this_checkin_period: 3, completed_workouts_this_checkin_period: 2,
      additional_completed_workouts_this_checkin_period: 1,
    });
  });
});

describe("in-app reply refresh", () => {
  it("rotates a note-only weekly check-in from a work audit and upcoming meet without external permission", async () => {
    h.allowClient = false;
    const original = "you mentioned “Busy work week with an audit, but looking forward to planning my next meet in April”. what would help most with that going into next week?";
    const row = {
      id: "c1", client_id: "cl1", task_type: "weekly_checkin", status: "completed",
      ai_status: "ready", ai_error: null, reviewed_at: null,
      answers: { weekly_note: "Busy work week with an audit, but looking forward to planning my next meet in April.", training_rating: 3, recovery_flags: ["Training"], recovery_rating: "Normal", week_rating: 1 },
      ai_analysis: { source: "in_app", suggested_response: original, wins: [], goals: [], red_flags: [] },
    };
    const d = fakeDb({ messenger_checkins: [row] });
    const first = await recreateReply(d, { checkinId: "c1", style: "redo", userId: "coach" });
    const second = await recreateReply(d, { checkinId: "c1", style: "redo", userId: "coach" });
    const third = await recreateReply(d, { checkinId: "c1", style: "redo", userId: "coach" });
    expect(new Set([original, first.body, second.body, third.body]).size).toBe(4);
    for (const body of [first.body, second.body, third.body]) {
      expect(body).toMatch(/work/);
      expect(body).toMatch(/meet/);
      expect(body).not.toContain(original);
    }
    expect(row.ai_analysis.suggested_response).toBe(third.body);
    expect(row.reviewed_at).toBeNull();
    expect(h.asked).toBe(0);
    expect(d.log.every((l) => ["messenger_checkins", "autopilot_reply_versions"].includes(l.table))).toBe(true);
  });

  it("rotates recovery-only check-ins instead of silently returning the same draft", async () => {
    h.allowClient = false;
    const row = {
      id: "c1", client_id: "cl1", task_type: "weekly_checkin", status: "completed",
      ai_analysis: { source: "in_app", suggested_response: "Where are you feeling the recovery issues most, in your sessions or outside the gym?" },
      answers: { recovery_rating: "Struggling" },
    };
    const d = fakeDb({ messenger_checkins: [row] });
    const first = await recreateReply(d, { checkinId: "c1", style: "redo", userId: "coach" });
    const second = await recreateReply(d, { checkinId: "c1", style: "redo", userId: "coach" });
    expect(first.body).not.toBe(second.body);
    expect(h.asked).toBe(0);
  });
  it("persists a ready recap and different draft for a historical consent failure", async () => {
    h.allowClient = false;
    const row = {
      id: "c1", client_id: "cl1", task_type: "weekly_checkin", status: "completed",
      ai_status: "failed", ai_error: "Client hasn't allowed their data to be sent to AI services",
      ai_analysis: null, answers: { win: "Hit every set on bench", next_week_goal: "Hold my squat volume" },
    };
    const d = fakeDb({ messenger_checkins: [row] });
    const next = await recreateReply(d, { checkinId: "c1", style: "redo", userId: "coach" });
    const history = d.tables.autopilot_reply_versions;
    expect(history[0].body).toContain("Hit every set on bench");
    expect(next.body).not.toBe(history[0].body);
    expect(row).toMatchObject({
      ai_status: "ready", ai_error: null,
      ai_analysis: { source: "in_app", suggested_response: next.body, wins: ["Hit every set on bench"] },
    });
    expect(h.asked).toBe(0);
  });

  it("writes distinct, grounded private drafts without model access or review changes", async () => {
    h.allowClient = false;
    const original = { source: "in_app", wins: ["Improved sleep"], goals: [], red_flags: [], suggested_response: "Thanks for checking in." };
    const row = { id: "c1", client_id: "cl1", status: "completed", answers: { win: "Improved sleep", training_rating: 5, nutrition_rating: 4 }, ai_analysis: original, reviewed_at: null };
    const d = fakeDb({ messenger_checkins: [row] });
    const first = await recreateReply(d, { checkinId: "c1", style: "redo", userId: "coach" });
    const second = await recreateReply(d, { checkinId: "c1", style: "redo", userId: "coach" });
    expect(first.body).toContain("Improved sleep");
    expect(first.body).not.toBe(original.suggested_response);
    expect(second.body).not.toBe(first.body);
    expect(row.ai_analysis).toMatchObject({ ...original, suggested_response: second.body });
    expect(row.reviewed_at).toBeNull();
    expect(h.asked).toBe(0);
    expect(d.log.every((l) => ["messenger_checkins", "autopilot_reply_versions"].includes(l.table))).toBe(true);
  });
});

describe("check-in recaps work without external AI permission", () => {
  it.each(["pending", "failed"])("writes a private reply starter for a %s recap", async (aiStatus) => {
    h.allowClient = false;
    const checkin = {
      id: "c1",
      client_id: "cl1",
      task_type: "weekly_checkin",
      ai_status: aiStatus,
      ai_error: "Previous error",
      answers: { win: "Finished every workout", recovery_flags: ["Pain / injury"], nutrition_rating: null },
    };
    const d = fakeDb({ messenger_checkins: [checkin] });

    await expect(recapCheckin(d, checkin)).resolves.toEqual({ status: "ready", failure: null });
    expect(d.tables.messenger_checkins[0]).toMatchObject({
      ai_status: "ready",
      ai_error: null,
      ai_analysis: {
        source: "in_app",
        wins: ["Finished every workout"],
        focus: ["Pain / injury"],
        urgency: "high",
        suggested_response: expect.stringMatching(/pain/),
      },
    });
    expect(h.asked).toBe(0);
    expect(d.log.map((e) => e.table)).toContain("messenger_checkins");
  });
});

describe("every server path that sends a person's data to a model asks first", () => {
  const read = (f: string) => readFileSync(f, "utf8");
  const gated = [
    "src/lib/support-cleo/cleo-support.server.ts",
    "src/lib/autopilot/reply.server.ts",
    "src/lib/member-support.functions.ts",
    "src/lib/coaching-leads.server.ts",
    "src/lib/coach-voice.functions.ts",
    "src/lib/client-context/context.functions.ts",
    "src/lib/nutrition-roadmap/roadmap.server.ts",
    "src/lib/competition/worker.server.ts",
    "src/lib/training-roadmap.server.ts",
    "src/lib/coaching-sessions/worker.server.ts",
  ];
  it.each(gated)("%s checks consent", (f) => {
    expect(read(f)).toMatch(/ai-consent\/(consent|execution)\.server|scope: /);
  });
});
