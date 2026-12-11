/**
 * Calls & Meetings: booking a call (Dec 2 2026). The pure rules in
 * src/lib/coaching-sessions/methods.ts (methods, settings, who can host a
 * Meet, open times, how sure a Google event is a call) and the booking flow in
 * booking.ops.server.ts run on an in-memory database: one booking and one
 * meeting however many taps, never a credit or a training type, only the
 * admin books for another coach, a Meet never silently from the owner's
 * account, and what it says it did is read back.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";
import { wallTimeToUtc } from "@/lib/schedule-time";
import {
  bookingLocation,
  callConfidence,
  cleanSettings,
  clearOfBusy,
  coachPhoneVisible,
  defaultMethod,
  DEFAULT_MEETING_SETTINGS,
  hm,
  isHttpsUrl,
  isoWeekday,
  joinInfo,
  meetHostCheck,
  methodOf,
  openSlots,
  settingsOf,
  slotsByDay,
  suggestedSlots,
  zoneOf,
} from "@/lib/coaching-sessions/methods";

/* ───────────────────────────── methods.ts ───────────────────────────── */

describe("a coach's way of meeting", () => {
  it("a missing row is the defaults, and stored values are read cleanly", () => {
    expect(settingsOf(null)).toEqual(DEFAULT_MEETING_SETTINGS);
    const s = settingsOf({
      preferred_method: "phone",
      default_minutes: 20,
      durations: [60, 15, 15, 300, "x"],
      day_start: "08:30:00",
      day_end: "16:00:00",
      work_days: [5, 1, 9, 3],
      custom_url: "http://not-secure.example.com",
      timezone: "Not/AZone",
      phone_direction: "client_calls",
      business_phone: "  204 555 0100 ",
    });
    expect(s.preferredMethod).toBe("phone");
    expect(s.durations).toEqual([15, 20, 60]); // the usual length is always one of them
    expect(s.dayStart).toBe("08:30");
    expect(s.dayEnd).toBe("16:00");
    expect(s.workDays).toEqual([1, 3, 5]);
    expect(s.customUrl).toBeNull(); // https only
    expect(s.timezone).toBeNull();
    expect(s.businessPhone).toBe("204 555 0100");
    expect(s.phoneDirection).toBe("client_calls");
    // a day that ends before it starts reads as the default day
    expect(settingsOf({ day_start: "17:00", day_end: "09:00" })).toMatchObject({ dayStart: "09:00", dayEnd: "17:00" });
  });

  it("checks what a coach saves, in plain words", () => {
    const bad = cleanSettings({ customUrl: "zoom.us/j/1", preferredMethod: "custom", dayStart: "17:00", dayEnd: "09:00", workDays: [], businessPhone: "12" });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.problems.join(" ")).toMatch(/https:\/\//);
      expect(bad.problems.join(" ")).toMatch(/end after it starts/);
      expect(bad.problems.join(" ")).toMatch(/at least one day/);
      expect(bad.problems.join(" ")).toMatch(/phone number/);
      for (const p of bad.problems) expect(p).not.toMatch(/—/);
    }
    const good = cleanSettings({ preferredMethod: "custom", customUrl: "https://zoom.us/j/123", defaultMinutes: 25, durations: [15, 30], timezone: "America/Edmonton" });
    expect(good.ok).toBe(true);
    if (good.ok) {
      expect(good.settings.durations).toEqual([15, 25, 30]);
      expect(good.settings.timezone).toBe("America/Edmonton");
    }
    expect(cleanSettings({ preferredMethod: "custom" }).ok).toBe(false); // a link to meet by
  });

  it("defaults to Meet unless the coach prefers another way they can actually use", () => {
    expect(defaultMethod(null)).toBe("meet");
    expect(defaultMethod({ preferredMethod: "phone", customUrl: null })).toBe("phone");
    expect(defaultMethod({ preferredMethod: "custom", customUrl: null })).toBe("meet");
    expect(defaultMethod({ preferredMethod: "custom", customUrl: "https://x.example.com" })).toBe("custom");
  });

  it("reads times and links strictly", () => {
    expect(hm("9:05")).toBe("09:05");
    expect(hm("25:00")).toBeNull();
    expect(isHttpsUrl("https://meet.google.com/abc-defg-hij")).toBe(true);
    expect(isHttpsUrl("javascript:alert(1)")).toBe(false);
    expect(isHttpsUrl("https://localhost")).toBe(false);
    expect(zoneOf({ timezone: null }, "America/Edmonton")).toBe("America/Edmonton");
    expect(zoneOf({ timezone: null })).toBe("America/Winnipeg");
  });
});

