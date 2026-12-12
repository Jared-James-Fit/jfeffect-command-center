/**
 * Cleo and Calls & Meetings (Dec 2 2026): the meetings lookup, the four
 * meeting cards (prepare, book, send a form, put a meeting on a call), who may
 * ask for them, what their words say, and that a done card says only what was
 * read back and links the work itself (cleo-meetings.ts, cleo-meetings.server.ts,
 * cleo-actions*.ts).
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLEO_ACTION_INFO, CLEO_ACTION_PARAMS, CLEO_ACTION_RULES, availableKinds, routeFor } from "@/lib/cleo-actions";
import {
  MEETING_ACTION_KINDS,
  MEETING_QUERY_PREFIXES,
  MEETING_TEMPLATE_KEYS,
  bookResult,
  bookSummary,
  deckLines,
  formInLibraryOf,
  formLines,
  howWords,
  isMeetingKind,
  linkSummary,
  meetingTitle,
  overlaps,
  planLines,
  prepareResult,
  prepareSummary,
  sendFormSummary,
  untouchedMeeting,
  whenIn,
} from "@/lib/cleo-meetings";
import { DECK_TEMPLATE_KEYS } from "@/lib/coaching-sessions/deck";
import { wallTimeToUtc } from "@/lib/schedule-time";

const coach = { isAdmin: false, isCoach: true, permissions: [] as string[] };
const finance = { isAdmin: false, permissions: ["admin.view", "payments.record", "payments.request", "tasks.manage", "discounts.manage"] };
const admin = { isAdmin: true, permissions: [] as string[] };
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("who may ask for a meeting card", () => {
  it("is client work: a coach runs it on their own client, the admin runs it, a role with no coaching never sees it", () => {
    for (const k of MEETING_ACTION_KINDS) {
      expect(CLEO_ACTION_RULES[k], k).toEqual({ need: "client", approvable: true });
      expect(routeFor(k, coach), k).toBe("run");
      expect(routeFor(k, admin), k).toBe("run");
      expect(routeFor(k, finance), k).toBe("not_allowed");
      expect(CLEO_ACTION_INFO[k].title, k).toMatch(/^[A-Z][a-z]/);
    }
    expect(availableKinds(finance).sort()).toEqual(["complete_task", "create_task", "record_payment", "send_payment_link", "update_task"]);
    expect(availableKinds(coach)).toEqual(expect.arrayContaining([...MEETING_ACTION_KINDS]));
  });

  it("knows its own kinds, and its templates are the deck's", () => {
    expect(isMeetingKind("book_meeting")).toBe(true);
    expect(isMeetingKind("book_appointment")).toBe(false);
    expect([...MEETING_TEMPLATE_KEYS].sort()).toEqual([...DECK_TEMPLATE_KEYS].sort());
  });

  it("a booking always names its host, and a custom link is https", () => {
    const base = { client_id: U(1), host_coach_id: U(2), date: "2027-01-12", time: "10:00", minutes: 30, method: "meet" };
    expect(CLEO_ACTION_PARAMS.book_meeting.safeParse(base).success).toBe(true);
    expect(CLEO_ACTION_PARAMS.book_meeting.safeParse({ ...base, host_coach_id: undefined }).success).toBe(false);
    expect(CLEO_ACTION_PARAMS.book_meeting.safeParse({ ...base, method: "custom", join_url: "http://zoom.us/j/1" }).success).toBe(false);
    expect(CLEO_ACTION_PARAMS.book_meeting.safeParse({ ...base, method: "custom", join_url: "https://zoom.us/j/1" }).success).toBe(true);
    expect(CLEO_ACTION_PARAMS.book_meeting.safeParse({ ...base, minutes: 200 }).success).toBe(false);
    expect(CLEO_ACTION_PARAMS.book_meeting.safeParse({ ...base, time: "10am" }).success).toBe(false);
  });

  it("a meeting is prepared as a call unless asked, and a form defaults to the pre-call questions", () => {
    expect(CLEO_ACTION_PARAMS.prepare_meeting.parse({ client_id: U(1), purpose: "Progress review" }).format).toBe("call");
    expect(CLEO_ACTION_PARAMS.prepare_meeting.safeParse({ client_id: U(1), purpose: "x" }).success).toBe(false);
    expect(CLEO_ACTION_PARAMS.prepare_meeting.safeParse({ client_id: U(1), purpose: "Peak", template: "nope" }).success).toBe(false);
    expect(CLEO_ACTION_PARAMS.send_meeting_form.parse({ session_id: U(3) }).form_id).toBeUndefined();
    expect(CLEO_ACTION_PARAMS.link_booking_to_meeting.safeParse({ session_id: U(3) }).success).toBe(false);
  });
});

describe("the words a meeting card uses", () => {
  it("a form is in a person's library the way the database decides", () => {
    const me = { userId: U(9), isAdmin: false };
    expect(formInLibraryOf({ owner_id: null }, me)).toBe(true);
    expect(formInLibraryOf({ owner_id: U(9) }, me)).toBe(true);
    expect(formInLibraryOf({ owner_id: U(8), shared: true }, me)).toBe(true);
    expect(formInLibraryOf({ owner_id: U(8), shared: false }, me)).toBe(false);
    expect(formInLibraryOf({ owner_id: U(8) }, { userId: U(9), isAdmin: true })).toBe(true);
    expect(formInLibraryOf({ owner_id: null, archived: true }, me)).toBe(false);
    expect(formInLibraryOf(null, { userId: U(9), isAdmin: true })).toBe(false);
  });

  it("only a plan made by itself that nobody touched steps aside", () => {
    const auto = { auto_prepared: true, status: "ready", live: { key: "k" } };
    expect(untouchedMeeting(auto)).toBe(true);
    expect(untouchedMeeting({ ...auto, coach_reviewed_at: "2026-12-01" })).toBe(false);
    expect(untouchedMeeting({ ...auto, deck: { slides: [] } })).toBe(false);
    expect(untouchedMeeting({ ...auto, coach_notes: "talk about knees" })).toBe(false);
    expect(untouchedMeeting({ ...auto, live: { notes: "x" } })).toBe(false);
    expect(untouchedMeeting({ ...auto, auto_prepared: false })).toBe(false);
    expect(untouchedMeeting({ ...auto, status: "done" })).toBe(false);
  });

  it("says how a call happens without claiming a link it doesn't have", () => {
    expect(howWords({ method: "meet", joinUrl: null })).toBe("Google Meet (no link yet)");
    expect(howWords({ method: "meet", joinUrl: "https://meet.google.com/abc" })).toBe("Google Meet (link ready)");
    expect(howWords({ method: "meet", joinUrl: "https://meet.google.com/abc", showLink: true })).toContain("https://meet.google.com/abc");
    expect(howWords({ method: "phone", phoneDirection: "client_calls" })).toBe("Phone call (they call the coach)");
    expect(howWords({ method: "phone" })).toBe("Phone call (the coach calls them)");
    expect(howWords({ method: "in_person", location: "800 Vaughan Ave" })).toBe("In person at 800 Vaughan Ave");
    expect(howWords({ method: null, location: null })).toBe("How it happens isn't set");
  });

  it("a booking card names the host, the time zone and that the Meet link comes later", () => {
    const text = bookSummary({
      clientName: "Marc Asugui",
      hostName: "Jared McIntyre",
      startIso: "2027-01-12T16:00:00Z",
      tz: "America/Winnipeg",
      minutes: 30,
      method: "meet",
      purpose: "Progress review",
      meetingTitle: "Westerns prep",
      formTitle: "Before our call",
      notes: ["It overlaps something already on Jared McIntyre's calendar."],
    });
    expect(text).toContain("Book a 30 min call with Marc Asugui");
    expect(text).toContain("Winnipeg time");
    expect(text).toContain("Host: Jared McIntyre");
    expect(text).toContain("Google makes the link once it's booked");
    expect(text).toContain('puts "Westerns prep" on this call');
    expect(text).toContain("Heads up: It overlaps");
    expect(text).toContain("Tue, Jan 12");
  });

  it("a done booking says only what was read back", () => {
    const base = { existing: false, when: "Tue, Jan 12, 10:00 a.m. (Winnipeg time)", hostName: "Jared", minutes: 30, method: "meet" as const, howLine: "Google Meet", meeting: true, form: null, notes: [] };
    const ready = bookResult({ ...base, meet: { status: "ready", reason: null } });
    expect(ready).toContain("Booked Tue, Jan 12");
    expect(ready).toContain("The Meet link is ready.");
    const pending = bookResult({ ...base, meet: { status: "pending", reason: null } });
    expect(pending).not.toContain("link is ready");
    expect(pending).toContain("still making the Meet link");
    const again = bookResult({ ...base, existing: true, meet: { status: "ready", reason: null } });
    expect(again).toContain("nothing was booked twice");
    const phone = bookResult({ ...base, method: "phone", howLine: "Phone call (the coach calls them)", meet: { status: "not_needed", reason: null }, meeting: false, form: { title: "Before our call", sent: false }, notes: ["There's no phone number on file"] });
    expect(phone).toContain("Phone call (the coach calls them).");
    expect(phone).toContain("isn't set up yet");
    expect(phone).toContain('"Before our call" didn\'t go.');
    expect(phone).toContain("There's no phone number on file.");
  });

  it("prepare, send and link cards say what they do and that nothing else happens", () => {
    const prep = prepareSummary({ clientName: "Marc", title: "Westerns", format: "call", minutes: 30, event: { title: "Westerns", date: "2027-02-08" }, priorities: ["Openers"] });
    expect(prep).toContain("a 30 min call");
    expect(prep).toContain("Nothing is booked or sent.");
    expect(prepareSummary({ clientName: "Marc", title: "Check", format: "touch_base", minutes: 10, booking: { when: "Tue" } })).toContain("Nothing is sent to them.");
    expect(prepareResult({ existing: false, title: "Westerns", points: 7, minutes: 30, booked: null })).toBe('Meeting prepared: "Westerns", a 30 min plan with 7 talking points. It isn\'t booked yet.');
    const send = sendFormSummary({ clientName: "Marc", formTitle: "Before our call", preCall: true, meetingTitle: "Westerns", when: null, why: ["No weekly check-in on file"] });
    expect(send).toContain("not booked yet");
    expect(send).toContain("It asks because: No weekly check-in on file");
    expect(linkSummary({ clientName: "Marc", meetingTitle: "Westerns", when: "Tue", how: "Phone call", replaces: true })).toContain("steps aside");
    for (const t of [prep, send]) expect(t).not.toMatch(/—/);
  });

  it("the lookup marks every point and slide for what the client sees", () => {
    const plan = planLines({ minutes: 30, objective: "Lock in openers", sections: [{ title: "Connect", minutes: 5, items: [{ text: "How was the week?", share: true, source: "coach" }, { text: "Sleep has dipped", share: false, source: "read", basis: "interpretation" }] }] });
    expect(plan[0]).toContain("Objective: Lock in openers");
    expect(plan.join("\n")).toContain("[shared, coach]");
    expect(plan.join("\n")).toContain("[private, read, interpretation]");
    expect(planLines(null)).toEqual(["Plan: none on file yet"]);
    const deck = deckLines({ template: "competition_prep", slides: [{ title: "Welcome", hidden: false }, { title: "Notes", hidden: true }], pending: [{}] }, true);
    expect(deck[0]).toContain("1 slide shown, 1 hidden; edited by the coach");
    expect(deck.join("\n")).toContain("2. Notes (hidden)");
    expect(deck.join("\n")).toContain("1 update from the plan waiting");
    const forms = formLines([{ title: "Before our call", status: "submitted", required: true, kind: "sent", sentAt: "2026-12-01T00:00:00Z", submittedAt: "2026-12-02T00:00:00Z", submissionId: U(5), updatesAvailable: true, unanswered: [] }]);
    expect(forms[1]).toContain("Submitted (required), sent 2026-12-01, answered 2026-12-02, new answers");
    expect(formLines([])).toEqual(["Forms: none linked"]);
  });

  it("small reads", () => {
    expect(meetingTitle({ event: { title: "Westerns" }, purpose: "x" })).toBe("Westerns");
    expect(meetingTitle({ purpose: " Onboarding " })).toBe("Onboarding");
    expect(meetingTitle(null)).toBe("General meeting");
    expect(overlaps(Date.parse("2027-01-12T16:00:00Z"), 30, [{ start: Date.parse("2027-01-12T16:20:00Z"), end: Date.parse("2027-01-12T17:00:00Z") }])).toBe(true);
    expect(overlaps(Date.parse("2027-01-12T16:00:00Z"), 30, [{ start: Date.parse("2027-01-12T16:30:00Z"), end: Date.parse("2027-01-12T17:00:00Z") }])).toBe(false);
    expect(whenIn("not a date", "America/Winnipeg")).toBe("an unknown time");
    expect(MEETING_QUERY_PREFIXES.map((k) => k[0])).toEqual(expect.arrayContaining(["meetings-workspace", "coaching-session", "coaching-meetings", "meeting-forms", "coaching-deck"]));
  });
});

describe("meeting cards never go through a request-bound server function", () => {
  const server = readFileSync("src/lib/cleo-meetings.server.ts", "utf8");
  it("runs the same Caller-taking operations as the app's buttons", () => {
    expect(server).not.toMatch(/\w+\(\{\s*data:/);
    expect(server).not.toMatch(/\.functions["']/);
    expect(server).toContain("ops.prepareSession(c, {");
    expect(server).toContain("booking.bookMeeting(c, {");
    expect(server).toContain("forms.linkMeetingForm(c, {");
    expect(server).toContain("booking.linkBooking(c, {");
  });
  it("the action server checks the client again on an approval and keeps the work's link", () => {
    const actions = readFileSync("src/lib/cleo-actions.server.ts", "utf8");
    expect(actions).toContain("if (actor.asRequester) await assertRequesterReaches(await service(), actor.userId, await targetClientOf(await service(), kind, p));");
    expect(actions).toContain("const outcome = await execute(actor, kind, { ...row.params, _action_id: row.id }, { actionId: row.id });");
    expect(actions).toContain("...(made ? { _link: made } : {})");
    expect(readFileSync("src/lib/cleo-verify.server.ts", "utf8")).toContain("verifyMeetingAction(db, kind, p, (meta._made ?? null) as any)");
  });
  it("Cleo is told the order and never to claim a booking before it's read back", async () => {
    const { summerSystemPrompt } = await import("@/lib/summer-context");
    const p = summerSystemPrompt();
    expect(p).toContain("- Meetings (Calls & Meetings): read meetings first");
    expect(p).toContain("Name the host coach on every booking");
    expect(p).toContain("Never say a call is booked, a Meet link exists or a form went until its done card says so");
  });
});

// ── Running them, against an in-memory database ─────────────────────────────

type Row = Record<string, any>;
const OWNER = U(0xa1);
const ANA = U(0xc1);
const ANA_COACH = U(0xcc1);
const BEN = U(0xc2);
const MARC = U(0xc1e1);
const NICO = U(0xc1e2);

let tables: Record<string, Row[]>;
let rpc: Record<string, (args: any) => any>;
const writes: Array<{ via: string; table: string; op: string }> = [];

function fake(via: string) {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let op: "select" | "insert" | "update" | "delete" = "select";
    let payload: any = null;
    let returning = false;
    const q: any = {
      select: () => { if (op !== "select") returning = true; return q; },
      insert: (rows: any) => { op = "insert"; payload = rows; return q; },
      update: (patch: any) => { op = "update"; payload = patch; return q; },
      delete: () => { op = "delete"; return q; },
      eq: (c: string, v: any) => { filters.push((r) => r[c] === v); return q; },
      neq: (c: string, v: any) => { filters.push((r) => r[c] !== v); return q; },
      in: (c: string, vs: any[]) => { filters.push((r) => vs.includes(r[c])); return q; },
      is: (c: string, v: any) => { filters.push((r) => (r[c] ?? null) === v); return q; },
      gte: (c: string, v: any) => { filters.push((r) => r[c] >= v); return q; },
      lte: (c: string, v: any) => { filters.push((r) => r[c] <= v); return q; },
      gt: (c: string, v: any) => { filters.push((r) => r[c] > v); return q; },
      lt: (c: string, v: any) => { filters.push((r) => r[c] < v); return q; },
      or: () => q,
      not: () => q,
      contains: () => q,
      order: () => q,
      limit: () => q,
      run() {
        const list = (tables[table] ??= []);
        if (op === "insert") {
          const rows = (Array.isArray(payload) ? payload : [payload]).map((r: Row) => ({ id: crypto.randomUUID(), created_at: new Date().toISOString(), ...r }));
          for (const r of rows) { list.push(r); writes.push({ via, table, op }); }
          return { data: rows, error: null };
        }
        const hit = list.filter((r) => filters.every((f) => f(r)));
        if (op === "update") {
          for (const r of hit) { Object.assign(r, payload); writes.push({ via, table, op }); }
          return { data: returning ? hit : null, error: null };
        }
        if (op === "delete") {
          tables[table] = list.filter((r) => !hit.includes(r));
          return { data: null, error: null };
        }
        return { data: hit, error: null };
      },
      maybeSingle: async () => { const r = q.run(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error }; },
      single: async () => { const r = q.run(); return { data: Array.isArray(r.data) ? r.data[0] : r.data, error: r.error }; },
      then: (ok: any, bad: any) => Promise.resolve(q.run()).then(ok, bad),
    };
    return q;
  };
  return {
    via,
    from,
    rpc: async (name: string, args: any) => (rpc[name] ? { data: rpc[name](args), error: null } : { data: null, error: { code: "PGRST202", message: "missing" } }),
  };
}

const service = fake("service");
const ops = vi.hoisted(() => ({
  prepareSession: vi.fn(),
  getSession: vi.fn(),
  bookMeeting: vi.fn(),
  linkBooking: vi.fn(),
  getBookingOptions: vi.fn(),
  linkMeetingForm: vi.fn(),
  getMeetingForms: vi.fn(),
  cleoForUser: vi.fn(),
  loadSessionContext: vi.fn(),
  questionsFor: vi.fn(),
}));
// Calls & Meetings ships behind CALLS_MEETINGS_RELEASED (off until its schema is in):
// these tests cover the feature as it behaves once it's released.
vi.mock("@/lib/coaching-sessions/release", async (orig) => ({
  ...(await orig<typeof import("@/lib/coaching-sessions/release")>()),
  CALLS_MEETINGS_RELEASED: true,
  requireMeetingRelease: () => {},
  meetingProjection: (columns: string) => columns,
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: service }));
vi.mock("@/lib/push/push.server", () => ({ sendWebPushToUser: async () => ({ sent: 0 }) }));
vi.mock("@/lib/coaching-sessions/sessions.ops.server", () => ({ prepareSession: ops.prepareSession, getSession: ops.getSession }));
vi.mock("@/lib/coaching-sessions/booking.ops.server", () => ({ bookMeeting: ops.bookMeeting, linkBooking: ops.linkBooking, getBookingOptions: ops.getBookingOptions }));
vi.mock("@/lib/coaching-sessions/forms.ops.server", () => ({ linkMeetingForm: ops.linkMeetingForm, getMeetingForms: ops.getMeetingForms }));
vi.mock("@/lib/coaching-sessions/sessions.server", () => ({ cleoForUser: ops.cleoForUser, loadSessionContext: ops.loadSessionContext, questionsFor: ops.questionsFor }));
// the staff check as the app makes it: the admin, or the client's own coach
vi.mock("@/lib/staff-client-access.server", () => ({
  assertStaffReachesClient: async (_db: any, userId: string, clientId: string) => {
    const isAdmin = tables.user_roles.some((r) => r.user_id === userId && r.role === "admin");
    const mine = tables.clients.some((c) => c.id === clientId && c.assigned === userId);
    if (!isAdmin && !mine) throw new Error("Coach access required");
  },
}));

describe("a meeting card running", () => {
  beforeEach(() => {
    writes.length = 0;
    for (const f of Object.values(ops)) f.mockReset();
    ops.cleoForUser.mockResolvedValue(true);
    tables = {
      user_roles: [{ user_id: OWNER, role: "admin" }, { user_id: ANA, role: "coach" }, { user_id: BEN, role: "coach" }],
      role_permissions: [],
      business_owners: [{ user_id: OWNER }],
      profiles: [{ id: OWNER, full_name: "Jared Owner" }, { id: ANA, full_name: "Ana Coach" }],
      coaches: [{ id: ANA_COACH, user_id: ANA, full_name: "Ana Coach" }],
      clients: [
        { id: MARC, assigned: ANA, full_name: "Marc Asugui", first_name: "Marc", user_id: U(0x77) },
        { id: NICO, assigned: BEN, full_name: "Nico Galli", first_name: "Nico", user_id: U(0x78) },
      ],
      coaching_sessions: [],
      coaching_session_forms: [],
      pt_sessions: [],
      nf_forms: [],
      messages: [],
      meeting_suggestions: [],
      cleo_actions: [],
    };
    rpc = {
      is_business_owner: ({ _uid }) => _uid === OWNER,
      cleo_action_target_allowed: ({ _requester, _client }) =>
        tables.user_roles.some((r) => r.user_id === _requester && r.role === "admin") ||
        (tables.user_roles.some((r) => r.user_id === _requester && r.role === "coach") && tables.clients.some((c) => c.id === _client && c.assigned === _requester)),
    };
  });

  function card(kind: string, params: Row, requested_by = ANA): string {
    const id = crypto.randomUUID();
    tables.cleo_actions.push({ id, kind, params, requested_by, status: "awaiting_approval", summary: "x", permission: "client", created_at: new Date().toISOString() });
    return id;
  }
  const ownerActor = () => {
    const own = fake("owner");
    return { supabase: own, db: own, userId: OWNER };
  };

  it("books a coach's call as the coach, reads it back, and links the meeting", async () => {
    const { approveAction } = await import("@/lib/cleo-actions.server");
    const pt = crypto.randomUUID();
    const meeting = crypto.randomUUID();
    ops.bookMeeting.mockImplementation(async (c: any, data: any) => {
      tables.pt_sessions.push({ id: pt, client_id: MARC, status: "Scheduled", host_coach_id: ANA_COACH, meeting_method: "meet", wants_meet: true, starts_at: "2027-01-12T16:00:00.000Z", ends_at: "2027-01-12T16:30:00.000Z", timezone: "America/Winnipeg", meet_link: null });
      return { ptSessionId: pt, sessionId: meeting, meetLink: null, existing: false, method: "meet", startsAt: "2027-01-12T16:00:00.000Z", timezone: "America/Winnipeg", verified: { booked: true, meetLink: false, form: false, meeting: true }, meet: { status: "pending", reason: null }, notes: [], data };
    });
    const id = card("book_meeting", { client_id: MARC, host_coach_id: ANA_COACH, date: "2027-01-12", time: "10:00", minutes: 30, method: "meet" });
    const out: any = await approveAction(ownerActor() as any, id);
    expect(out.status).toBe("done");
    const [caller, data] = ops.bookMeeting.mock.calls[0];
    // as the coach who asked, never the owner who approved
    expect(caller.userId).toBe(ANA);
    expect(caller.supabase).toBe(service);
    expect(caller.cleo).toBe(true);
    expect(data).toMatchObject({ clientId: MARC, hostCoachId: ANA_COACH, startTime: "10:00", method: "meet", key: `cleo:${id}` });
    expect(out.result).toContain("Booked Tue, Jan 12");
    expect(out.result).toContain("still making the Meet link");
    expect(out.result).not.toContain("link is ready");
    expect(out.link).toEqual({ href: `/admin/meetings/${meeting}`, label: "Open the meeting" });
    const row = tables.cleo_actions.find((r) => r.id === id)!;
    expect(row).toMatchObject({ status: "done", executed_as: ANA, decided_by: OWNER });
    expect(row.params._link.href).toBe(`/admin/meetings/${meeting}`);
    expect(writes.filter((w) => w.via === "owner")).toEqual([]);
  });

  it("fails a booking whose row can't be read back instead of calling it booked", async () => {
    const { approveAction } = await import("@/lib/cleo-actions.server");
    ops.bookMeeting.mockResolvedValue({ ptSessionId: U(0x99), sessionId: null, meetLink: null, existing: false, method: "phone", startsAt: "", timezone: "America/Winnipeg", verified: { booked: false, meetLink: false, form: false, meeting: false }, meet: { status: "not_needed", reason: null }, notes: [] });
    const id = card("book_meeting", { client_id: MARC, host_coach_id: ANA_COACH, date: "2027-01-12", time: "10:00", minutes: 30, method: "phone" });
    const out: any = await approveAction(ownerActor() as any, id);
    expect(out).toMatchObject({ status: "failed", error: expect.stringMatching(/couldn't be read back/) });
  });

  it("prepares a meeting as the coach with the card's own key, and links what was made", async () => {
    const { approveAction } = await import("@/lib/cleo-actions.server");
    const meeting = crypto.randomUUID();
    ops.prepareSession.mockImplementation(async () => {
      tables.coaching_sessions.push({ id: meeting, client_id: MARC, status: "ready", event: {}, purpose: "Progress review", minutes: 30, agenda: { minutes: 30, sections: [{ items: [{}, {}] }, { items: [{}] }] }, pt_session_id: null });
      return { id: meeting, existing: false };
    });
    const id = card("prepare_meeting", { client_id: MARC, purpose: "Progress review", format: "call" });
    const out: any = await approveAction(ownerActor() as any, id);
    expect(out.status).toBe("done");
    const [caller, data] = ops.prepareSession.mock.calls[0];
    expect(caller).toMatchObject({ userId: ANA, cleo: true });
    expect(data).toMatchObject({ clientId: MARC, purpose: "Progress review", format: "call", key: `cleo:${id}` });
    expect(out.result).toBe('Meeting prepared: "Progress review", a 30 min plan with 3 talking points. It isn\'t booked yet.');
    expect(tables.cleo_actions.find((r) => r.id === id)!.params._link.href).toBe(`/admin/meetings/${meeting}`);
  });

  it("never sends another coach's private form through an approval", async () => {
    const { approveAction } = await import("@/lib/cleo-actions.server");
    const meeting = crypto.randomUUID();
    const form = crypto.randomUUID();
    tables.coaching_sessions.push({ id: meeting, client_id: MARC, status: "ready" });
    tables.nf_forms.push({ id: form, title: "Ben's private intake", owner_id: BEN, shared: false, archived: false });
    const id = card("send_meeting_form", { session_id: meeting, form_id: form });
    const out: any = await approveAction(ownerActor() as any, id);
    expect(out).toMatchObject({ status: "failed", error: expect.stringMatching(/isn't in their library/) });
    expect(ops.linkMeetingForm).not.toHaveBeenCalled();
  });

  it("sends a form for a meeting, then checks its message is in their chat", async () => {
    const { approveAction } = await import("@/lib/cleo-actions.server");
    const meeting = crypto.randomUUID();
    const form = crypto.randomUUID();
    const link = crypto.randomUUID();
    const msg = crypto.randomUUID();
    tables.coaching_sessions.push({ id: meeting, client_id: MARC, status: "ready" });
    tables.nf_forms.push({ id: form, title: "Training check", owner_id: null, archived: false });
    ops.linkMeetingForm.mockImplementation(async () => {
      tables.coaching_session_forms.push({ id: link, session_id: meeting, client_id: MARC, sent_at: new Date().toISOString(), message_id: msg, status: "sent" });
      tables.messages.push({ id: msg, client_id: MARC });
      return { linkId: link, already: false, sent: true, messageId: msg };
    });
    const id = card("send_meeting_form", { session_id: meeting, form_id: form, required: true });
    const out: any = await approveAction(ownerActor() as any, id);
    expect(out.status).toBe("done");
    expect(ops.linkMeetingForm.mock.calls[0][0]).toMatchObject({ userId: ANA });
    expect(ops.linkMeetingForm.mock.calls[0][1]).toMatchObject({ sessionId: meeting, formId: form, send: true, required: true });
    expect(out.result).toBe('Sent "Training check" to Marc in their chat.');
    // a message that isn't there is never called sent
    ops.linkMeetingForm.mockImplementation(async () => ({ linkId: link, already: false, sent: true, messageId: msg }));
    tables.messages = [];
    const again = card("send_meeting_form", { session_id: meeting, form_id: form });
    expect((await approveAction(ownerActor() as any, again)).status).toBe("failed");
  });

  it("refuses a meeting card for a client who isn't the coach's", async () => {
    const { approveAction } = await import("@/lib/cleo-actions.server");
    const meeting = crypto.randomUUID();
    tables.coaching_sessions.push({ id: meeting, client_id: NICO, status: "ready" });
    for (const id of [card("send_meeting_form", { session_id: meeting }), card("link_booking_to_meeting", { session_id: meeting, pt_session_id: U(0x55) }), card("prepare_meeting", { client_id: NICO, purpose: "Check in" })]) {
      expect(await approveAction(ownerActor() as any, id)).toMatchObject({ status: "failed", error: expect.stringMatching(/not this client's coach/) });
    }
    expect(ops.linkMeetingForm).not.toHaveBeenCalled();
    expect(ops.linkBooking).not.toHaveBeenCalled();
    expect(ops.prepareSession).not.toHaveBeenCalled();
  });

  it("puts a meeting on a call and reads the link back", async () => {
    const { approveAction } = await import("@/lib/cleo-actions.server");
    const meeting = crypto.randomUUID();
    const pt = crypto.randomUUID();
    tables.coaching_sessions.push({ id: meeting, client_id: MARC, status: "ready", event: { title: "Westerns" }, pt_session_id: null });
    tables.pt_sessions.push({ id: pt, client_id: MARC, starts_at: "2027-01-12T16:00:00.000Z", timezone: "America/Winnipeg" });
    ops.linkBooking.mockImplementation(async () => {
      tables.coaching_sessions[0].pt_session_id = pt;
      return { sessionId: meeting, ptSessionId: pt };
    });
    const id = card("link_booking_to_meeting", { session_id: meeting, pt_session_id: pt });
    const out: any = await approveAction(ownerActor() as any, id);
    expect(out.status).toBe("done");
    expect(out.result).toContain('Linked: "Westerns" is the plan for the call Tue, Jan 12');
  });
});

describe("the meetings lookup", () => {
  beforeEach(() => {
    for (const f of Object.values(ops)) f.mockReset();
  });

  it("a client's conversation never reads another client's meetings", async () => {
    const { readMeetings } = await import("@/lib/cleo-meetings.server");
    const db = fake("me");
    tables.coaching_sessions = [{ id: U(0x31), client_id: NICO, status: "ready" }];
    await expect(readMeetings({ db, caller: OWNER, scopeClientId: MARC }, { mode: "upcoming", client_id: NICO })).rejects.toThrow(/restricted/);
    await expect(readMeetings({ db, caller: OWNER, scopeClientId: MARC }, { mode: "detail", session_id: U(0x31) })).rejects.toThrow(/another client's/);
    expect(ops.getSession).not.toHaveBeenCalled();
  });

  it("a coach never reads another coach's client's meetings", async () => {
    const { readMeetings } = await import("@/lib/cleo-meetings.server");
    await expect(readMeetings({ db: fake("ana"), caller: ANA }, { mode: "done", client_id: NICO })).rejects.toThrow(/Coach access required/);
  });

  it("detail reads one meeting: the booking, the plan shared or private, the slides and forms", async () => {
    const { readMeetings } = await import("@/lib/cleo-meetings.server");
    const id = U(0x41);
    tables.coaching_sessions = [{ id, client_id: MARC, status: "ready" }];
    ops.getSession.mockResolvedValue({
      session: { id, client_id: MARC, status: "ready", format: "call", minutes: 30, purpose: "Progress review", event: { title: "Westerns" }, agenda: { version: 2, minutes: 30, objective: "Openers", sections: [{ key: "connect", title: "Connect", minutes: 5, items: [{ id: "a", text: "How's the week?", share: true, source: "coach", kind: "question", basis: "verified" }] }], clarify: [] } },
      firstName: "Marc",
      clientName: "Marc Asugui",
      hasApp: true,
      appointment: { ptSessionId: U(0x42), title: "General Call", startsAt: "2027-01-12T16:00:00.000Z", timezone: "America/Winnipeg", method: "meet", joinUrl: "https://meet.google.com/abc", phone: null, phoneDirection: null, hostCoachId: ANA_COACH, state: "confirmed", status: "Scheduled", pendingChange: null },
      readiness: { headline: "Ready", items: [{ label: "Appointment", value: "Confirmed" }] },
    });
    ops.getMeetingForms.mockResolvedValue({ links: [{ id: "l1", formId: U(0x43), title: "Before our call", status: "not_started", required: false, kind: "sent", sentAt: "2026-12-01T00:00:00Z", submittedAt: null, submissionId: null, updatesAvailable: false, unanswered: ["Sleep"], answers: [] }] });
    const text = await readMeetings({ db: fake("me"), caller: OWNER }, { mode: "detail", session_id: id });
    expect(text).toContain('Meeting "Westerns"');
    expect(text).toContain("Google Meet (link ready: https://meet.google.com/abc)");
    expect(text).toContain("host Ana Coach");
    expect(text).toContain("Confirmed");
    expect(text).toContain("[shared, coach, verified]");
    expect(text).toContain("Presentation (");
    expect(text).toContain("Before our call: Not started");
    expect(text).toContain(`/admin/meetings/${id}/deck`);
  });
});

describe("a booking card's words come from the database", () => {
  const host = (over: Row = {}) => ({
    id: ANA_COACH,
    name: "Ana Coach",
    settings: { defaultMinutes: 30, preferredMethod: "meet", phoneDirection: "coach_calls", customUrl: null, inPersonLocation: null, timezone: "America/Winnipeg" },
    google: { kind: "none", label: "Not connected" },
    meet: { ok: false, reason: "Ana Coach hasn't connected their own Google, so a Meet link can't be made for them." },
    businessPhone: null,
    ...over,
  });
  const options = (h: Row) => ({
    isAdmin: true,
    client: { id: MARC, name: "Marc Asugui", firstName: "Marc", hasPhone: true, hasEmail: true, hasApp: true, callAccess: false },
    hosts: [h],
    hostId: h.id,
    youCoachId: null,
    lengths: [15, 30, 45, 60],
    defaultMinutes: 30,
    minutes: 30,
    slots: { tz: "America/Winnipeg", busy: [{ start: at + 15 * 60_000, end: at + 60 * 60_000 }], googleChecked: true, googleReason: null, days: [], suggested: [] },
    openMeetings: [{ id: U(0x61), title: "Westerns prep" }],
  });
  const params = { client_id: MARC, host_coach_id: ANA_COACH, date: "2027-01-12", time: "10:00", minutes: 30, method: "meet" };
  // the instant 10:00 is in the host's zone (Manitoba keeps UTC-5 from Nov 1 2026, schedule-time.ts reads it)
  const at = wallTimeToUtc("2027-01-12", "10:00", "America/Winnipeg").getTime();

  beforeEach(() => {
    for (const f of Object.values(ops)) f.mockReset();
    tables.cleo_actions = [];
    tables.pt_sessions = [];
    tables.meeting_suggestions = [];
  });

  async function propose(raw: Row) {
    const { proposeAction } = await import("@/lib/cleo-actions.server");
    const own = fake("owner");
    return proposeAction({ supabase: own, db: own, userId: OWNER } as any, admin, "book_meeting", raw);
  }

  it("refuses a Meet for a host with no Google, with the reason", async () => {
    ops.getBookingOptions.mockResolvedValue(options(host()));
    await expect(propose(params)).rejects.toThrow(/hasn't connected their own Google/);
    expect(tables.cleo_actions).toHaveLength(0);
  });

  it("refuses a time that's passed and a second booking at the same time", async () => {
    ops.getBookingOptions.mockResolvedValue(options(host({ meet: { ok: true, via: "own" } })));
    await expect(propose({ ...params, date: "2020-01-07" })).rejects.toThrow(/already passed/);
    tables.pt_sessions.push({ id: U(0x71), client_id: MARC, status: "Scheduled", starts_at: new Date(at).toISOString(), session_type: "Consultation" });
    await expect(propose(params)).rejects.toThrow(/already has a call booked at that time/);
  });

  it("names the host, warns about a clash, and attaches only a meeting waiting for a booking", async () => {
    ops.getBookingOptions.mockResolvedValue(options(host({ meet: { ok: true, via: "own" } })));
    await expect(propose({ ...params, session_id: U(0x62) })).rejects.toThrow(/isn't waiting for a booking/);
    const r = await propose({ ...params, session_id: U(0x61), purpose: "Progress review" });
    expect(r.route).toBe("run");
    expect(r.summary).toContain("Host: Ana Coach");
    expect(r.summary).toContain('puts "Westerns prep" on this call');
    expect(r.summary).toContain("overlaps something already on Ana Coach's calendar");
    expect(ops.getBookingOptions.mock.calls.at(-1)![0]).toMatchObject({ userId: OWNER });
    const row = tables.cleo_actions.at(-1)!;
    expect(row.params._link).toEqual({ href: `/admin/meetings/${U(0x61)}`, label: "Open the meeting" });
  });

  it("a phone call they dial needs the host's business phone", async () => {
    ops.getBookingOptions.mockResolvedValue(options(host()));
    await expect(propose({ ...params, method: "phone", phone_direction: "client_calls" })).rejects.toThrow(/no business phone/);
    ops.getBookingOptions.mockResolvedValue(options(host({ businessPhone: "204-555-0100" })));
    const r = await propose({ ...params, method: "phone", phone_direction: "client_calls" });
    expect(r.summary).toContain("Phone call (they call the coach)");
    expect(r.summary).toContain("Calls and texts are off for Marc");
  });
});

describe("the meetings lookup and cards read real columns", () => {
  // the same check as coaching-sessions-columns.test.ts, for Cleo's meeting files
  const TYPES = readFileSync("src/integrations/supabase/types.ts", "utf8");
  const columnsOf = (table: string): Set<string> | null => {
    const start = TYPES.indexOf(`\n      ${table}: {\n        Row: {`);
    if (start < 0) return null;
    const body = TYPES.slice(start, TYPES.indexOf("\n        }", start + 20));
    return new Set([...body.matchAll(/^\s{10}([a-z_0-9]+)\??:/gm)].map((m) => m[1]));
  };
  for (const file of ["src/lib/cleo-meetings.server.ts", "src/lib/cleo-actions.server.ts"]) {
    it(file, () => {
      const src = readFileSync(file, "utf8");
      const problems: string[] = [];
      for (const m of src.matchAll(/\.from\("([a-z_0-9]+)"\)\s*\.select\("([^"]+)"\)/g)) {
        const cols = columnsOf(m[1]);
        if (!cols) continue;
        for (const raw of m[2].replace(/[a-z_0-9]+(![a-z_0-9]+)?\([^)]*\)/g, "").split(",")) {
          const c = raw.trim();
          if (!c || c === "*" || c.includes("(") || c.includes("!")) continue;
          if (!cols.has(c)) problems.push(`${m[1]}.${c}`);
        }
      }
      expect(problems).toEqual([]);
    });
  }
});
