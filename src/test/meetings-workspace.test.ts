import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";

/**
 * Calls & Meetings' workspace and suggestion sweep on an in-memory database:
 * what a coach sees (only their own clients' meetings), how a meeting is
 * filed (upcoming, presentations, needs logging, history), what the coach's
 * answers to a suggestion do, and one sweep end to end.
 */

const h = vi.hoisted(() => ({ db: null as any }));
// Calls & Meetings ships behind CALLS_MEETINGS_RELEASED (off until its schema is in):
// these tests cover the feature as it behaves once it's released.
vi.mock("@/lib/coaching-sessions/release", async (orig) => ({
  ...(await orig<typeof import("@/lib/coaching-sessions/release")>()),
  CALLS_MEETINGS_RELEASED: true,
  requireMeetingRelease: () => {},
  meetingProjection: (columns: string) => columns,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return h.db;
  },
}));

type Row = Record<string, any>;

/* PostgREST `or` the shared fake doesn't read: in, not.in, quoted lists, and(...) groups */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let cur = "";
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && ch === "(") depth++;
    if (!quoted && ch === ")") depth--;
    if (!quoted && ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
const list = (v: string) => splitTop(v.replace(/^\(|\)$/g, "")).map((x) => x.replace(/^"|"$/g, ""));
function orExpr(expr: string): (r: Row) => boolean {
  const parts = splitTop(expr).map((p): ((r: Row) => boolean) => {
    const and = p.match(/^and\((.*)\)$/);
    if (and) {
      const inner = splitTop(and[1]).map((x) => orExpr(x));
      return (r) => inner.every((f) => f(r));
    }
    const [col, op, ...rest] = p.split(".");
    if (op === "not") {
      const [op2, ...v2] = rest;
      const v = v2.join(".");
      if (op2 === "in") return (r) => !list(v).includes(String(r[col]));
      if (op2 === "is") return (r) => (v === "null" ? r[col] != null : String(r[col]) !== v);
      throw new Error(`or: not.${op2}`);
    }
    const v = rest.join(".");
    switch (op) {
      case "eq":
        return (r) => String(r[col]) === v;
      case "neq":
        return (r) => String(r[col]) !== v;
      case "is":
        return (r) => (v === "null" ? r[col] == null : String(r[col]) === v);
      case "in":
        return (r) => list(v).includes(String(r[col]));
      case "lt":
        return (r) => r[col] != null && String(r[col]) < v;
      case "lte":
        return (r) => r[col] != null && String(r[col]) <= v;
      case "gt":
        return (r) => r[col] != null && String(r[col]) > v;
      case "gte":
        return (r) => r[col] != null && String(r[col]) >= v;
      default:
        throw new Error(`or: ${op}`);
    }
  });
  return (r) => parts.some((f) => f(r));
}

class TestDb extends FakeDb {
  roles = new Map<string, Set<string>>();
  coachOf = new Map<string, string>();
  from(t: string) {
    const q: any = super.from(t);
    q.or = (expr: string) => {
      q.filters.push(orExpr(expr));
      return q;
    };
    return q;
  }
  rpcAs(userId: string | null, name: string, args: any = {}) {
    if (name === "has_role") return { data: this.roles.get(args._user_id)?.has(args._role) ?? false, error: null };
    if (name === "current_coach_id") return { data: (userId && this.coachOf.get(userId)) ?? null, error: null };
    return { data: null, error: null };
  }
  async rpc(name?: string, args: any = {}): Promise<any> {
    return this.rpcAs(null, name ?? "", args);
  }
}

/** The caller's own login: the same rows (the workspace narrows them itself), their own role answers. */
const as = (db: TestDb, userId: string) => ({ supabase: { from: (t: string) => db.from(t), rpc: async (n: string, a: any) => db.rpcAs(userId, n, a), auth: { getUser: async () => ({ data: { user: { id: userId } } }) } }, userId });

const H = 3_600_000;
const D = 24 * H;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const day = (ms: number) => at(ms).slice(0, 10);
const winnipeg = (ms = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Winnipeg", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + ms));
const call = (extra: Row) => ({ session_type: "General Call", status: "Scheduled", created_at: at(-10 * D), ...extra });
const sess = (extra: Row) => ({ status: "ready", format: "call", event: {}, live: {}, created_at: at(-2 * D), updated_at: at(-2 * D), auto_prepared: false, ...extra });

function seed() {
  const db = new TestDb({
    coaches: [
      { id: "coachA", user_id: "uA", full_name: "Alex Coach", status: "Active", archived: false },
      { id: "coachB", user_id: "uB", full_name: "Bo Coach", status: "Active", archived: false },
    ],
    clients: [
      { id: "c1", assigned_coach_id: "coachA", first_name: "Sam" },
      { id: "c2", assigned_coach_id: "coachA", first_name: "Kim" },
      { id: "c3", assigned_coach_id: "coachB", first_name: "Lee" },
    ],
    meeting_suggestions: [
      { id: "s1", client_id: "c1", coach_user_id: "uA", kind: "cadence", level: "call", purpose: "Progress review", reasons: ["Last meeting Oct 1"], evidence: [], minutes: 20, priority: 25, status: "open", session_id: "m4", created_at: at(-2 * D), clients: { first_name: "Sam" } },
      { id: "s2", client_id: "c3", coach_user_id: "uB", kind: "cadence", level: "call", purpose: "Progress review", reasons: [], evidence: [], minutes: 20, priority: 20, status: "open", session_id: null, created_at: at(-2 * D) },
      { id: "s3", client_id: "c2", coach_user_id: "uA", kind: "program_end", level: "call", purpose: "Review the block", reasons: [], evidence: [], minutes: 20, priority: 50, status: "open", session_id: null, created_at: at(-3 * D) },
    ],
    coaching_sessions: [
      sess({ id: "m1", client_id: "c1", coach_user_id: "uA", scheduled_at: at(D), minutes: 30, pt_session_id: "p1", event: { title: "Check-in" } }),
      sess({ id: "m2", client_id: "c1", coach_user_id: "uA", scheduled_at: null, deck_updated_at: at(-H), purpose: "Competition prep" }),
      sess({ id: "m3", client_id: "c2", coach_user_id: "uA", scheduled_at: at(-3 * D), minutes: 30, pt_session_id: "p3" }),
      sess({ id: "m4", client_id: "c1", coach_user_id: "uA", scheduled_at: null, suggestion_id: "s1", auto_prepared: true, coach_reviewed_at: null }),
      sess({ id: "m5", client_id: "c3", coach_user_id: "uB", scheduled_at: at(D) }),
      sess({ id: "h1", client_id: "c1", coach_user_id: "uA", status: "done", scheduled_at: at(-5 * D), analysis_status: "ready", shared_at: at(-4 * D) }),
      sess({ id: "h2", client_id: "c2", coach_user_id: "uA", status: "done", format: "retrospective", scheduled_at: null, created_at: at(-10 * D), analysis_status: "none" }),
      sess({ id: "h3", client_id: "c1", coach_user_id: "uA", status: "cancelled", scheduled_at: at(-6 * D), analysis_status: "none" }),
    ],
    pt_sessions: [
      call({ id: "p1", client_id: "c1", host_coach_id: "coachA", starts_at: at(D), ends_at: at(D + 30 * 60_000), meeting_method: "phone", phone_direction: "coach_calls" }),
      call({ id: "p2", client_id: "c2", host_coach_id: "coachA", starts_at: at(2 * D), ends_at: at(2 * D + 30 * 60_000), meet_link: "https://meet.google.com/abc", created_at: at(-D) }),
      call({ id: "p3", client_id: "c2", host_coach_id: "coachA", starts_at: at(-3 * D), ends_at: at(-3 * D + 30 * 60_000) }),
      call({ id: "p4", client_id: "c1", host_coach_id: "coachA", status: "Completed", starts_at: at(-5 * D), ends_at: at(-5 * D + 30 * 60_000) }),
      call({ id: "p5", client_id: "c1", host_coach_id: "coachA", session_type: "Personal Training Session", starts_at: at(D), ends_at: at(D + H) }),
      call({ id: "p6", client_id: "c3", host_coach_id: "coachB", starts_at: at(D), ends_at: at(D + 30 * 60_000) }),
    ],
    coaching_session_forms: [],
    coaching_session_events: [],
  });
  db.roles.set("uA", new Set(["coach"]));
  db.roles.set("uB", new Set(["coach"]));
  db.roles.set("admin", new Set(["admin"]));
  db.coachOf.set("uA", "coachA");
  db.coachOf.set("uB", "coachB");
  h.db = db;
  return db;
}

describe("the workspace: what a coach sees, and where", () => {
  let db: TestDb;
  beforeEach(() => {
    db = seed();
  });

  it("a coach sees only their own clients' meetings, each in its place", async () => {
    const { getMeetingsWorkspace } = await import("@/lib/coaching-sessions/workspace.ops.server");
    const w = await getMeetingsWorkspace(as(db, "uA") as any, {});
    // s2 is another coach's; s3's client had a call booked since: that's what it was for
    expect(w.suggested.map((s) => s.id)).toEqual(["s1"]);
    expect(db.rows("meeting_suggestions").find((s) => s.id === "s3")!.status).toBe("booked");
    expect(w.suggested[0].sessionId).toBe("m4");
    // booked meetings, and a booked call whose plan isn't made yet; never training, never coach B's
    expect(w.upcoming.map((u) => u.key)).toEqual(["m1", "pt:p2"]);
    expect(w.upcoming[0]).toMatchObject({ method: "phone", phoneDirection: "coach_calls", ptSessionId: "p1" });
    expect(w.upcoming[1]).toMatchObject({ sessionId: null, method: "meet", joinUrl: "https://meet.google.com/abc", status: "booked" });
    // slides made ahead of booking; the suggestion's own pre-built plan stays Suggested's
    expect(w.presentations.map((p) => p.sessionId)).toEqual(["m2"]);
    expect(w.presentations[0]).toMatchObject({ hasDeck: true, booked: false });
    // a meeting whose time passed with nothing logged, and a call that happened with no meeting at all
    expect(w.needsLogging.map((x) => x.key).sort()).toEqual(["m3", "pt:p4"]);
    // history newest first, a never-booked cancelled plan left out
    expect(w.history.items.map((x) => x.key)).toEqual(["h1", "h2"]);
    expect(w.history.items[0]).toMatchObject({ recapSent: true, analysis: "ready" });
    expect(w.counts).toEqual({ suggested: 1, snoozed: 0, upcoming: 2, presentations: 1, needsLogging: 2 });
    expect(w.isAdmin).toBe(false);
    expect(w.coaches).toEqual([]);
  });

  it("a call booked another way since a suggestion closes it with its untouched pre-built meeting, never two for one conversation", async () => {
    db.rows("pt_sessions").push(call({ id: "p7", client_id: "c1", host_coach_id: "coachA", starts_at: at(5 * D), ends_at: at(5 * D + 30 * 60_000), created_at: at(-H) }));
    const { getMeetingsWorkspace } = await import("@/lib/coaching-sessions/workspace.ops.server");
    const w = await getMeetingsWorkspace(as(db, "uA") as any, {});
    expect(db.rows("meeting_suggestions").find((s) => s.id === "s1")!.status).toBe("booked");
    expect(w.suggested.map((s) => s.id)).toEqual([]);
    // m4 was built ahead for s1 and nobody touched it: it goes, and isn't listed beside the booked call's own
    expect(db.rows("coaching_sessions").find((s) => s.id === "m4")!.status).toBe("cancelled");
    expect(w.presentations.map((p) => p.sessionId)).toEqual(["m2"]);
    expect(db.rows("coaching_session_events").some((e) => e.session_id === "m4" && e.action === "suggestion_closed")).toBe(true);
  });

  it("a pre-built meeting the coach worked on stays when its suggestion is booked another way", async () => {
    db.rows("coaching_sessions").find((x) => x.id === "m4")!.coach_reviewed_at = at(-H);
    db.rows("pt_sessions").push(call({ id: "p7", client_id: "c1", host_coach_id: "coachA", starts_at: at(5 * D), ends_at: at(5 * D + 30 * 60_000), created_at: at(-H) }));
    const { getMeetingsWorkspace } = await import("@/lib/coaching-sessions/workspace.ops.server");
    const w = await getMeetingsWorkspace(as(db, "uA") as any, {});
    expect(db.rows("meeting_suggestions").find((s) => s.id === "s1")!.status).toBe("booked");
    expect(db.rows("coaching_sessions").find((s) => s.id === "m4")!.status).toBe("ready");
    expect(w.presentations.map((p) => p.sessionId).sort()).toEqual(["m2", "m4"]);
  });

  it("an admin sees everyone's, or one coach's with the filter", async () => {
    const { getMeetingsWorkspace } = await import("@/lib/coaching-sessions/workspace.ops.server");
    const all = await getMeetingsWorkspace(as(db, "admin") as any, {});
    expect(all.isAdmin).toBe(true);
    expect(all.upcoming.map((u) => u.key).sort()).toEqual(["m1", "m5", "pt:p2", "pt:p6"]);
    expect(all.coaches.map((c) => c.userId)).toEqual(["uA", "uB"]);
    const b = await getMeetingsWorkspace(as(db, "admin") as any, { coachUserId: "uB" });
    expect(b.suggested.map((s) => s.id)).toEqual(["s2"]);
    expect(b.upcoming.map((u) => u.key).sort()).toEqual(["m5", "pt:p6"]);
  });

  it("someone who isn't staff gets nothing", async () => {
    const { getMeetingsWorkspace } = await import("@/lib/coaching-sessions/workspace.ops.server");
    await expect(getMeetingsWorkspace(as(db, "nobody") as any, {})).rejects.toThrow(/Coach access required/);
  });

  it("history pages by when meetings happened, never skipping one", async () => {
    for (let i = 0; i < 30; i++)
      db.rows("coaching_sessions").push(sess({ id: `x${i}`, client_id: "c1", coach_user_id: "uA", status: "done", scheduled_at: at(-(20 + i) * D) }));
    const { getMeetingsWorkspace, getMeetingsHistory } = await import("@/lib/coaching-sessions/workspace.ops.server");
    const w = await getMeetingsWorkspace(as(db, "uA") as any, {});
    expect(w.history.items).toHaveLength(25);
    expect(w.history.nextCursor).toBeTruthy();
    const next = await getMeetingsHistory(as(db, "uA") as any, { cursor: w.history.nextCursor! });
    const all = [...w.history.items, ...next.items].map((x) => x.key);
    expect(new Set(all).size).toBe(32);
    expect(next.nextCursor).toBeNull();
  });
});

describe("a suggestion, decided", () => {
  let db: TestDb;
  beforeEach(() => {
    db = seed();
  });

  it("snooze: quiet until the date picked", async () => {
    const { decideSuggestion } = await import("@/lib/coaching-sessions/workspace.ops.server");
    await decideSuggestion(as(db, "uA") as any, { id: "s1", action: "snooze", days: 3 });
    const s = db.rows("meeting_suggestions").find((x) => x.id === "s1")!;
    expect(s.status).toBe("snoozed");
    expect(s.snooze_until).toBe(new Date(Date.parse(`${winnipeg()}T12:00:00Z`) + 3 * D).toISOString().slice(0, 10));
    expect(s.decided_by).toBe("uA");
  });

  it("dismiss takes its untouched pre-built meeting with it; Undo brings both back", async () => {
    const { decideSuggestion } = await import("@/lib/coaching-sessions/workspace.ops.server");
    const r = await decideSuggestion(as(db, "uA") as any, { id: "s1", action: "dismiss" });
    expect(r.sessionCancelled).toBe(true);
    expect(db.rows("meeting_suggestions").find((x) => x.id === "s1")!.status).toBe("dismissed");
    expect(db.rows("coaching_sessions").find((x) => x.id === "m4")!.status).toBe("cancelled");
    await decideSuggestion(as(db, "uA") as any, { id: "s1", action: "restore" });
    expect(db.rows("meeting_suggestions").find((x) => x.id === "s1")!.status).toBe("open");
    expect(db.rows("coaching_sessions").find((x) => x.id === "m4")!.status).toBe("ready");
  });

  it("a pre-built meeting the coach already worked on stays theirs", async () => {
    db.rows("coaching_sessions").find((x) => x.id === "m4")!.coach_reviewed_at = at(-H);
    const { decideSuggestion } = await import("@/lib/coaching-sessions/workspace.ops.server");
    const r = await decideSuggestion(as(db, "uA") as any, { id: "s1", action: "dismiss" });
    expect(r.sessionCancelled).toBe(false);
    expect(db.rows("coaching_sessions").find((x) => x.id === "m4")!.status).toBe("ready");
  });

  it("a login without a staff role can't touch it", async () => {
    const { decideSuggestion } = await import("@/lib/coaching-sessions/workspace.ops.server");
    // the fake reads every client for everyone, so the staff check is the role: a client login has none
    await expect(decideSuggestion(as(db, "client-login") as any, { id: "s1", action: "dismiss" })).rejects.toThrow(/Coach access required/);
  });
});

describe("taking a suggestion on, and logging a past call", () => {
  let db: TestDb;
  beforeEach(() => {
    db = seed();
  });

  it("Review reuses the meeting built ahead (never a second one) and marks the suggestion prepared", async () => {
    const { decideSuggestion } = await import("@/lib/coaching-sessions/workspace.ops.server");
    const before = db.rows("coaching_sessions").length;
    const r = await decideSuggestion(as(db, "uA") as any, { id: "s1", action: "prepare" });
    expect(r.sessionId).toBe("m4");
    expect(db.rows("coaching_sessions")).toHaveLength(before);
    expect(db.rows("meeting_suggestions").find((x) => x.id === "s1")).toMatchObject({ status: "prepared", session_id: "m4", decided_by: "uA" });
  });

  it("a past booked call that already has its meeting is marked done, not logged twice", async () => {
    const { prepareSession } = await import("@/lib/coaching-sessions/sessions.ops.server");
    const before = db.rows("coaching_sessions").length;
    const r = await prepareSession(as(db, "uA") as any, {
      clientId: "c2",
      format: "retrospective",
      ptSessionId: "p3",
      minutes: 30,
      purpose: "Progress review",
      method: "meet",
      priorities: [],
      key: "log-1",
    });
    expect(r).toEqual({ id: "m3", existing: true });
    expect(db.rows("coaching_sessions")).toHaveLength(before);
    expect(db.rows("coaching_sessions").find((x) => x.id === "m3")).toMatchObject({ status: "done", purpose: "Progress review", live: { method: "meet" } });
    expect(db.rows("coaching_session_events").some((e) => e.session_id === "m3" && e.action === "added_after")).toBe(true);
  });

  it("a booking is only ever this client's, and a past meeting is never in the future", async () => {
    const { prepareSession } = await import("@/lib/coaching-sessions/sessions.ops.server");
    await expect(prepareSession(as(db, "uA") as any, { clientId: "c1", format: "retrospective", ptSessionId: "p3", priorities: [] })).rejects.toThrow(/isn't this client's/);
    await expect(prepareSession(as(db, "uA") as any, { clientId: "c1", format: "retrospective", scheduledAt: at(3 * D), priorities: [] })).rejects.toThrow(/can't be in the future/);
  });
});

describe("the hourly sweep, end to end", () => {
  it("suggests for quiet and new clients, never one with a call booked, and marks a booked one", async () => {
    const quietDone = at(-60 * D);
    const db = new TestDb({
      clients: [
        { id: "q1", first_name: "Quinn", email: "quinn@gmail.com", timezone: "America/Winnipeg", created_at: at(-200 * D), assigned_coach_id: "coachA", status: "Active", archived: false, service_tier: "coaching" },
        { id: "b1", first_name: "Bea", email: "bea@gmail.com", timezone: "America/Winnipeg", created_at: at(-200 * D), assigned_coach_id: "coachA", status: "Active", archived: false, service_tier: "coaching" },
        { id: "n1", first_name: "Nia", email: "nia@gmail.com", timezone: "America/Winnipeg", created_at: at(-3 * D), assigned_coach_id: "coachA", status: "Active", archived: false, service_tier: "coaching" },
        { id: "t1", first_name: "Test", email: "qa@example.com", timezone: "America/Winnipeg", created_at: at(-3 * D), assigned_coach_id: "coachA", status: "Active", archived: false, service_tier: "coaching" },
        { id: "m1", first_name: "Mo", email: "mo@gmail.com", timezone: "America/Winnipeg", created_at: at(-3 * D), assigned_coach_id: null, status: "Member", archived: false, service_tier: "self_serve" },
      ],
      coaches: [{ id: "coachA", user_id: "uA" }],
      coaching_sessions: [
        sess({ id: "d1", client_id: "q1", status: "done", scheduled_at: quietDone, created_at: quietDone }),
        sess({ id: "d2", client_id: "b1", status: "done", scheduled_at: quietDone, created_at: quietDone }),
      ],
      pt_sessions: [call({ id: "pb", client_id: "b1", starts_at: at(3 * D), created_at: at(-H) })],
      meeting_suggestions: [
        { id: "old-b", client_id: "b1", coach_user_id: "uA", kind: "cadence", dedupe_key: "b1:cadence:routine", status: "open", priority: 20, created_at: at(-2 * D), evidence: [], reasons: [] },
      ],
      nf_forms: [{ id: "c0a1e7e0-5a7e-4c0d-9f00-000000000e01", title: "Before our call", form_type: "pre_call", archived: false }],
    });
    h.db = db;
    const { refreshMeetingSuggestions } = await import("@/lib/coaching-sessions/suggestions.server");
    const r = await refreshMeetingSuggestions(db, new Date());
    const open = db.rows("meeting_suggestions").filter((s) => s.status === "open");
    expect(open.map((s) => [s.client_id, s.kind]).sort()).toEqual([
      ["n1", "onboarding"],
      ["q1", "cadence"],
    ]);
    expect(open.find((s) => s.client_id === "q1")!.form_id).toBe("c0a1e7e0-5a7e-4c0d-9f00-000000000e01");
    expect(open.every((s) => s.coach_user_id === "uA")).toBe(true);
    expect(db.rows("meeting_suggestions").find((s) => s.id === "old-b")!.status).toBe("booked");
    expect(r).toMatchObject({ inserted: 2, booked: 1 });
    // a second run changes nothing it already has
    const again = await refreshMeetingSuggestions(db, new Date());
    expect(again).toMatchObject({ inserted: 0 });
    expect(db.rows("meeting_suggestions").filter((s) => s.status === "open")).toHaveLength(2);
    // too little on file to build their meetings ahead: each says so once (kept through the second sweep), no meeting made
    for (const s of open) {
      expect(s.session_id ?? null).toBeNull();
      expect((s.evidence as any[]).filter((e) => e.source === "prebuild")).toHaveLength(1);
    }
    expect(db.rows("coaching_sessions").filter((s) => s.suggestion_id)).toEqual([]);
  }, 30_000);
});