describe("how a booked call happens", () => {
  it("the stored method wins; an older booking is read from what it has", () => {
    expect(methodOf({ meeting_method: "phone", wants_meet: true })).toBe("phone");
    expect(methodOf({ wants_meet: true })).toBe("meet");
    expect(methodOf({ meet_link: "https://meet.google.com/x" })).toBe("meet");
    expect(methodOf({ join_url: "https://zoom.us/j/1" })).toBe("custom");
    expect(methodOf({ booking_cards: { location_mode: "phone" } })).toBe("phone");
    expect(methodOf({ location: "Phone call · 204 555 0100" })).toBe("phone");
    expect(methodOf({ location: "Video call (Google Meet)" })).toBe("meet");
    expect(methodOf({ location: "800 Vaughan Ave" })).toBe("in_person");
    expect(methodOf({})).toBeNull();
  });

  it("joins a Meet by its link, a custom call by the coach's link, a phone call by who dials", () => {
    expect(joinInfo({ meeting_method: "meet", meet_link: "https://meet.google.com/a" }, null, null)).toMatchObject({ kind: "meet", url: "https://meet.google.com/a" });
    expect(joinInfo({ meeting_method: "meet" }, null, null).url).toBeNull(); // Google still making it
    expect(joinInfo({ meeting_method: "custom", join_url: "https://zoom.us/j/9" }, null, null)).toMatchObject({ url: "https://zoom.us/j/9" });
    // the client calls: the coach's number only when they may see it (null when call access is off)
    expect(joinInfo({ meeting_method: "phone", phone_direction: "client_calls" }, null, "204 555 0100")).toMatchObject({ phone: "204 555 0100", who: "client_calls" });
    expect(joinInfo({ meeting_method: "phone", phone_direction: "client_calls" }, null, null).phone).toBeNull();
    // the coach calls: the client is told so, the coach sees the client's number
    expect(joinInfo({ meeting_method: "phone", phone_direction: "coach_calls" }, null, "204 555 0100", { coachName: "Jared" })).toMatchObject({ label: "Jared calls you", phone: null });
    expect(joinInfo({ meeting_method: "phone" }, null, null, { audience: "coach", clientPhone: "431 555 0199" })).toMatchObject({ phone: "431 555 0199", who: "coach_calls" });
    expect(joinInfo({ meeting_method: "in_person" }, { phoneDirection: "coach_calls", customUrl: null, inPersonLocation: "Iron Image Gym" }, null).label).toBe("Iron Image Gym");
  });

  it("the place a client reads never shows a number they aren't allowed to see", () => {
    expect(coachPhoneVisible({ coach_call_access_enabled: false, coach_sms_access_enabled: false })).toBe(false);
    expect(coachPhoneVisible({ coach_sms_access_enabled: true })).toBe(true);
    expect(bookingLocation({ method: "phone", phoneDirection: "client_calls", coachPhone: "204 555 0100", coachPhoneVisible: false })).toBe("Phone call");
    expect(bookingLocation({ method: "phone", phoneDirection: "client_calls", coachPhone: "204 555 0100", coachPhoneVisible: true })).toBe("Phone call · call 204 555 0100");
    expect(bookingLocation({ method: "phone", phoneDirection: "coach_calls", clientPhone: "431 555 0199" })).toBe("Phone call · 431 555 0199");
    expect(bookingLocation({ method: "meet" })).toBe("Video call (Google Meet)");
    expect(bookingLocation({ method: "custom", joinUrl: "https://zoom.us/j/1" })).toBe("Video call · https://zoom.us/j/1");
    expect(bookingLocation({ method: "in_person", settings: { inPersonLocation: "Iron Image Gym" } })).toBe("Iron Image Gym");
  });
});

