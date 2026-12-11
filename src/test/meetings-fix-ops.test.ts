/**
 * Calls & Meetings review fixes (Dec 2 2026), on an in-memory database with
 * the meeting prep stubbed (it reads the whole client record otherwise):
 *  - a suggested meeting's title on the shared screen is neutral words, never
 *    the suggestion's coach-only purpose (a follow-up's carries Cleo's private
 *    read), whether Cleo built it ahead or the coach tapped Review;
 *  - Review racing the hourly pre-build never leaves two meetings for one
 *    suggestion: the coach's stands, the untouched pre-built one goes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";

const h = vi.hoisted(() => ({ db: null as any, duringContext: null as null | (() => Promise<void>) }));

/** Three sourced items: enough on file to build a meeting ahead. */
const PREP = {
  goingWell: [
    { text: "Squat up 5 kg", source: "record" },
    { text: "Every workout logged", source: "record" },
    { text: "Sleep steady", source: "record" },
  ],
  observations: [],
  improve: [],
  recommendations: [],
  decisions: [],
  missing: [],
};

// Calls & Meetings ships behind CALLS_MEETINGS_RELEASED (off until its schema is in):
// these tests cover the feature as it behaves once it's released.
vi.mock("@/lib/coaching-sessions/release", async (orig) => ({
  ...(await orig<typeof import("@/lib/coaching-sessions/release")>()),
  CALLS_MEETINGS_RELEASED: true,
  requireMeetingRelease: () => {},
  meetingProjection: (columns: string) => columns,
}));
vi.mock("@/lib/coaching-sessions/sessions.server", async () => {
  const { generalEvent } = await vi.importActual<typeof import("@/lib/coaching-sessions/events")>("@/lib/coaching-sessions/events");
  return {
    admin: async () => h.db,
    assertReach: async () => undefined,
    hasCleo: async () => false,
    loadSessionContext: async (_s: any, clientId: string) => {
      // something else happening while the coach's prep is read (the hourly pre-build)
      if (h.duringContext) {
        const f = h.duringContext;
        h.duringContext = null;
        await f();
      }
      return { clientId, events: [], firstName: "Sam", today: "2026-12-02" };
    },
    prepareFor: async (_s: any, _ctx: any, o: any) => ({ prep: PREP, agenda: { minutes: o.minutes ?? 20, sections: [] } }),
    pickEvent: (ctx: any, key: string | null | undefined, custom: string | null | undefined) => {
      if (key) {
        const e = ctx.events.find((x: any) => x.key === key);
        if (e) return e;
      }
      return custom?.trim() ? generalEvent(custom) : null;
    },
    prepHash: () => "hash",
    logSessionEvent: async (sb: any, e: any) => {
      await sb.from("coaching_session_events").insert({ session_id: e.sessionId, client_id: e.clientId, actor: e.actor, action: e.action, detail: e.detail ?? {} });
    },
  };
});

const WHY = "she sounded overwhelmed by work and may drop the cut";
const H = 3_600_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();

function seed() {
  h.duringContext = null;
  h.db = new FakeDb({
    clients: [{ id: "c1", first_name: "Sam", assigned_coach_id: "coachA" }],
    meeting_suggestions: [
      {
        id: "s-follow",
        client_id: "c1",
        coach_user_id: "uA",
        kind: "followup",
        level: "call",
        purpose: `Follow up: ${WHY}`,
        minutes: 20,
        evidence: [{ label: "From the meeting", value: "Nov 20", source: "meeting", ref: "m0" }],
        priority: 70,
        status: "open",
        session_id: null,
        created_at: at(-H),
      },
      {
        id: "s-concern",
        client_id: "c1",
        coach_user_id: "uA",
        kind: "concern",
        level: "touch_base",
        purpose: "Check in about their knee pain",
        minutes: 10,
        evidence: [{ label: "Pain report", value: "Knee · Dec 1", source: "pain" }],
        priority: 100,
        status: "open",
        session_id: null,
        created_at: at(-H),
      },
    ],
    coaching_sessions: [],
    coaching_session_forms: [],
    coaching_session_events: [],
  });
}

beforeEach(seed);

const coach = () => ({ supabase: h.db, userId: "uA" });
const meeting = (id: string) => (h.db as FakeDb).rows("coaching_sessions").find((m) => m.id === id)!;
const suggestion = (id: string) => (h.db as FakeDb).rows("meeting_suggestions").find((s) => s.id === id)!;

