import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";

/**
 * The session sync writes each event through the Google account that holds it
 * (pt_sessions.gcal_account), never through whichever account the host's
 * Google points at today: a host connecting or disconnecting their own Google
 * never wipes a Meet link, recreates a call in another account or cuts the
 * old event loose. Deleted bookings leave the account that holds their event,
 * and an owner that couldn't be read never sends a call through the workspace.
 */

vi.mock("@/lib/google-cal.server", () => ({
  GATEWAY_BASE: "https://gateway.test",
  gatewayHeaders: (h: Record<string, string> = {}) => h,
  // the workspace Google (here the connector): calls carry no bearer token of a coach's own
  workspaceApi: async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`https://gateway.test${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data: any = res.status === 204 ? {} : await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  },
  gcalListEvents: async () => [],
  gcalListCalendars: async () => [],
  workspaceCalendarConfigured: () => true,
  refreshAccessToken: async () => {
    throw new Error("invalid_grant");
  },
  refreshConnectionToken: async () => {
    throw new Error("invalid_grant");
  },
}));
vi.mock("@/lib/gcal-own-guests.server", () => ({
  eventHome: async () => null,
  loadCoachCalendars: async () => ({ writable: new Set<string>(), own: new Set<string>() }),
  ownGuestDrop: async () => null,
  dropOwnGuestsFromSeries: async () => {},
}));
vi.mock("@/lib/coaching-sessions/sessions.server", () => ({ assertReach: async () => {}, logSessionEvent: async () => {} }));

import { gcalAccountValue, parseGcalAccount, routedByHost, syncPtSessionsToGoogle } from "@/lib/pt-session-gcal.server";
import { ownerCoachIds, ownGoogleFor } from "@/lib/coaching-sessions/calendar.ops.server";

const OWNER = "00000000-0000-4000-8000-000000000001";
const HOST = "00000000-0000-4000-8000-0000000000aa";
const NOBODY = "00000000-0000-4000-8000-0000000000cc";
const FUTURE = new Date(Date.now() + 3 * 86_400_000).toISOString();
const LATER = new Date(Date.now() + 3 * 86_400_000 + 30 * 60_000).toISOString();

type Call = { url: string; method: string; own: boolean; token: string | null; body: any };
let calls: Call[] = [];
let answer: (c: Call) => { status: number; data?: any } = () => ({ status: 200, data: {} });

class SyncDb extends FakeDb {
  failRead = new Set<string>();
  from(t: string) {
    if (this.failRead.has(t))
      return {
        select: () => {
          const failed = { data: null, error: { message: `${t} read failed` } };
          const q: any = Promise.resolve(failed);
          q.order = () => q;
          q.in = () => q;
          q.eq = () => q;
          q.maybeSingle = () => q;
          return q;
        },
      } as any;
    return super.from(t);
  }
  async rpc(name?: string): Promise<any> {
    if (name === "pt_gcal_claim") {
      const rows = this.rows("pt_sessions").filter((r) => r.gcal_dirty && !r.gcal_claimed_at && (r.gcal_attempts ?? 0) < 5);
      for (const r of rows) r.gcal_claimed_at = new Date().toISOString();
      return { data: JSON.parse(JSON.stringify(rows)), error: null };
    }
    if (name === "pt_gcal_pop_deletes") {
      const queue = this.rows("pt_session_gcal_deletes");
      const out = queue.filter((d) => Number(d.attempts ?? 0) < 5);
      this.tables.set("pt_session_gcal_deletes", queue.filter((d) => !out.includes(d)));
      return { data: JSON.parse(JSON.stringify(out)), error: null };
    }
    return { data: null, error: null };
  }
}

function session(x: Record<string, any> = {}) {
  return {
    id: "pt-1",
    client_id: "c1",
    title: "General Call",
    session_type: "Consultation",
    starts_at: FUTURE,
    ends_at: LATER,
    timezone: "America/Winnipeg",
    location: null,
    notes: null,
    status: "Scheduled",
    updated_at: "2026-12-02T10:00:00.000Z",
    google_event_id: null,
    google_calendar_id: null,
    gcal_attempts: 0,
    gcal_dirty: true,
    gcal_claimed_at: null,
    gcal_error: null,
    wants_meet: false,
    meet_link: null,
    time_set_at: null,
    host_coach_id: HOST,
    meeting_method: "phone",
    booked_via: "admin",
    gcal_account: null,
    ...x,
  };
}

function connection(coachId: string, x: Record<string, any> = {}) {
  return {
    coach_id: coachId,
    selected_calendar_id: "primary",
    refresh_token: "rt",
    access_token: `tok-${coachId.slice(-2)}`,
    token_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    updated_at: "2026-12-01T00:00:00.000Z",
    ...x,
  };
}

function makeDb(seed: Record<string, any[]> = {}) {
  return new SyncDb({
    business_owners: [{ user_id: "u-owner" }],
    coaches: [
      { id: OWNER, user_id: "u-owner" },
      { id: HOST, user_id: "u-host" },
      { id: NOBODY, user_id: "u-nobody" },
    ],
    clients: [{ id: "c1", full_name: "Marc Asugui", assigned_coach_id: HOST }],
    google_calendar_connections: [{ coach_id: OWNER, selected_calendar_id: "jf-cal@group", refresh_token: null, updated_at: "2026-11-01T00:00:00.000Z" }],
    ...seed,
  });
}

const row = (db: FakeDb, id = "pt-1") => db.rows("pt_sessions").find((r) => r.id === id)!;
const own = (c: Call) => c.own && c.token === "tok-aa";

beforeEach(() => {
  calls = [];
  answer = (c) => (c.method === "POST" ? { status: 200, data: { id: "ev-new" } } : { status: 200, data: {} });
  vi.stubGlobal("fetch", async (url: string, init: any = {}) => {
    const auth = init.headers?.Authorization ?? null;
    const call: Call = {
      url: String(url),
      method: init.method ?? "GET",
      own: String(url).startsWith("https://www.googleapis.com/"),
      token: auth ? String(auth).replace(/^Bearer /, "") : null,
      body: init.body ? JSON.parse(init.body) : null,
    };
    calls.push(call);
    const a = answer(call);
    return new Response(a.status === 204 ? null : JSON.stringify(a.data ?? {}), { status: a.status });
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the account a booking's event is in", () => {
  it("reads the stored account: none is the workspace, own names the coach, anything else is unknown", () => {
    expect(parseGcalAccount(null)).toEqual({ kind: "workspace" });
    expect(parseGcalAccount("workspace")).toEqual({ kind: "workspace" });
    expect(parseGcalAccount(`own:${HOST}`)).toEqual({ kind: "own", coachId: HOST });
    expect(parseGcalAccount("own:nope")).toBeNull();
    expect(parseGcalAccount("google")).toBeNull();
    expect(gcalAccountValue({ kind: "own", coachId: HOST })).toBe(`own:${HOST}`);
    expect(gcalAccountValue({ kind: "workspace" })).toBe("workspace");
  });

  it("follows the host only for a call booked from Meetings", () => {
    expect(routedByHost({ host_coach_id: HOST, meeting_method: "meet" })).toBe(true);
    expect(routedByHost({ host_coach_id: HOST, meeting_method: null })).toBe(false);
    expect(routedByHost({ host_coach_id: null, meeting_method: "meet" })).toBe(false);
    expect(routedByHost({ host_coach_id: HOST, meeting_method: "meet", booked_via: "google_calendar" })).toBe(false);
  });
});

describe("a new event records the account it's made in", () => {
  it("a host with their own Google: made there, with its Meet, and own:<coach> kept", async () => {
    const db = makeDb({
      pt_sessions: [session({ meeting_method: "meet", wants_meet: true })],
      google_calendar_connections: [connection(HOST), { coach_id: OWNER, selected_calendar_id: "jf-cal@group", refresh_token: null }],
    });
    answer = (c) => (c.method === "POST" ? { status: 200, data: { id: "ev-own", hangoutLink: "https://meet.google.com/abc" } } : { status: 200 });
    const r = await syncPtSessionsToGoogle(db as any);
    expect(r.created).toBe(1);
    expect(calls).toHaveLength(1);
    expect(own(calls[0])).toBe(true);
    expect(calls[0].url).toContain("/calendars/primary/events");
    expect(calls[0].url).toContain("conferenceDataVersion=1");
    expect(row(db)).toMatchObject({
      google_event_id: "ev-own",
      google_calendar_id: "primary",
      gcal_account: `own:${HOST}`,
      meet_link: "https://meet.google.com/abc",
      gcal_dirty: false,
    });
  });

  it("the owner's call: made in the workspace, and the workspace kept", async () => {
    const db = makeDb({ pt_sessions: [session({ host_coach_id: OWNER })] });
    await syncPtSessionsToGoogle(db as any);
    expect(calls).toHaveLength(1);
    expect(calls[0].own).toBe(false);
    expect(calls[0].url).toContain("/calendars/jf-cal%40group/events");
    expect(row(db)).toMatchObject({ google_event_id: "ev-new", google_calendar_id: "jf-cal@group", gcal_account: "workspace" });
  });

  it("before the column exists the row is written as it always was (no gcal_account sent)", async () => {
    const legacy: Record<string, any> = session({ host_coach_id: OWNER });
    delete legacy.gcal_account;
    const db = makeDb({ pt_sessions: [legacy] });
    await syncPtSessionsToGoogle(db as any);
    expect(row(db).google_event_id).toBe("ev-new");
    expect("gcal_account" in row(db)).toBe(false);
  });
});

describe("an event already made stays in the account that holds it (#10, #15)", () => {
  it("a phone call made in the workspace before its host connected their own Google: moved in the workspace", async () => {
    for (const held of [null, "workspace"]) {
      calls = [];
      const db = makeDb({
        pt_sessions: [session({ google_event_id: "E1", google_calendar_id: "jf-cal@group", gcal_account: held })],
        google_calendar_connections: [connection(HOST), { coach_id: OWNER, selected_calendar_id: "jf-cal@group", refresh_token: null }],
      });
      const r = await syncPtSessionsToGoogle(db as any);
      expect(r.updated).toBe(1);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ method: "PATCH", own: false });
      expect(calls[0].url).toContain("/calendars/jf-cal%40group/events/E1");
      // the event and its account are as they were: never cut loose, never a second one
      expect(row(db)).toMatchObject({ google_event_id: "E1", google_calendar_id: "jf-cal@group", gcal_account: held, gcal_dirty: false });
    }
  });

  it("a cancel of that call takes it off the workspace, not the host's own Google", async () => {
    const db = makeDb({
      pt_sessions: [session({ status: "Cancelled", google_event_id: "E1", google_calendar_id: "jf-cal@group", gcal_account: "workspace" })],
      google_calendar_connections: [connection(HOST)],
    });
    const r = await syncPtSessionsToGoogle(db as any);
    expect(r.removed).toBe(1);
    expect(calls).toEqual([expect.objectContaining({ method: "DELETE", own: false })]);
    expect(row(db)).toMatchObject({ google_event_id: null, google_calendar_id: null, gcal_account: null, meet_link: null });
  });

  it("a Meet made in the host's own Google, after they disconnected: nothing written anywhere, the link kept, the row waits", async () => {
    const db = makeDb({
      pt_sessions: [
        session({
          meeting_method: "meet",
          wants_meet: true,
          google_event_id: "E2",
          google_calendar_id: "primary",
          gcal_account: `own:${HOST}`,
          meet_link: "https://meet.google.com/keep",
        }),
      ],
    });
    const r = await syncPtSessionsToGoogle(db as any);
    expect(r.failed).toBe(1);
    expect(calls).toHaveLength(0);
    expect(row(db)).toMatchObject({
      google_event_id: "E2",
      google_calendar_id: "primary",
      gcal_account: `own:${HOST}`,
      meet_link: "https://meet.google.com/keep",
      gcal_dirty: true,
      gcal_attempts: 1,
      gcal_claimed_at: null,
    });
    expect(row(db).gcal_error).toMatch(/host's own Google, which isn't connected any more/);
  });

  it("a cancel of it after they disconnected never reaches the workspace either", async () => {
    const db = makeDb({
      pt_sessions: [session({ status: "Cancelled", meeting_method: "meet", google_event_id: "E2", google_calendar_id: "primary", gcal_account: `own:${HOST}` })],
    });
    await syncPtSessionsToGoogle(db as any);
    expect(calls).toHaveLength(0);
    expect(row(db)).toMatchObject({ google_event_id: "E2", gcal_account: `own:${HOST}`, gcal_dirty: true });
  });

  it("an event in a coach's own Google is moved and cancelled there, with their token", async () => {
    const db = makeDb({
      pt_sessions: [
        session({ meeting_method: "meet", google_event_id: "E3", google_calendar_id: "primary", gcal_account: `own:${HOST}`, meet_link: "https://meet/x" }),
        session({ id: "pt-2", status: "Cancelled", google_event_id: "E4", google_calendar_id: "primary", gcal_account: `own:${HOST}` }),
      ],
      google_calendar_connections: [connection(HOST)],
    });
    const r = await syncPtSessionsToGoogle(db as any);
    expect(r).toMatchObject({ updated: 1, removed: 1, failed: 0 });
    expect(calls.every(own)).toBe(true);
    expect(calls.map((c) => c.method).sort()).toEqual(["DELETE", "PATCH"]);
    expect(row(db)).toMatchObject({ google_event_id: "E3", gcal_account: `own:${HOST}`, meet_link: "https://meet/x" });
    expect(row(db, "pt-2")).toMatchObject({ google_event_id: null, gcal_account: null });
  });

  it("an event a coach's own Google holds is still reached there after they became an owner", async () => {
    const db = makeDb({
      pt_sessions: [session({ google_event_id: "E3", google_calendar_id: "primary", gcal_account: `own:${HOST}` })],
      google_calendar_connections: [connection(HOST)],
      business_owners: [{ user_id: "u-owner" }, { user_id: "u-host" }],
    });
    await syncPtSessionsToGoogle(db as any);
    expect(calls).toEqual([expect.objectContaining({ method: "PATCH", own: true, token: "tok-aa" })]);
  });

  it("an event found gone in the workspace is made again where the host meets now, never in the old account's calendar", async () => {
    const db = makeDb({
      pt_sessions: [session({ google_event_id: "E1", google_calendar_id: "jf-cal@group", gcal_account: "workspace" })],
      google_calendar_connections: [connection(HOST)],
    });
    answer = (c) => (c.method === "PATCH" ? { status: 404 } : { status: 200, data: { id: "ev-again" } });
    await syncPtSessionsToGoogle(db as any);
    expect(calls.map((c) => [c.method, c.own])).toEqual([
      ["PATCH", false],
      ["POST", true],
    ]);
    expect(calls[1].url).toContain("/calendars/primary/events");
    expect(row(db)).toMatchObject({ google_event_id: "ev-again", google_calendar_id: "primary", gcal_account: `own:${HOST}` });
  });

  it("a Meet whose host has no Google is never written through the workspace, even when the workspace holds its event", async () => {
    const db = makeDb({
      pt_sessions: [
        session({
          host_coach_id: NOBODY,
          meeting_method: "meet",
          wants_meet: true,
          google_event_id: "E5",
          google_calendar_id: "jf-cal@group",
          gcal_account: "workspace",
          meet_link: "https://meet/old",
        }),
      ],
    });
    const r = await syncPtSessionsToGoogle(db as any);
    expect(r.failed).toBe(1);
    expect(calls).toHaveLength(0);
    expect(row(db)).toMatchObject({ google_event_id: "E5", meet_link: "https://meet/old", gcal_dirty: true });
    expect(row(db).gcal_error).toMatch(/Meet can't be made/);
  });

  it("a create that fails after the old event was found gone clears the event, its calendar and its account together", async () => {
    const db = makeDb({
      pt_sessions: [session({ host_coach_id: OWNER, google_event_id: "E1", google_calendar_id: "jf-cal@group", gcal_account: "workspace" })],
    });
    answer = (c) => (c.method === "PATCH" ? { status: 404 } : { status: 403, data: { error: { message: "Forbidden" } } });
    await syncPtSessionsToGoogle(db as any);
    expect(row(db)).toMatchObject({ google_event_id: null, google_calendar_id: null, gcal_account: null, meet_link: null, gcal_dirty: true });
  });
});

describe("a deleted booking's event leaves the account that holds it (#17)", () => {
  it("own:<coach> through their own token; the workspace through the workspace", async () => {
    const db = makeDb({
      pt_session_gcal_deletes: [
        { id: "d1", google_event_id: "E-own", google_calendar_id: "primary", gcal_account: `own:${HOST}`, attempts: 0 },
        { id: "d2", google_event_id: "E-ws", google_calendar_id: "jf-cal@group", gcal_account: null, attempts: 0 },
      ],
      google_calendar_connections: [connection(HOST)],
    });
    const r = await syncPtSessionsToGoogle(db as any);
    expect(r.removed).toBe(2);
    const del = calls.filter((c) => c.method === "DELETE");
    expect(del.find((c) => c.url.includes("E-own"))).toMatchObject({ own: true, token: "tok-aa" });
    expect(del.find((c) => c.url.includes("E-own"))!.url).toContain("/calendars/primary/");
    expect(del.find((c) => c.url.includes("E-ws"))).toMatchObject({ own: false });
    expect(db.rows("pt_session_gcal_deletes")).toHaveLength(0);
  });

  it("a coach's own Google that isn't connected any more: logged and dropped, never tried through the workspace", async () => {
    const db = makeDb({
      pt_session_gcal_deletes: [{ id: "d1", google_event_id: "E-own", google_calendar_id: "primary", gcal_account: `own:${HOST}`, attempts: 0 }],
    });
    const r = await syncPtSessionsToGoogle(db as any);
    expect(calls).toHaveLength(0);
    expect(r.removed).toBe(0);
    expect(db.rows("pt_session_gcal_deletes")).toHaveLength(0);
    expect(console.warn).toHaveBeenCalled();
  });

  it("a token that won't refresh is put back with a try counted (it stops after five)", async () => {
    const db = makeDb({
      pt_session_gcal_deletes: [{ id: "d1", google_event_id: "E-own", google_calendar_id: "primary", gcal_account: `own:${HOST}`, attempts: 3 }],
      google_calendar_connections: [connection(HOST, { token_expires_at: new Date(Date.now() - 60_000).toISOString() })],
    });
    await syncPtSessionsToGoogle(db as any);
    expect(calls).toHaveLength(0);
    expect(db.rows("pt_session_gcal_deletes")).toEqual([
      expect.objectContaining({ google_event_id: "E-own", gcal_account: `own:${HOST}`, attempts: 4 }),
    ]);
  });
});

describe("an owner that couldn't be read never sends a call through the workspace (#18)", () => {
  it("ownerCoachIds throws on a failed read instead of answering 'no owner'", async () => {
    const db = makeDb();
    db.failRead.add("business_owners");
    await expect(ownerCoachIds(db)).rejects.toThrow(/business owner/);
    const db2 = makeDb();
    db2.failRead.add("coaches");
    await expect(ownerCoachIds(db2)).rejects.toThrow(/coach record/);
    expect(await ownerCoachIds(makeDb({ business_owners: [] }))).toEqual(new Set());
  });

  it("a coach's connection that couldn't be read is an error, never 'not connected'", async () => {
    const db = makeDb();
    db.failRead.add("google_calendar_connections");
    await expect(ownGoogleFor(db, HOST, new Set())).rejects.toThrow(/Google connection/);
  });

  it("a host's Meet waits for the next run, released and not counted; a session already on a calendar goes on", async () => {
    const db = makeDb({
      pt_sessions: [
        session({ meeting_method: "meet", wants_meet: true }),
        session({ id: "pt-2", host_coach_id: null, meeting_method: null, google_event_id: "E9", google_calendar_id: "jf-cal@group" }),
        session({ id: "pt-3", host_coach_id: null, meeting_method: null }),
      ],
      google_calendar_connections: [connection(HOST)],
    });
    db.failRead.add("business_owners");
    const r = await syncPtSessionsToGoogle(db as any);
    expect(calls).toEqual([expect.objectContaining({ method: "PATCH", own: false })]);
    expect(calls[0].url).toContain("/events/E9");
    expect(r.updated).toBe(1);
    for (const id of ["pt-1", "pt-3"])
      expect(row(db, id)).toMatchObject({ gcal_dirty: true, gcal_attempts: 0, gcal_claimed_at: null, google_event_id: null });
  });

  it("the Google connections failing to read holds them the same way", async () => {
    const db = makeDb({ pt_sessions: [session({ meeting_method: "phone" })] });
    db.failRead.add("google_calendar_connections");
    await syncPtSessionsToGoogle(db as any);
    expect(calls).toHaveLength(0);
    expect(row(db)).toMatchObject({ gcal_dirty: true, gcal_attempts: 0, gcal_claimed_at: null });
  });
});