describe("who can host a Meet", () => {
  it("the owner through the workspace; anyone else only through their own Google, never the owner's", () => {
    expect(meetHostCheck({ hostCoachId: "owner", ownerCoachId: "owner", connection: null })).toEqual({ ok: true, via: "workspace" });
    expect(meetHostCheck({ hostCoachId: "owner", ownerCoachId: "owner", connection: null, workspace: false })).toMatchObject({ ok: false, code: "workspace_off" });
    expect(meetHostCheck({ hostCoachId: "b", ownerCoachId: "owner", connection: { hasRefreshToken: true } })).toEqual({ ok: true, via: "own" });
    const no = meetHostCheck({ hostCoachId: "b", ownerCoachId: "owner", connection: { hasRefreshToken: false }, hostName: "Fionna" });
    expect(no.ok).toBe(false);
    if (!no.ok) {
      expect(no.code).toBe("not_connected");
      expect(no.reason).toMatch(/^Fionna hasn't connected their own Google/);
      expect(no.reason).toMatch(/phone call/);
    }
    expect(meetHostCheck({ hostCoachId: null, ownerCoachId: "owner", connection: null }).ok).toBe(false);
  });
});

describe("open times", () => {
  const base = { workDays: [1, 2, 3, 4, 5], dayStart: "09:00", dayEnd: "12:00", bufferMinutes: 10 };
  // Monday Dec 7 2026, 06:00 UTC
  const now = new Date("2026-12-07T06:00:00Z");

  it("weekdays only, within the coach's hours, in their zone", () => {
    expect(isoWeekday("2026-12-07")).toBe(1);
    expect(isoWeekday("2026-12-13")).toBe(7);
    const slots = openSlots({ settings: base, tz: "UTC", minutes: 30, busy: [], now, days: 7 });
    const days = slotsByDay(slots).map((d) => d.date);
    expect(days).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]);
    expect(slots[0]).toMatchObject({ date: "2026-12-07", time: "09:00", startsAt: "2026-12-07T09:00:00.000Z" });
    expect(slots.filter((s) => s.date === "2026-12-07").map((s) => s.time)).toEqual(["09:00", "09:30", "10:00", "10:30", "11:00", "11:30"]);
    // the same wall times in Edmonton
    const ed = openSlots({ settings: base, tz: "America/Edmonton", minutes: 30, busy: [], now, days: 1 });
    expect(ed[0]!.startsAt).toBe(wallTimeToUtc("2026-12-07", "09:00", "America/Edmonton").toISOString());
  });

  it("clear of what's booked by the buffer, and never too soon", () => {
    const busy = [{ start: Date.parse("2026-12-07T10:00:00Z"), end: Date.parse("2026-12-07T10:30:00Z") }];
    const times = openSlots({ settings: base, tz: "UTC", minutes: 30, busy, now, days: 1 }).map((s) => s.time);
    // 09:30 ends at 10:00, inside the 10-minute buffer; 10:30 starts inside it too
    expect(times).toEqual(["09:00", "11:00", "11:30"]);
    expect(clearOfBusy(Date.parse("2026-12-07T09:00:00Z"), 30, busy, 10)).toBe(true);
    expect(clearOfBusy(Date.parse("2026-12-07T09:30:00Z"), 30, busy, 10)).toBe(false);
    const later = openSlots({ settings: base, tz: "UTC", minutes: 30, busy: [], now: new Date("2026-12-07T09:40:00Z"), days: 1 }).map((s) => s.time);
    expect(later[0]).toBe("11:00"); // an hour's notice
  });

  it("a few one-tap times: the first sensible one on each of the next days", () => {
    const early = { ...base, dayStart: "07:00" };
    const picks = suggestedSlots(openSlots({ settings: early, tz: "UTC", minutes: 30, busy: [], now, days: 7 }), 3);
    expect(picks.map((p) => `${p.date} ${p.time}`)).toEqual(["2026-12-07 09:00", "2026-12-08 09:00", "2026-12-09 09:00"]);
  });
});

describe("calls already in Google", () => {
  it("a call by its words or Meet link, named surely, is high; a training title is low", () => {
    expect(callConfidence({ summary: "Call with Marc Asugui", hasMeet: false, matchedBy: "full_name" })).toBe("high");
    expect(callConfidence({ summary: "Marc", hasMeet: true, matchedBy: "email" })).toBe("high");
    expect(callConfidence({ summary: "Marc check-in", hasMeet: false, matchedBy: "first_name" })).toBe("medium");
    expect(callConfidence({ summary: "Marc PT session", hasMeet: false, matchedBy: "full_name" })).toBe("low");
    expect(callConfidence({ summary: "Marc", hasMeet: false, matchedBy: "first_name" })).toBe("low");
  });
});

describe("which account the session sync writes a call to", () => {
  it("the workspace for the owner and every older booking; the host's own Google for theirs; a Meet for nobody's is refused", async () => {
    const { syncRoute } = await vi.importActual<typeof import("@/lib/pt-session-gcal.server")>("@/lib/pt-session-gcal.server");
    const hosts = { owners: new Set(["owner"]), ownHosts: new Set(["b"]), known: true };
    expect(syncRoute({ host_coach_id: "owner", meeting_method: "meet" }, hosts)).toBe("workspace");
    expect(syncRoute({ host_coach_id: "b", meeting_method: null }, hosts)).toBe("workspace"); // from before methods were stored
    expect(syncRoute({ host_coach_id: "b", meeting_method: "meet" }, hosts)).toBe("own");
    expect(syncRoute({ host_coach_id: "b", meeting_method: "meet", booked_via: "google_calendar" }, hosts)).toBe("workspace");
    expect(syncRoute({ host_coach_id: "c", meeting_method: "meet" }, hosts)).toBe("refuse_meet");
    expect(syncRoute({ host_coach_id: "c", meeting_method: "phone" }, hosts)).toBe("workspace");
    expect(syncRoute({ host_coach_id: "c", meeting_method: "meet" }, { ...hosts, known: false })).toBe("workspace");
  });
});