describe("a suggested meeting's title on the shared screen", () => {
  it("built ahead: neutral words, the coach-only purpose kept apart", async () => {
    const { prebuildMeetings } = await import("@/lib/coaching-sessions/suggestions.server");
    const r = await prebuildMeetings(h.db, new Date());
    expect(r.built).toHaveLength(2);
    const follow = meeting(suggestion("s-follow").session_id);
    expect(follow.event.title).toBe("Follow-up call");
    expect(JSON.stringify(follow.event)).not.toMatch(/overwhelmed|drop the cut/);
    expect(follow.purpose).toBe(`Follow up: ${WHY}`); // the coach's, on the meeting only
    const concern = meeting(suggestion("s-concern").session_id);
    expect(concern.event.title).toBe("Quick check-in");
    expect(JSON.stringify(concern.event)).not.toMatch(/knee/i);
  });

  it("taken on with Review: the same neutral title", async () => {
    const { decideSuggestion } = await import("@/lib/coaching-sessions/workspace.ops.server");
    const r = await decideSuggestion(coach() as any, { id: "s-follow", action: "prepare" });
    const m = meeting(r.sessionId!);
    expect(m.event.title).toBe("Follow-up call");
    expect(JSON.stringify(m.event)).not.toMatch(/overwhelmed/);
    expect(m.purpose).toBe(`Follow up: ${WHY}`);
    expect(suggestion("s-follow")).toMatchObject({ status: "prepared", session_id: r.sessionId });
  });

  it("prepared with the suggestion's purpose as its title (Cleo's card): the neutral title still; a title of the coach's own stands", async () => {
    const { prepareSession } = await import("@/lib/coaching-sessions/sessions.ops.server");
    const a = await prepareSession(coach() as any, {
      clientId: "c1",
      customTitle: `  follow up: ${WHY.toUpperCase()} `,
      format: "call",
      priorities: [],
      purpose: `Follow up: ${WHY}`,
      suggestionId: "s-follow",
      key: "cleo:card-1",
    });
    expect(meeting(a.id).event.title).toBe("Follow-up call");
    const b = await prepareSession(coach() as any, {
      clientId: "c1",
      customTitle: "Sam's deload chat",
      format: "touch_base",
      priorities: [],
      purpose: "Check in about their knee pain",
      suggestionId: "s-concern",
      key: "cleo:card-2",
    });
    expect(meeting(b.id).event.title).toBe("Sam's deload chat");
  });
});

describe("Review racing the hourly pre-build", () => {
  it("the coach's meeting stands and the untouched pre-built one goes: one meeting for one suggestion", async () => {
    // the pre-build makes and claims its meeting while the coach's prep is being read
    h.duringContext = async () => {
      await h.db.from("coaching_sessions").insert({
        id: "P2",
        client_id: "c1",
        coach_user_id: "uA",
        status: "ready",
        auto_prepared: true,
        suggestion_id: "s-follow",
        pt_session_id: null,
        scheduled_at: null,
        coach_reviewed_at: null,
        coach_notes: null,
        live: {},
        event: { title: "Follow-up call" },
      });
      await h.db.from("meeting_suggestions").update({ session_id: "P2" }).eq("id", "s-follow").eq("status", "open").is("session_id", null);
    };
    const { decideSuggestion } = await import("@/lib/coaching-sessions/workspace.ops.server");
    const r = await decideSuggestion(coach() as any, { id: "s-follow", action: "prepare" });
    expect(r.sessionId).not.toBe("P2");
    expect(suggestion("s-follow")).toMatchObject({ status: "prepared", session_id: r.sessionId });
    expect(meeting("P2").status).toBe("cancelled");
    const open = (h.db as FakeDb).rows("coaching_sessions").filter((m) => m.suggestion_id === "s-follow" && m.status !== "cancelled");
    expect(open.map((m) => m.id)).toEqual([r.sessionId]);
  });

  it("a pre-built meeting someone already worked on is never cancelled", async () => {
    h.duringContext = async () => {
      await h.db.from("coaching_sessions").insert({
        id: "P2",
        client_id: "c1",
        status: "ready",
        auto_prepared: true,
        suggestion_id: "s-follow",
        pt_session_id: null,
        scheduled_at: null,
        coach_reviewed_at: at(-60_000),
        live: {},
      });
      await h.db.from("meeting_suggestions").update({ session_id: "P2" }).eq("id", "s-follow");
    };
    const { decideSuggestion } = await import("@/lib/coaching-sessions/workspace.ops.server");
    await decideSuggestion(coach() as any, { id: "s-follow", action: "prepare" });
    expect(meeting("P2").status).toBe("ready");
  });
});