/* ───────────────────────────── The booking flow ───────────────────────────── */

const roles: Record<string, string[]> = {};
const events: Array<{ action: string; sessionId: string; detail?: any }> = [];
const formSends: Array<{ sessionId: string; formId: string }> = [];
const syncs: number[] = [];
let db: BookingDb;

class BookingDb extends FakeDb {
  async rpc(name?: string, args?: any): Promise<any> {
    if (name === "has_role") return { data: (roles[args._user_id] ?? []).includes(args._role), error: null };
    return { data: null, error: null };
  }
  clash(t: string, row: Record<string, any>, except?: Record<string, any>) {
    // one meeting per booking (coaching_sessions_one_per_booking)
    if (t === "coaching_sessions" && row.pt_session_id && row.status !== "cancelled")
      return this.rows(t).find((r) => r !== except && r.pt_session_id === row.pt_session_id && r.status !== "cancelled") ?? null;
    // a held time excludes an overlapping hold (booking_slot_claims_no_overlap)
    if (t === "booking_slot_claims")
      return this.rows(t).find((r) => r !== except && Date.parse(r.starts_at) < Date.parse(row.ends_at) && Date.parse(r.ends_at) > Date.parse(row.starts_at)) ?? null;
    return super.clash(t, row, except);
  }
}

// Calls & Meetings ships behind CALLS_MEETINGS_RELEASED (off until its schema is in):
// these tests cover the feature as it behaves once it's released.
vi.mock("@/lib/coaching-sessions/release", async (orig) => ({
  ...(await orig<typeof import("@/lib/coaching-sessions/release")>()),
  CALLS_MEETINGS_RELEASED: true,
  requireMeetingRelease: () => {},
  meetingProjection: (columns: string) => columns,
}));
vi.mock("@/lib/coaching-sessions/sessions.server", () => ({
  admin: async () => db,
  assertReach: async (_s: any, userId: string, clientId: string) => {
    const ok = (roles[userId] ?? []).includes("admin") || (userId === "coach-b-user" && clientId === "client-b") || (userId === "owner-user" && clientId !== "client-b");
    if (!ok) throw new Error("Coach access required");
  },
  logSessionEvent: async (_sb: any, e: any) => void events.push({ action: e.action, sessionId: e.sessionId, detail: e.detail }),
}));
vi.mock("@/lib/coaching-sessions/meetings.server", () => ({
  autoPrepare: async (_db: any, sb: any, pt: any, opts: any) => {
    const { data: has } = await sb.from("coaching_sessions").select("id").eq("pt_session_id", pt.id).neq("status", "cancelled").limit(1);
    if (has?.length) return has[0].id;
    const { data: row } = await sb
      .from("coaching_sessions")
      .insert({ client_id: pt.client_id, pt_session_id: pt.id, status: "ready", auto_prepared: true, coach_user_id: opts.coachUserId ?? null, live: {}, scheduled_at: pt.starts_at })
      .select("id")
      .single();
    return row.id;
  },
  coachUserOfBooking: async () => null,
}));
vi.mock("@/lib/coaching-sessions/forms.ops.server", () => ({
  linkMeetingForm: async (_c: any, d: any) => {
    formSends.push({ sessionId: d.sessionId, formId: d.formId });
    const { data: row } = await db.from("coaching_session_forms").insert({ session_id: d.sessionId, form_id: d.formId, status: "sent", sent_at: new Date().toISOString(), source: "native", kind: "sent" }).select("id").single();
    return { linkId: row.id, already: false, sent: true, messageId: "m1" };
  },
}));
vi.mock("@/lib/pt-session-gcal.server", () => ({
  // the database's triggers and the sync, as far as booking reads them back: starts_at worked out,
  // a Meet link made for a Meet in the workspace, the row clean
  syncPtSessionsToGoogle: async (sb: any) => {
    syncs.push(Date.now());
    for (const r of sb.rows("pt_sessions")) {
      if (!r.gcal_dirty) continue;
      r.google_event_id = `ev-${r.id}`;
      if (r.wants_meet) r.meet_link = `https://meet.google.com/${r.id}`;
      r.gcal_dirty = false;
    }
    return { claimed: 0, created: 0, updated: 0, removed: 0, failed: 0 };
  },
  listGoogleBusy: async () => ({ checked: true, items: [] }),
}));
vi.mock("@/lib/google-cal.server", () => ({ workspaceCalendarConfigured: () => true }));

/** pt_sessions as the database writes them: starts_at / ends_at from the wall time, dirty for the sync. */
class PtTriggers extends BookingDb {
  from(t: string) {
    const q: any = super.from(t);
    if (t !== "pt_sessions") return q;
    const insert = q.insert.bind(q);
    q.insert = (r: any) => {
      const rows = (Array.isArray(r) ? r : [r]).map((x: any) => {
        const startsAt = wallTimeToUtc(x.session_date, String(x.start_time).slice(0, 5), x.timezone).toISOString();
        const endsAt = wallTimeToUtc(x.session_date, String(x.end_time).slice(0, 5), x.timezone).toISOString();
        return { gcal_dirty: true, ...x, start_time: `${String(x.start_time).slice(0, 5)}:00`, starts_at: startsAt, ends_at: endsAt };
      });
      return insert(rows);
    };
    return q;
  }
}

const day = (offset: number) => {
  const d = new Date(Date.now() + offset * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Winnipeg", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
};

function seed() {
  for (const k of Object.keys(roles)) delete roles[k];
  roles["owner-user"] = ["admin", "coach"];
  roles["coach-b-user"] = ["coach"];
  events.length = 0;
  formSends.length = 0;
  syncs.length = 0;
  db = new PtTriggers({
    business_owners: [{ user_id: "owner-user" }],
    coaches: [
      { id: "owner", user_id: "owner-user", full_name: "Jared McIntyre", phone: "204 555 0100", status: "Active", archived: false },
      { id: "coach-b", user_id: "coach-b-user", full_name: "Fionna Coach", phone: null, status: "Active", archived: false },
    ],
    clients: [
      { id: "client-a", full_name: "Marc Asugui", first_name: "Marc", phone: "431 555 0199", assigned_coach_id: "owner", coach_call_access_enabled: false, coach_sms_access_enabled: false, archived: false, timezone: "America/Winnipeg" },
      { id: "client-b", full_name: "Devin Buth", first_name: "Devin", phone: null, assigned_coach_id: "coach-b", coach_call_access_enabled: true, archived: false, timezone: "America/Winnipeg" },
    ],
    booking_cards: [
      { id: "card-general", slug: "general-call", name: "General Call", session_type: "Consultation", is_active: true, uses_credit: false, location_mode: "video", duration_options: [15, 30, 45, 60], timezone: "America/Winnipeg", reminders_enabled: true, send_confirmation_email: true },
      { id: "card-pt", name: "1:1 Training", session_type: "Personal Training Session", is_active: true, uses_credit: true, location_mode: "in_person" },
    ],
    coach_meeting_settings: [],
    google_calendar_connections: [],
    pt_sessions: [],
    appointments: [],
    coaching_sessions: [],
    coaching_session_forms: [],
    meeting_suggestions: [{ id: "sug-1", client_id: "client-a", status: "open" }],
    booking_slot_claims: [],
  });
}

beforeEach(seed);
// the modules the booking loads on demand, loaded once up front (two first loads at once can race in the test runner)
beforeAll(async () => {
  await Promise.all([
    import("@/lib/google-cal.server"),
    import("@/lib/pt-session-gcal.server"),
    import("@/lib/coaching-sessions/meetings.server"),
    import("@/lib/coaching-sessions/forms.ops.server"),
    import("@/lib/booking-types"),
    import("@/lib/coaching-sessions/booking.ops.server"),
  ]);
});

const owner = () => ({ supabase: db, userId: "owner-user" });
const coachB = () => ({ supabase: db, userId: "coach-b-user" });
const ops = () => import("@/lib/coaching-sessions/booking.ops.server");
const book = (over: Record<string, unknown> = {}) => ({
  clientId: "client-a",
  date: day(2),
  startTime: "10:00",
  minutes: 30,
  method: "meet" as const,
  key: "key-123456",
  ...over,
});

describe("booking a call", () => {
  it("one booking on General Call (no credit), one meeting, the Meet link read back", async () => {
    const o = await ops();
    const r = await o.bookMeeting(owner(), book({ purpose: "Progress review", suggestionId: "sug-1" }));
    const pts = db.rows("pt_sessions");
    expect(pts).toHaveLength(1);
    expect(pts[0]).toMatchObject({
      booking_card_id: "card-general",
      session_type: "Consultation",
      uses_credit: false,
      host_coach_id: "owner",
      meeting_method: "meet",
      wants_meet: true,
      booked_via: null,
      location: "Video call (Google Meet)",
      timezone: "America/Winnipeg",
    });
    expect(r.verified).toEqual({ booked: true, meetLink: true, form: false, meeting: true });
    expect(r.meet.status).toBe("ready");
    expect(r.meetLink).toBe(`https://meet.google.com/${pts[0].id}`);
    const meetings = db.rows("coaching_sessions");
    expect(meetings).toHaveLength(1);
    expect(meetings[0]).toMatchObject({ pt_session_id: pts[0].id, coach_user_id: "owner-user", purpose: "Progress review", suggestion_id: "sug-1" });
    expect(db.rows("meeting_suggestions")[0]).toMatchObject({ status: "booked", session_id: meetings[0].id });
    expect(events.map((e) => e.action)).toContain("booked_call");
    expect(db.rows("booking_slot_claims")).toHaveLength(0); // the hold is let go
  });

  it("a double tap books once", async () => {
    const o = await ops();
    const [a, b] = await Promise.all([o.bookMeeting(owner(), book()), o.bookMeeting(owner(), book())]);
    expect(db.rows("pt_sessions")).toHaveLength(1);
    expect(db.rows("coaching_sessions")).toHaveLength(1);
    expect(a.ptSessionId).toBe(b.ptSessionId);
    expect([a.existing, b.existing].sort()).toEqual([false, true]);
  });

  it("only the admin books a call another coach hosts", async () => {
    const o = await ops();
    await expect(o.bookMeeting(coachB(), book({ clientId: "client-b", hostCoachId: "owner", method: "phone" }))).rejects.toThrow(/Only the admin/);
    // a coach books their own client, hosted by themselves
    const r = await o.bookMeeting(coachB(), book({ clientId: "client-b", method: "phone" }));
    expect(db.rows("pt_sessions").find((p) => p.id === r.ptSessionId)).toMatchObject({ host_coach_id: "coach-b", meeting_method: "phone", wants_meet: false });
    // and can't reach someone else's client at all
    await expect(o.bookMeeting(coachB(), book({ method: "phone" }))).rejects.toThrow(/Coach access required/);
  });

  it("a Meet for a coach who hasn't connected their own Google is refused, never made in the owner's account", async () => {
    const o = await ops();
    await expect(o.bookMeeting(owner(), book({ clientId: "client-b", hostCoachId: "coach-b" }))).rejects.toThrow(/Fionna Coach hasn't connected their own Google/);
    expect(db.rows("pt_sessions")).toHaveLength(0);
    // once they have, it's theirs
    db.rows("google_calendar_connections").push({ coach_id: "coach-b", refresh_token: "rt", google_account_email: "fionna@example.com" });
    const r = await o.bookMeeting(owner(), book({ clientId: "client-b", hostCoachId: "coach-b", startTime: "11:00" }));
    expect(db.rows("pt_sessions")[0]).toMatchObject({ host_coach_id: "coach-b", meeting_method: "meet" });
    expect(db.rows("coaching_sessions")[0].coach_user_id).toBe("coach-b-user");
    expect(r.verified.booked).toBe(true);
  });

  it("a phone call: who dials, the coach's number only where the client may see it", async () => {
    const o = await ops();
    // client calls in, but there's no business phone: Fionna has none
    await expect(o.bookMeeting(coachB(), book({ clientId: "client-b", method: "phone", phoneDirection: "client_calls" }))).rejects.toThrow(/business phone/);
    // Marc can't see Jared's number (call access off): booked, and said so; the place holds no number
    const r = await o.bookMeeting(owner(), book({ method: "phone", phoneDirection: "client_calls" }));
    expect(r.notes.join(" ")).toMatch(/won't see your number/);
    expect(db.rows("pt_sessions")[0]).toMatchObject({ location: "Phone call", phone_direction: "client_calls" });
    expect(r.meet.status).toBe("not_needed");
  });

  it("a custom link has to be https, and in person takes the coach's place", async () => {
    const o = await ops();
    await expect(o.bookMeeting(owner(), book({ method: "custom", joinUrl: "http://zoom.us/j/1" }))).rejects.toThrow(/https/);
    await o.bookMeeting(owner(), book({ method: "custom", joinUrl: "https://zoom.us/j/1" }));
    expect(db.rows("pt_sessions")[0]).toMatchObject({ join_url: "https://zoom.us/j/1", wants_meet: false, meeting_method: "custom" });
    db.rows("coach_meeting_settings").push({ coach_id: "owner", in_person_location: "Iron Image Gym" });
    await o.bookMeeting(owner(), book({ method: "in_person", startTime: "13:00" }));
    expect(db.rows("pt_sessions")[1]).toMatchObject({ location: "Iron Image Gym", meeting_method: "in_person" });
  });

  it("a time that's passed is refused", async () => {
    const o = await ops();
    await expect(o.bookMeeting(owner(), book({ date: day(-1) }))).rejects.toThrow(/passed/);
  });

  it("a presentation made ahead goes on the booking; no second meeting is made", async () => {
    db.rows("coaching_sessions").push({ id: "pres-1", client_id: "client-a", status: "ready", pt_session_id: null, purpose: "Competition prep", deck: { v: 1 }, live: {} });
    const o = await ops();
    const r = await o.bookMeeting(owner(), book({ sessionId: "pres-1", formId: "form-1" }));
    const meetings = db.rows("coaching_sessions");
    expect(meetings).toHaveLength(1);
    expect(meetings[0]).toMatchObject({ id: "pres-1", pt_session_id: r.ptSessionId, purpose: "Competition prep" });
    expect(r.sessionId).toBe("pres-1");
    expect(formSends).toEqual([{ sessionId: "pres-1", formId: "form-1" }]);
    expect(r.verified.form).toBe(true);
    // another client's meeting can't be attached
    db.rows("coaching_sessions").push({ id: "pres-b", client_id: "client-b", status: "ready", pt_session_id: null, live: {} });
    await expect(o.bookMeeting(owner(), book({ sessionId: "pres-b", startTime: "14:00" }))).rejects.toThrow(/isn't this client's/);
  });

  it("linking a presentation to an existing booking steps an untouched meeting aside, never a coach's", async () => {
    const o = await ops();
    db.rows("pt_sessions").push({ id: "pt-9", client_id: "client-a", status: "Scheduled", session_type: "Consultation", starts_at: new Date(Date.now() + 86_400_000).toISOString() });
    db.rows("coaching_sessions").push({ id: "auto-1", client_id: "client-a", status: "ready", pt_session_id: "pt-9", auto_prepared: true, coach_reviewed_at: null, deck: null, live: {} });
    db.rows("coaching_sessions").push({ id: "pres-2", client_id: "client-a", status: "ready", pt_session_id: null, live: {} });
    const r = await o.linkBooking(owner(), { sessionId: "pres-2", ptSessionId: "pt-9" });
    expect(r.sessionId).toBe("pres-2");
    expect(db.rows("coaching_sessions").find((m) => m.id === "auto-1")!.status).toBe("cancelled");
    expect(db.rows("coaching_sessions").find((m) => m.id === "pres-2")!.pt_session_id).toBe("pt-9");
    // one the coach worked on stays, and the link is refused
    db.rows("coaching_sessions").push({ id: "pres-3", client_id: "client-a", status: "ready", pt_session_id: null, live: {} });
    db.rows("pt_sessions").push({ id: "pt-10", client_id: "client-a", status: "Scheduled", session_type: "Consultation" });
    db.rows("coaching_sessions").push({ id: "mine", client_id: "client-a", status: "ready", pt_session_id: "pt-10", auto_prepared: true, coach_reviewed_at: new Date().toISOString(), live: {} });
    await expect(o.linkBooking(owner(), { sessionId: "pres-3", ptSessionId: "pt-10" })).rejects.toThrow(/already has its own meeting/);
    // a training booking is never a call
    db.rows("pt_sessions").push({ id: "pt-train", client_id: "client-a", status: "Scheduled", session_type: "Personal Training Session" });
    await expect(o.linkBooking(owner(), { sessionId: "pres-3", ptSessionId: "pt-train" })).rejects.toThrow(/training/);
  });

  it("a retry of a booking that took a presentation answers with that booking, never an error", async () => {
    db.rows("coaching_sessions").push({ id: "pres-r", client_id: "client-a", status: "ready", pt_session_id: null, purpose: "Competition prep", deck: { v: 1 }, live: {} });
    const o = await ops();
    const first = await o.bookMeeting(owner(), book({ sessionId: "pres-r" }));
    expect(first.existing).toBe(false);
    // the answer was lost (a timeout, a Cleo card run again): the same request again
    const again = await o.bookMeeting(owner(), book({ sessionId: "pres-r" }));
    expect(again).toMatchObject({ existing: true, ptSessionId: first.ptSessionId, sessionId: "pres-r" });
    expect(again.verified.booked).toBe(true);
    expect(db.rows("pt_sessions")).toHaveLength(1);
    expect(db.rows("coaching_sessions").filter((m) => m.status !== "cancelled")).toHaveLength(1);
    // a different call for a meeting already booked is still refused
    await expect(o.bookMeeting(owner(), book({ sessionId: "pres-r", startTime: "15:00" }))).rejects.toThrow(/already booked/);
    expect(db.rows("pt_sessions")).toHaveLength(1);
  });

  it("a call's own meeting that already asked the client something never steps aside for a presentation", async () => {
    const o = await ops();
    const starts = new Date(Date.now() + 86_400_000).toISOString();
    // its pre-call questions went out (the day-before message)
    db.rows("pt_sessions").push({ id: "pt-q", client_id: "client-a", status: "Scheduled", session_type: "Consultation", starts_at: starts });
    db.rows("coaching_sessions").push({ id: "auto-q", client_id: "client-a", status: "ready", pt_session_id: "pt-q", auto_prepared: true, coach_reviewed_at: null, deck: null, live: {}, questionnaire: { sent_at: new Date().toISOString(), auto: true } });
    db.rows("coaching_sessions").push({ id: "pres-q", client_id: "client-a", status: "ready", pt_session_id: null, live: {} });
    await expect(o.linkBooking(owner(), { sessionId: "pres-q", ptSessionId: "pt-q" })).rejects.toThrow(/already has its own meeting/);
    expect(db.rows("coaching_sessions").find((m) => m.id === "auto-q")!.status).toBe("ready");
    expect(db.rows("coaching_sessions").find((m) => m.id === "pres-q")!.pt_session_id).toBeNull();
    // a form linked to it: the same
    db.rows("pt_sessions").push({ id: "pt-f", client_id: "client-a", status: "Scheduled", session_type: "Consultation", starts_at: starts });
    db.rows("coaching_sessions").push({ id: "auto-f", client_id: "client-a", status: "ready", pt_session_id: "pt-f", auto_prepared: true, coach_reviewed_at: null, deck: null, live: {}, questionnaire: null });
    db.rows("coaching_session_forms").push({ id: "link-f", session_id: "auto-f", form_id: "form-x", status: "sent", source: "native", kind: "sent" });
    await expect(o.linkBooking(owner(), { sessionId: "pres-q", ptSessionId: "pt-f" })).rejects.toThrow(/forms on it/);
    expect(db.rows("coaching_sessions").find((m) => m.id === "auto-f")!.status).toBe("ready");
    // a form taken off it no longer counts: then it's untouched and steps aside
    db.rows("coaching_session_forms").find((l) => l.id === "link-f")!.status = "cancelled";
    const r = await o.linkBooking(owner(), { sessionId: "pres-q", ptSessionId: "pt-f" });
    expect(r.sessionId).toBe("pres-q");
    expect(db.rows("coaching_sessions").find((m) => m.id === "auto-f")!.status).toBe("cancelled");
  });
});

describe("booking options and settings", () => {
  it("open times leave out the host's own bookings; the admin sees every coach who can host", async () => {
    const o = await ops();
    const date = day(1);
    db.rows("coach_meeting_settings").push({ coach_id: "owner", work_days: [1, 2, 3, 4, 5, 6, 7], day_start: "09:00", day_end: "11:00", buffer_minutes: 0, default_minutes: 30 });
    const s = wallTimeToUtc(date, "09:00", "America/Winnipeg");
    db.rows("pt_sessions").push({ id: "busy-1", client_id: "client-a", host_coach_id: "owner", status: "Scheduled", starts_at: s.toISOString(), ends_at: new Date(s.getTime() + 60 * 60_000).toISOString() });
    // another coach's booking at the same time doesn't take the owner's time
    db.rows("pt_sessions").push({ id: "busy-2", client_id: "client-b", host_coach_id: "coach-b", status: "Scheduled", starts_at: new Date(s.getTime() + 60 * 60_000).toISOString(), ends_at: new Date(s.getTime() + 120 * 60_000).toISOString() });
    const r = await o.getBookingOptions(owner(), { clientId: "client-a" });
    expect(r.hosts.map((h) => h.id).sort()).toEqual(["coach-b", "owner"]);
    expect(r.hostId).toBe("owner");
    expect(r.hosts.find((h) => h.id === "coach-b")!.meet.ok).toBe(false);
    expect(r.hosts.find((h) => h.id === "owner")!.meet).toEqual({ ok: true, via: "workspace" });
    const that = r.slots!.days.find((d) => d.date === date)!;
    expect(that.times.map((t) => t.time)).toEqual(["10:00", "10:30"]);
    expect(r.client).toMatchObject({ firstName: "Marc", hasPhone: true, callAccess: false });
    // a coach only ever sees themselves as host
    const b = await o.getBookingOptions(coachB(), { clientId: "client-b" });
    expect(b.hosts.map((h) => h.id)).toEqual(["coach-b"]);
  });

  it("a coach keeps their own settings; only the admin changes another's", async () => {
    const o = await ops();
    await o.saveMeetingSettings(coachB(), { settings: { preferredMethod: "phone", businessPhone: "204 555 0177", phoneDirection: "client_calls" } });
    expect(db.rows("coach_meeting_settings")[0]).toMatchObject({ coach_id: "coach-b", preferred_method: "phone", business_phone: "204 555 0177", updated_by: "coach-b-user" });
    await expect(o.saveMeetingSettings(coachB(), { coachId: "owner", settings: {} })).rejects.toThrow(/Only the admin/);
    await expect(o.saveMeetingSettings(coachB(), { settings: { customUrl: "http://x.example.com" } })).rejects.toThrow(/https/);
    const read = await o.getMeetingSettings(owner(), { coachId: "coach-b" });
    expect(read.settings.preferredMethod).toBe("phone");
    expect(read.google.kind).toBe("none");
    expect(read.coach.isOwner).toBe(false);
    const mine = await o.getMeetingSettings(owner(), {});
    expect(mine.google.kind).toBe("workspace");
    expect(mine.coaches.length).toBe(2);
  });
});
