/**
 * Forms linked to a meeting (docs/COACHING_SESSIONS.md "Calls & Meetings"):
 * the pure rules (status from the link's own send, which send an answer
 * belongs to, forms for a purpose, the reminder's decision) and the server
 * end to end against an in-memory database: a send is one card however many
 * taps, an answer two meetings asked for goes to the newer send only, a copy
 * the athlete keeps updating counts once it changed, prior answers and weekly
 * check-ins link, the meeting's coach is told once, and the day-before
 * reminder goes once.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";
import {
  answeredAt,
  checkinAnswerRows,
  COMPETITION_PLAN_FORM,
  COMPETITION_SETUP_FORM,
  CUE_PROFILE_FORM,
  formsForPurpose,
  GOALS_INTAKE_FORM,
  linkStatus,
  MEET_CHECKLIST_FORM,
  MEETING_PURPOSES,
  NUTRITION_UPDATE_FORM,
  ownerOf,
  PRE_CALL_FORM,
  preferPrior,
  purposeOf,
  resolveLinkDraft,
  resolveLinkSubmission,
  sendableFromMeeting,
  storedStatusFor,
  summaryStatus,
  unansweredFor,
  type PurposeForm,
} from "@/lib/coaching-sessions/meeting-forms";
import { formReminderDue, formReminderWords, meetingDayWord, type FormReminderInput } from "@/lib/coaching-sessions/form-reminders.server";
import { PRE_CALL_FORM_ID } from "@/lib/coaching-sessions/questionnaire";
import { COMPETITION_FORM_ID } from "@/lib/competition-plan";
import { MEET_CHECKLIST_FORM_ID } from "@/lib/meet-checklist";
import { NUTRITION_REQUEST_FORM_ID } from "@/lib/nutrition-request";

const T = (iso: string) => new Date(iso).toISOString();

describe("stable form ids", () => {
  it("match the modules that own them", () => {
    expect(PRE_CALL_FORM).toBe(PRE_CALL_FORM_ID);
    expect(COMPETITION_PLAN_FORM).toBe(COMPETITION_FORM_ID);
    expect(MEET_CHECKLIST_FORM).toBe(MEET_CHECKLIST_FORM_ID);
    expect(NUTRITION_UPDATE_FORM).toBe(NUTRITION_REQUEST_FORM_ID);
  });
});

describe("linkStatus reads the link's own send", () => {
  const link = { kind: "sent", source: "native", status: "sent", sent_at: T("2026-12-01T10:00:00Z") };
  it("not started, in progress, submitted, reviewed", () => {
    expect(linkStatus(link, null, null)).toBe("not_started");
    expect(linkStatus(link, null, T("2026-12-01T11:00:00Z"))).toBe("partial");
    const sub = { id: "s1", status: "pending_review", submitted_at: T("2026-12-01T12:00:00Z") };
    expect(linkStatus(link, sub, null)).toBe("submitted");
    expect(linkStatus(link, { ...sub, reviewed_at: T("2026-12-02T09:00:00Z") }, null)).toBe("reviewed");
    expect(linkStatus(link, { ...sub, status: "reviewed" }, null)).toBe("reviewed");
  });
  it("an answer or a draft from before this send is not this send's", () => {
    const old = { id: "s0", status: "pending_review", submitted_at: T("2026-11-20T12:00:00Z") };
    expect(linkStatus(link, old, null)).toBe("not_started");
    expect(linkStatus(link, null, T("2026-11-20T12:00:00Z"))).toBe("not_started");
    // a minute's grace: stamped a moment apart
    expect(linkStatus(link, { ...old, submitted_at: T("2026-12-01T09:59:30Z") }, null)).toBe("submitted");
  });
  it("a draft is never an answer", () => {
    expect(linkStatus(link, { id: "d", status: "in_progress", submitted_at: null }, null)).toBe("not_started");
  });
  it("a copy they keep updating counts its latest change", () => {
    const sub = { id: "c", status: "pending_review", submitted_at: T("2026-11-10T12:00:00Z"), answers_updated_at: T("2026-12-01T15:00:00Z") };
    expect(linkStatus(link, sub, null)).toBe("not_started");
    expect(linkStatus(link, sub, null, { keepsUpdating: true })).toBe("submitted");
    expect(answeredAt(sub, true)).toBe(T("2026-12-01T15:00:00Z"));
    expect(answeredAt(sub, false)).toBe(T("2026-11-10T12:00:00Z"));
  });
  it("prior answers and removed links", () => {
    expect(linkStatus({ kind: "prior", status: "submitted", sent_at: null }, { id: "s", status: "pending_review", submitted_at: T("2026-10-01T00:00:00Z") }, null)).toBe("submitted");
    expect(linkStatus({ kind: "prior", status: "submitted", sent_at: null }, { id: "s", status: "reviewed" }, null)).toBe("reviewed");
    expect(linkStatus({ ...link, status: "cancelled" }, null, null)).toBe("cancelled");
  });
  it("stored and summary words", () => {
    expect(storedStatusFor("not_started")).toBe("sent");
    expect(storedStatusFor("partial")).toBe("in_progress");
    expect(storedStatusFor("submitted")).toBe("submitted");
    expect(summaryStatus("cancelled")).toBeNull();
    expect(summaryStatus("partial")).toBe("partial");
  });
});

describe("one answer belongs to one send", () => {
  const sends = [
    { key: "A", sentAt: T("2026-12-01T10:00:00Z") },
    { key: "B", sentAt: T("2026-12-02T10:00:00Z") },
  ];
  it("the newest send at or before it came in", () => {
    expect(ownerOf(T("2026-12-01T12:00:00Z"), sends)).toBe("A");
    expect(ownerOf(T("2026-12-03T12:00:00Z"), sends)).toBe("B");
    expect(ownerOf(T("2026-11-30T12:00:00Z"), sends)).toBeNull();
    expect(ownerOf(T("2026-12-02T09:59:30Z"), sends)).toBe("B"); // grace
    expect(ownerOf(null, sends)).toBeNull();
  });
  it("ties go the same way for every reader", () => {
    const tied = [
      { key: "z", sentAt: T("2026-12-01T10:00:00Z") },
      { key: "a", sentAt: T("2026-12-01T10:00:00Z") },
    ];
    expect(ownerOf(T("2026-12-01T11:00:00Z"), tied)).toBe("a");
  });
  it("two meetings never share a one-off answer", () => {
    const subs = [{ id: "s1", status: "pending_review", submitted_at: T("2026-12-03T12:00:00Z") }];
    expect(resolveLinkSubmission({ linkKey: "B", sentAt: sends[1].sentAt, sends, subs })?.id).toBe("s1");
    expect(resolveLinkSubmission({ linkKey: "A", sentAt: sends[0].sentAt, sends, subs })).toBeNull();
  });
  it("each send keeps the answer that came in for it", () => {
    const subs = [
      { id: "s1", status: "pending_review", submitted_at: T("2026-12-01T12:00:00Z") },
      { id: "s2", status: "pending_review", submitted_at: T("2026-12-03T12:00:00Z") },
    ];
    expect(resolveLinkSubmission({ linkKey: "A", sentAt: sends[0].sentAt, sends, subs })?.id).toBe("s1");
    expect(resolveLinkSubmission({ linkKey: "B", sentAt: sends[1].sentAt, sends, subs })?.id).toBe("s2");
  });
  it("a copy they keep updating is read by every meeting that asked before it changed", () => {
    const subs = [{ id: "c", status: "pending_review", submitted_at: T("2026-11-01T12:00:00Z"), answers_updated_at: T("2026-12-03T12:00:00Z") }];
    expect(resolveLinkSubmission({ linkKey: "A", sentAt: sends[0].sentAt, sends, subs, keepsUpdating: true })?.id).toBe("c");
    expect(resolveLinkSubmission({ linkKey: "B", sentAt: sends[1].sentAt, sends, subs, keepsUpdating: true })?.id).toBe("c");
  });
  it("a draft follows the same rule", () => {
    const drafts = [{ id: "d", touchedAt: T("2026-12-02T12:00:00Z") }];
    expect(resolveLinkDraft({ linkKey: "B", sentAt: sends[1].sentAt, sends, drafts })).toBe(T("2026-12-02T12:00:00Z"));
    expect(resolveLinkDraft({ linkKey: "A", sentAt: sends[0].sentAt, sends, drafts })).toBeNull();
  });
});

describe("what's still unanswered", () => {
  const qs = [
    { id: "h", label: "About you", question_type: "info", order_index: 0 },
    { id: "a", label: "How's training?", question_type: "long_text", order_index: 1, required: true },
    { id: "b", label: "Anything hurt?", question_type: "long_text", order_index: 2 },
    { id: "c", label: "Video", question_type: "video", order_index: 3, required: true },
  ];
  it("an open form's required questions, else the first few", () => {
    expect(unansweredFor(qs, new Set(), "not_started")).toEqual(["How's training?"]);
    expect(unansweredFor(qs.map((q) => ({ ...q, required: false })), new Set(), "partial")).toEqual(["How's training?", "Anything hurt?"]);
  });
  it("a submitted form lists only required ones left blank", () => {
    expect(unansweredFor(qs, new Set(["a"]), "submitted")).toEqual([]);
    expect(unansweredFor(qs, new Set(["b"]), "submitted")).toEqual(["How's training?"]);
    expect(unansweredFor(qs, new Set(), "cancelled")).toEqual([]);
  });
});

describe("weekly check-in answers", () => {
  it("in the coach's words, in order, internals left out", () => {
    expect(
      checkinAnswerRows({ training_rating: 4, recovery_flags: ["Sleep", "Stress"], win: "  PR on squat ", plan_internal: "x", help: "" }),
    ).toEqual([
      { id: "training_rating", label: "Training", value: "4/5" },
      { id: "recovery_flags", label: "Recovery / issues", value: "Sleep, Stress" },
      { id: "win", label: "Biggest win", value: "PR on squat" },
    ]);
    expect(checkinAnswerRows(null)).toEqual([]);
  });
});

describe("purposeOf", () => {
  it("a stored key wins", () => {
    for (const p of MEETING_PURPOSES) expect(purposeOf(p.key)).toBe(p.key);
    expect(purposeOf("progress review")).toBe("progress_review");
  });
  it("reads the words", () => {
    expect(purposeOf("Welcome call with Marc")).toBe("onboarding");
    expect(purposeOf("Game day plan for Nationals")).toBe("gameday");
    expect(purposeOf("Nationals attempts")).toBe("competition_prep");
    expect(purposeOf("Meal plan check")).toBe("nutrition_review");
    expect(purposeOf("Goals for 2027")).toBe("goal_setting");
    expect(purposeOf("Squat technique")).toBe("training_feedback");
    expect(purposeOf("Monthly progress")).toBe("progress_review");
    expect(purposeOf("")).toBe("general");
    expect(purposeOf(null)).toBe("general");
    expect(purposeOf("Chat")).toBe("general");
  });
});

describe("formsForPurpose", () => {
  const library: PurposeForm[] = [
    { id: PRE_CALL_FORM, title: "Before our call", form_type: "pre_call", category: "Coaching calls", archived: false },
    { id: COMPETITION_PLAN_FORM, title: "Competition Calendar + Strategy", form_type: "competition_strategy", category: "Powerlifting & Competitions", archived: false },
    { id: CUE_PROFILE_FORM, title: "Competition Cue Profile", form_type: "check_in", category: "Powerlifting & Competitions", archived: false, settings: { competition_cue_profile: true } },
    { id: MEET_CHECKLIST_FORM, title: "Meet Day", form_type: "meet_checklist", category: "Powerlifting & Competitions", archived: false },
    { id: NUTRITION_UPDATE_FORM, title: "Nutrition Update Request", form_type: "check_in", category: "Nutrition", archived: false },
    { id: GOALS_INTAKE_FORM, title: "Goals & Intake", form_type: "setup_goals", category: "Client Onboarding", archived: false },
    { id: COMPETITION_SETUP_FORM, title: "Competition Setup", form_type: "setup_competition", category: "Powerlifting & Competitions", archived: false },
    { id: "own-onboarding", title: "Welcome questionnaire", form_type: "check_in", category: "Client Onboarding", archived: false },
    { id: "own-goals", title: "Goal setting", form_type: "check_in", category: "Goal Setting", archived: false },
    { id: "old", title: "Old feedback", form_type: "check_in", category: "Training Feedback", archived: true },
  ];
  const ids = (p: string) => formsForPurpose(p, library).map((s) => s.formId);
  it("competition prep: the plan, the cue profile, their setup answers (link only)", () => {
    const out = formsForPurpose("competition_prep", library);
    expect(out.map((s) => s.formId)).toEqual([COMPETITION_PLAN_FORM, CUE_PROFILE_FORM, COMPETITION_SETUP_FORM]);
    expect(out[2].priorOnly).toBe(true);
    expect(out[0].priorOnly).toBeUndefined();
  });
  it("game day: the checklist and cue profile", () => {
    expect(ids("gameday")).toEqual([MEET_CHECKLIST_FORM, CUE_PROFILE_FORM]);
  });
  it("onboarding: pre-call, their setup (link only), your onboarding form", () => {
    const out = formsForPurpose("onboarding", library);
    expect(out.map((s) => s.formId)).toEqual([PRE_CALL_FORM, GOALS_INTAKE_FORM, "own-onboarding"]);
    expect(out[1].priorOnly).toBe(true);
  });
  it("nutrition, goals, training feedback, progress, general", () => {
    expect(ids("nutrition_review")).toEqual([NUTRITION_UPDATE_FORM]);
    expect(ids("goal_setting")).toEqual([PRE_CALL_FORM, "own-goals", GOALS_INTAKE_FORM]);
    expect(ids("training_feedback")).toEqual([PRE_CALL_FORM]); // its only category form is archived
    expect(ids("progress_review")).toEqual([PRE_CALL_FORM]);
    expect(ids("Anything")).toEqual([PRE_CALL_FORM]);
  });
  it("matches a copy by its type, never by title", () => {
    const copy: PurposeForm[] = [{ id: "copy", title: "Something else entirely", form_type: "meet_checklist", category: null, archived: false }];
    expect(formsForPurpose("gameday", copy).map((s) => s.formId)).toEqual(["copy"]);
    expect(formsForPurpose("gameday", [{ id: "x", title: "Meet Day checklist", form_type: "check_in", category: null, archived: false }])).toEqual([]);
  });
  it("what can be sent from a meeting", () => {
    expect(sendableFromMeeting({ form_type: "setup_goals", archived: false })).toBe(false);
    expect(sendableFromMeeting({ form_type: "check_in", archived: false, settings: { lift_request: true } })).toBe(false);
    expect(sendableFromMeeting({ form_type: "check_in", archived: true })).toBe(false);
    expect(sendableFromMeeting({ form_type: "check_in", archived: false })).toBe(true);
  });
  it("recent answers are offered instead of asking again", () => {
    const now = new Date("2026-12-02T12:00:00Z");
    expect(preferPrior(NUTRITION_UPDATE_FORM, T("2026-11-15T12:00:00Z"), now)).toBe(true);
    expect(preferPrior(NUTRITION_UPDATE_FORM, T("2026-11-01T12:00:00Z"), now)).toBe(false);
    expect(preferPrior("other", T("2026-11-25T12:00:00Z"), now)).toBe(true);
    expect(preferPrior("other", T("2026-11-10T12:00:00Z"), now)).toBe(false);
    expect(preferPrior("other", null, now)).toBe(false);
  });
});

describe("formReminderDue", () => {
  const now = new Date("2026-12-02T12:00:00Z");
  const base: FormReminderInput = {
    status: "not_started",
    kind: "sent",
    source: "native",
    remindersEnabled: true,
    coachReminders: true,
    reminderCount: 0,
    sentAt: T("2026-11-30T12:00:00Z"),
    meetingStatus: "ready",
    scheduledAt: T("2026-12-03T10:00:00Z"),
    carriedByDayBefore: false,
    hasApp: true,
    now,
  };
  it("about a day before, while it's out", () => {
    expect(formReminderDue(base)).toEqual({ due: true, partial: false, hoursOut: 22 });
    expect(formReminderDue({ ...base, status: "partial" })).toMatchObject({ due: true, partial: true });
  });
  it("never twice, never when answered, never off", () => {
    expect(formReminderDue({ ...base, reminderCount: 1 })).toEqual({ due: false, reason: "already_reminded" });
    expect(formReminderDue({ ...base, status: "submitted" })).toEqual({ due: false, reason: "answered" });
    expect(formReminderDue({ ...base, remindersEnabled: false })).toEqual({ due: false, reason: "link_off" });
    expect(formReminderDue({ ...base, coachReminders: false })).toEqual({ due: false, reason: "coach_off" });
    expect(formReminderDue({ ...base, hasApp: false })).toEqual({ due: false, reason: "no_app" });
    expect(formReminderDue({ ...base, kind: "prior" })).toEqual({ due: false, reason: "not_sent_from_meeting" });
  });
  it("not when the day-before message already carries it, nor a form with reminders of its own", () => {
    expect(formReminderDue({ ...base, carriedByDayBefore: true })).toEqual({ due: false, reason: "day_before_message" });
    expect(formReminderDue({ ...base, ownReminders: true })).toEqual({ due: false, reason: "own_reminders" });
  });
  it("only inside the window, and not right after it went", () => {
    expect(formReminderDue({ ...base, scheduledAt: T("2026-12-04T12:00:00Z") })).toEqual({ due: false, reason: "outside_window" });
    expect(formReminderDue({ ...base, scheduledAt: T("2026-12-02T13:00:00Z") })).toEqual({ due: false, reason: "outside_window" });
    expect(formReminderDue({ ...base, sentAt: T("2026-12-02T09:00:00Z") })).toEqual({ due: false, reason: "just_sent" });
    expect(formReminderDue({ ...base, meetingStatus: "done" })).toEqual({ due: false, reason: "meeting_not_ahead" });
    expect(formReminderDue({ ...base, scheduledAt: null })).toEqual({ due: false, reason: "no_time" });
  });
  it("words, on their own clock", () => {
    expect(meetingDayWord(T("2026-12-03T16:00:00Z"), now, "America/Winnipeg")).toBe("tomorrow");
    expect(meetingDayWord(T("2026-12-02T20:00:00Z"), now, "America/Winnipeg")).toBe("later today");
    expect(meetingDayWord(T("2026-12-04T20:00:00Z"), now, "America/Winnipeg")).toBe("on Friday");
    const one = formReminderWords({ count: 1, partial: false, day: "tomorrow", title: "Competition Cue Profile" });
    expect(one.title).toBe("Before our call");
    expect(one.body).toContain("tomorrow");
    expect(formReminderWords({ count: 2, partial: false, day: "tomorrow" }).body).toMatch(/^2 short forms are waiting/);
    expect(formReminderWords({ count: 1, partial: true, day: "tomorrow" }).body).toMatch(/^You started a form/);
    for (const w of [one, formReminderWords({ count: 3, partial: false, day: "later today" })]) expect(`${w.title} ${w.body}`).not.toMatch(/—/);
  });
});

/* ─────────────────────────── The server, end to end ─────────────────────────── */

const pushes: Array<{ user: string; title: string; key?: string }> = [];
const appEvents: Array<{ event: string; input: any }> = [];
const events: Array<{ action: string; detail?: any }> = [];
let db: MeetingDb;

class MeetingDb extends FakeDb {
  // the partial unique indexes: one open link per meeting and form (or check-in)
  clash(t: string, row: Record<string, any>, except?: Record<string, any>) {
    if (t === "coaching_session_forms") {
      if (row.status === "cancelled") return null;
      return (
        this.rows(t).find(
          (r) =>
            r !== except &&
            r.status !== "cancelled" &&
            r.session_id === row.session_id &&
            r.source === row.source &&
            (row.source === "checkin" ? r.checkin_id === row.checkin_id : r.form_id === row.form_id),
        ) ?? null
      );
    }
    return super.clash(t, row, except);
  }
}

vi.mock("@/lib/coaching-sessions/sessions.server", () => ({
  admin: async () => db,
  assertReach: async (_s: any, userId: string, clientId: string) => {
    if (userId !== "coach-user" || clientId !== "client-1") throw new Error("You can't reach this client.");
  },
  logSessionEvent: async (_sb: any, e: any) => void events.push({ action: e.action, detail: e.detail }),
}));
// Calls & Meetings ships behind CALLS_MEETINGS_RELEASED (off until its schema is in):
// these tests cover the feature as it behaves once it's released.
vi.mock("@/lib/coaching-sessions/release", async (orig) => ({
  ...(await orig<typeof import("@/lib/coaching-sessions/release")>()),
  CALLS_MEETINGS_RELEASED: true,
  requireMeetingRelease: () => {},
  meetingProjection: (columns: string) => columns,
}));
vi.mock("@/lib/push/message-push.server", () => ({ pushNewMessage: async () => undefined }));
vi.mock("@/lib/push/push.server", () => ({
  sendWebPushToUser: async (_a: any, user: string, p: { title: string }, o: { eventKey?: string }) => {
    pushes.push({ user, title: p.title, key: o?.eventKey });
    return { sent: 1, removed: 0, skipped: null };
  },
}));
vi.mock("@/lib/push/app-events.server", () => ({
  notifyAppEvent: async (_a: any, event: string, input: any) => void appEvents.push({ event, input }),
  // the app's rule, as far as these meetings read it: the client's assigned coach, then every admin
  staffUserIdsForClient: async (sb: any, clientId: string) => {
    const ids = new Set<string>();
    const client = sb.rows("clients").find((c: any) => c.id === clientId);
    const coach = sb.rows("coaches").find((c: any) => c.id === client?.assigned_coach_id);
    if (coach?.user_id) ids.add(coach.user_id);
    for (const r of sb.rows("user_roles")) if (r.role === "admin") ids.add(r.user_id);
    return [...ids];
  },
}));
vi.mock("@/lib/coaching-sessions/meetings.server", () => ({ coachUserOf: async () => "assigned-coach-user" }));

const caller = () => ({ supabase: db, userId: "coach-user" });
const hoursFromNow = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

function seed() {
  db = new MeetingDb({
    clients: [{ id: "client-1", user_id: "client-user", first_name: "Marc", archived: false, timezone: "America/Winnipeg", assigned_coach_id: "coach-1" }],
    coaches: [{ id: "coach-1", user_id: "coach-user" }],
    coaching_sessions: [
      { id: "meet-A", client_id: "client-1", status: "ready", scheduled_at: hoursFromNow(48), coach_user_id: "coach-user", questionnaire: null, purpose: "Competition prep" },
      { id: "meet-B", client_id: "client-1", status: "ready", scheduled_at: hoursFromNow(20), coach_user_id: "coach-user", questionnaire: null, purpose: "Game day" },
      { id: "meet-old", client_id: "client-1", status: "done", scheduled_at: hoursFromNow(-200), coach_user_id: "coach-user", questionnaire: null },
    ],
    nf_forms: [
      { id: COMPETITION_PLAN_FORM, title: "Competition Calendar + Strategy", active: true, archived: false, allow_updates: false, form_type: "competition_strategy", category: "Powerlifting & Competitions", settings: {} },
      { id: CUE_PROFILE_FORM, title: "Competition Cue Profile", active: false, archived: false, allow_updates: true, form_type: "check_in", category: "Powerlifting & Competitions", settings: { competition_cue_profile: true } },
      { id: GOALS_INTAKE_FORM, title: "Goals & Intake", active: true, archived: false, allow_updates: false, form_type: "setup_goals", category: "Client Onboarding", settings: { system_setup: true } },
    ],
    nf_questions: [
      { id: "q1", form_id: COMPETITION_PLAN_FORM, label: "Which meets are you considering?", order_index: 0, question_type: "long_text", required: true, validation: {}, archived_at: null },
      { id: "q2", form_id: COMPETITION_PLAN_FORM, label: "Anything else?", order_index: 1, question_type: "long_text", required: false, validation: {}, archived_at: null },
      { id: "c1", form_id: CUE_PROFILE_FORM, label: "Squat routine", order_index: 0, question_type: "long_text", required: false, validation: {}, archived_at: null },
    ],
    nf_assignments: [
      { id: "asg-0", form_id: COMPETITION_PLAN_FORM, client_id: "client-1", settings: { ask_keys: ["pain"], ask_labels: { pain: "x" }, reminders: false }, last_sent_at: hoursFromNow(-500) },
    ],
    nf_submissions: [],
    nf_answers: [],
    messages: [],
    coaching_session_forms: [],
    messenger_checkins: [
      { id: "ci-1", client_id: "client-1", task_type: "weekly_checkin", status: "completed", submitted_at: hoursFromNow(-30), reviewed_at: null, answers: { training_rating: 4, win: "Hit 8k steps" }, created_at: hoursFromNow(-31) },
    ],
    push_notification_preferences: [],
    coach_meeting_settings: [],
    pt_sessions: [],
  });
}

beforeEach(() => {
  pushes.length = 0;
  appEvents.length = 0;
  events.length = 0;
  seed();
});

async function ops() {
  return import("@/lib/coaching-sessions/forms.ops.server");
}

describe("sending a form from a meeting", () => {
  it("one card however many taps, tracked from its own send", async () => {
    const o = await ops();
    const [a, b] = await Promise.all([
      o.linkMeetingForm(caller(), { sessionId: "meet-A", formId: COMPETITION_PLAN_FORM, send: true, required: true }),
      o.linkMeetingForm(caller(), { sessionId: "meet-A", formId: COMPETITION_PLAN_FORM, send: true }),
    ]);
    expect([a.already, b.already].sort()).toEqual([false, true]);
    expect(db.rows("messages")).toHaveLength(1);
    const msg = db.rows("messages")[0];
    expect(msg.attachments[0]).toMatchObject({ kind: "form_request", form_id: COMPETITION_PLAN_FORM, assignment_client_ids: ["client-1"] });
    expect(msg.body).not.toMatch(/—/);
    const links = db.rows("coaching_session_forms");
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ session_id: "meet-A", kind: "sent", status: "sent", required: true, message_id: msg.id });
    // the shared assignment names this meeting and never carries the pre-call's question keys
    const asg = db.rows("nf_assignments")[0];
    expect(asg.settings.session_id).toBe("meet-A");
    expect(asg.settings.ask_keys).toBeUndefined();
    expect(asg.settings.reminders).toBe(false); // what it was sent with before stays
    expect(events.map((e) => e.action)).toContain("form_sent");
  });

  it("refuses what can't be sent, and a meeting that's over", async () => {
    const o = await ops();
    await expect(o.linkMeetingForm(caller(), { sessionId: "meet-A", formId: GOALS_INTAKE_FORM, send: true })).rejects.toThrow(/account setup/);
    await expect(o.linkMeetingForm(caller(), { sessionId: "meet-old", formId: COMPETITION_PLAN_FORM, send: true })).rejects.toThrow(/over/);
    db.rows("clients")[0].user_id = null;
    await expect(o.linkMeetingForm(caller(), { sessionId: "meet-A", formId: COMPETITION_PLAN_FORM, send: true })).rejects.toThrow(/app/);
    expect(db.rows("messages")).toHaveLength(0);
    expect(db.rows("coaching_session_forms")).toHaveLength(0);
  });

  it("a caller who can't reach the client sees nothing", async () => {
    const o = await ops();
    await expect(o.getMeetingForms({ supabase: db, userId: "someone-else" }, { sessionId: "meet-A" })).rejects.toThrow(/reach/);
  });

  it("a failed send gives the claim back", async () => {
    const o = await ops();
    const orig = db.from.bind(db);
    (db as any).from = (t: string) => {
      if (t === "messages") return { insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { message: "boom" } }) }) }) };
      return orig(t);
    };
    await expect(o.linkMeetingForm(caller(), { sessionId: "meet-A", formId: COMPETITION_PLAN_FORM, send: true })).rejects.toThrow("boom");
    (db as any).from = orig;
    expect(db.rows("coaching_session_forms")).toHaveLength(0);
    const r = await o.linkMeetingForm(caller(), { sessionId: "meet-A", formId: COMPETITION_PLAN_FORM, send: true });
    expect(r.sent).toBe(true);
  });

  it("a failed send leaves the assignment as it was: never asked again with no card", async () => {
    const o = await ops();
    const failMessages = () => {
      const orig = db.from.bind(db);
      (db as any).from = (t: string) => {
        if (t === "messages") return { insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { message: "boom" } }) }) }) };
        return orig(t);
      };
      return () => void ((db as any).from = orig);
    };
    // one already on file: its settings and last send come back (the meeting it named, the question keys it carried)
    const before = JSON.parse(JSON.stringify(db.rows("nf_assignments")[0]));
    let restore = failMessages();
    await expect(o.linkMeetingForm(caller(), { sessionId: "meet-A", formId: COMPETITION_PLAN_FORM, send: true })).rejects.toThrow("boom");
    restore();
    expect(db.rows("nf_assignments")).toHaveLength(1);
    const after = db.rows("nf_assignments")[0];
    expect(after.settings).toEqual(before.settings);
    expect(after.settings.session_id).toBeUndefined();
    expect(after.last_sent_at).toBe(before.last_sent_at);
    expect(after.last_sent_by ?? null).toBe(before.last_sent_by ?? null);
    // none on file: the one the send made goes
    db.rows("nf_assignments").length = 0;
    restore = failMessages();
    await expect(o.linkMeetingForm(caller(), { sessionId: "meet-A", formId: COMPETITION_PLAN_FORM, send: true })).rejects.toThrow("boom");
    restore();
    expect(db.rows("nf_assignments")).toHaveLength(0);
    expect(db.rows("coaching_session_forms")).toHaveLength(0);
    // and a send that goes still writes it
    await o.linkMeetingForm(caller(), { sessionId: "meet-A", formId: COMPETITION_PLAN_FORM, send: true });
    expect(db.rows("nf_assignments")[0].settings.session_id).toBe("meet-A");
  });
});

describe("answers reach the right meeting", () => {
  it("an answer two meetings asked for goes to the newer send only (the trigger's double stamp is settled)", async () => {
    const o = await ops();
    db.rows("coaching_session_forms").push(
      { id: "L-A", session_id: "meet-A", client_id: "client-1", form_id: COMPETITION_PLAN_FORM, source: "native", kind: "sent", status: "submitted", submission_id: "sub-1", updates_available: true, sent_at: hoursFromNow(-48), reminders_enabled: true, reminder_count: 0, created_at: hoursFromNow(-48) },
      { id: "L-B", session_id: "meet-B", client_id: "client-1", form_id: COMPETITION_PLAN_FORM, source: "native", kind: "sent", status: "submitted", submission_id: "sub-1", updates_available: true, sent_at: hoursFromNow(-24), reminders_enabled: true, reminder_count: 0, created_at: hoursFromNow(-24) },
    );
    db.rows("nf_submissions").push({ id: "sub-1", form_id: COMPETITION_PLAN_FORM, client_id: "client-1", status: "pending_review", submitted_at: hoursFromNow(-2), created_at: hoursFromNow(-3), updated_at: hoursFromNow(-2) });
    db.rows("nf_answers").push({ submission_id: "sub-1", question_id: "q1", value_text: "Nationals in February" });

    const A = await o.getMeetingForms(caller(), { sessionId: "meet-A" });
    expect(A.links[0]).toMatchObject({ id: "L-A", status: "not_started", answers: [], submissionId: null });
    expect(A.links[0].unanswered).toEqual(["Which meets are you considering?"]);
    expect(db.rows("coaching_session_forms").find((l) => l.id === "L-A")).toMatchObject({ status: "sent", submission_id: null, updates_available: false });

    const B = await o.getMeetingForms(caller(), { sessionId: "meet-B" });
    expect(B.links[0]).toMatchObject({ id: "L-B", status: "submitted", submissionId: "sub-1" });
    expect(B.links[0].answers).toEqual([{ id: "q1", label: "Which meets are you considering?", value: "Nationals in February" }]);
    expect(B.updatesAvailable).toBe(1);

    const summaries = await o.meetingFormSummaries(db, "meet-B");
    expect(summaries).toEqual([
      {
        linkId: "L-B",
        formId: COMPETITION_PLAN_FORM,
        title: "Competition Calendar + Strategy",
        status: "submitted",
        required: false,
        answers: [{ id: "q1", label: "Which meets are you considering?", value: "Nationals in February" }],
        unanswered: [],
        submittedAt: db.rows("nf_submissions")[0].submitted_at,
      },
    ]);
  });

  it("a copy they keep updating counts once it changed, and wakes the plan", async () => {
    const o = await ops();
    db.rows("coaching_session_forms").push({ id: "L-cue", session_id: "meet-B", client_id: "client-1", form_id: CUE_PROFILE_FORM, source: "native", kind: "sent", status: "sent", submission_id: null, sent_at: hoursFromNow(-24), reminders_enabled: true, reminder_count: 0, created_at: hoursFromNow(-24) });
    db.rows("nf_submissions").push({ id: "cue-1", form_id: CUE_PROFILE_FORM, client_id: "client-1", status: "pending_review", submitted_at: hoursFromNow(-400), answers_updated_at: hoursFromNow(-1), created_at: hoursFromNow(-401) });
    db.rows("nf_answers").push({ submission_id: "cue-1", question_id: "c1", value_text: "Chest up, then quiet" });
    db.rows("coaching_sessions").find((s) => s.id === "meet-B")!.prep_refreshed_at = hoursFromNow(-1);
    const B = await o.getMeetingForms(caller(), { sessionId: "meet-B" });
    expect(B.links[0]).toMatchObject({ status: "submitted", submissionId: "cue-1", keepsUpdating: true, updatesAvailable: true });
    const meeting = db.rows("coaching_sessions").find((s) => s.id === "meet-B")!;
    expect(meeting.prep_refreshed_at).toBeNull();
    expect(meeting.form_updates_at).toBeTruthy();
    // seen: the mark clears
    await o.markMeetingFormsSeen(caller(), { sessionId: "meet-B" });
    expect(db.rows("coaching_session_forms")[0]).toMatchObject({ updates_available: false });
    expect(db.rows("coaching_session_forms")[0].answers_seen_at).toBeTruthy();
  });

  it("a draft since the send reads as in progress", async () => {
    const o = await ops();
    await o.linkMeetingForm(caller(), { sessionId: "meet-A", formId: COMPETITION_PLAN_FORM, send: true });
    db.rows("nf_submissions").push({ id: "draft", form_id: COMPETITION_PLAN_FORM, client_id: "client-1", status: "in_progress", submitted_at: null, created_at: new Date(Date.now() + 1000).toISOString(), updated_at: new Date(Date.now() + 1000).toISOString() });
    const A = await o.getMeetingForms(caller(), { sessionId: "meet-A" });
    expect(A.links[0].status).toBe("partial");
    expect(db.rows("coaching_session_forms")[0].status).toBe("in_progress");
  });
});

describe("linking answers on file", () => {
  it("a weekly check-in, in the coach's words", async () => {
    const o = await ops();
    const r = await o.linkPriorAnswer(caller(), { sessionId: "meet-A", checkinId: "ci-1" });
    expect(r.already).toBe(false);
    const again = await o.linkPriorAnswer(caller(), { sessionId: "meet-A", checkinId: "ci-1" });
    expect(again.already).toBe(true);
    const A = await o.getMeetingForms(caller(), { sessionId: "meet-A" });
    expect(A.links[0]).toMatchObject({ source: "checkin", kind: "prior", status: "submitted" });
    expect(A.links[0].title).toMatch(/^Weekly check-in · /);
    expect(A.links[0].answers).toEqual([
      { id: "training_rating", label: "Training", value: "4/5" },
      { id: "win", label: "Biggest win", value: "Hit 8k steps" },
    ]);
  });

  it("a setup form's saved answers (it can only be linked), and never someone else's", async () => {
    const o = await ops();
    db.rows("nf_submissions").push(
      { id: "setup-1", form_id: GOALS_INTAKE_FORM, client_id: "client-1", status: "pending_review", submitted_at: hoursFromNow(-900), created_at: hoursFromNow(-900) },
      { id: "theirs", form_id: GOALS_INTAKE_FORM, client_id: "client-2", status: "pending_review", submitted_at: hoursFromNow(-900), created_at: hoursFromNow(-900) },
    );
    await expect(o.linkPriorAnswer(caller(), { sessionId: "meet-A", submissionId: "theirs" })).rejects.toThrow(/aren't theirs/);
    const r = await o.linkPriorAnswer(caller(), { sessionId: "meet-A", submissionId: "setup-1" });
    expect(r.linkId).toBeTruthy();
    expect(db.rows("coaching_session_forms")[0]).toMatchObject({ kind: "prior", status: "submitted", submission_id: "setup-1" });
    // sending the same form over linked answers is refused
    await expect(o.linkMeetingForm(caller(), { sessionId: "meet-A", formId: GOALS_INTAKE_FORM, send: true })).rejects.toThrow(/linked already/);
  });

  it("removed and put back", async () => {
    const o = await ops();
    const { linkId } = await o.linkPriorAnswer(caller(), { sessionId: "meet-A", checkinId: "ci-1" });
    await o.unlinkMeetingForm(caller(), { linkId: linkId! });
    expect((await o.getMeetingForms(caller(), { sessionId: "meet-A" })).links).toHaveLength(0);
    await o.restoreMeetingForm(caller(), { linkId: linkId! });
    expect((await o.getMeetingForms(caller(), { sessionId: "meet-A" })).links).toHaveLength(1);
  });
});

describe("the coach hears about it once", () => {
  it("the meeting's coach, per link, opening the meeting", async () => {
    const o = await ops();
    await o.linkMeetingForm(caller(), { sessionId: "meet-B", formId: COMPETITION_PLAN_FORM, send: true });
    const link = db.rows("coaching_session_forms")[0];
    db.rows("nf_submissions").push({ id: "sub-9", form_id: COMPETITION_PLAN_FORM, client_id: "client-1", status: "pending_review", submitted_at: new Date(Date.now() + 1000).toISOString(), created_at: new Date().toISOString() });
    const r = await o.notifyMeetingFormAnswered(db, "sub-9", { actorUserId: "client-user" });
    expect(r).toEqual({ notified: ["coach-user"], sessions: ["meet-B"] });
    expect(appEvents).toEqual([
      { event: "meeting_form_answered", input: { clientId: "client-1", sourceId: link.id, target: "meet-B", actorUserId: "client-user", recipients: ["coach-user"] } },
    ]);
    // settled without a push (the nutrition path)
    appEvents.length = 0;
    const quiet = await o.notifyMeetingFormAnswered(db, "sub-9", { actorUserId: "client-user", push: false });
    expect(quiet.notified).toEqual([]);
    expect(appEvents).toEqual([]);
    // a draft is never news
    db.rows("nf_submissions").push({ id: "d-1", form_id: COMPETITION_PLAN_FORM, client_id: "client-1", status: "in_progress", created_at: new Date().toISOString() });
    expect((await o.notifyMeetingFormAnswered(db, "d-1")).notified).toEqual([]);
  });

  it("a meeting's coach who no longer reaches the client isn't told; the generic push tells whoever does", async () => {
    const o = await ops();
    await o.linkMeetingForm(caller(), { sessionId: "meet-B", formId: COMPETITION_PLAN_FORM, send: true });
    // Marc moved to another coach after meet-B was made
    db.rows("coaches").push({ id: "coach-2", user_id: "coach-2-user" });
    db.rows("clients")[0].assigned_coach_id = "coach-2";
    db.rows("nf_submissions").push({ id: "sub-r", form_id: COMPETITION_PLAN_FORM, client_id: "client-1", status: "pending_review", submitted_at: new Date(Date.now() + 1000).toISOString(), created_at: new Date().toISOString() });
    const r = await o.notifyMeetingFormAnswered(db, "sub-r", { actorUserId: "client-user" });
    // the meeting still reads the answer; nobody is told from it, so nobody is left out of the generic one
    expect(r).toEqual({ notified: [], sessions: ["meet-B"] });
    expect(appEvents).toEqual([]);
    // an admin's meeting still tells them: an admin reaches every client
    db.rows("user_roles").push({ user_id: "admin-user", role: "admin" });
    db.rows("coaching_sessions").find((m) => m.id === "meet-A")!.coach_user_id = "admin-user";
    // meet-B's send was earlier (never the same millisecond), so the next answer is meet-A's
    db.rows("coaching_session_forms").find((l) => l.session_id === "meet-B")!.sent_at = hoursFromNow(-1);
    await o.linkMeetingForm(caller(), { sessionId: "meet-A", formId: COMPETITION_PLAN_FORM, send: true });
    db.rows("nf_submissions").push({ id: "sub-r2", form_id: COMPETITION_PLAN_FORM, client_id: "client-1", status: "pending_review", submitted_at: new Date(Date.now() + 5000).toISOString(), created_at: new Date(Date.now() + 4000).toISOString() });
    const r2 = await o.notifyMeetingFormAnswered(db, "sub-r2", { actorUserId: "client-user" });
    expect(r2).toEqual({ notified: ["admin-user"], sessions: ["meet-A"] });
    expect(appEvents.map((e) => e.input.recipients)).toEqual([["admin-user"]]);
  });
});

describe("reminders", () => {
  it("one push about a day before, never twice; the coach can nudge once a day", async () => {
    const { runMeetingFormReminders } = await import("@/lib/coaching-sessions/form-reminders.server");
    const o = await ops();
    db.rows("coaching_session_forms").push({ id: "L-r", session_id: "meet-B", client_id: "client-1", form_id: COMPETITION_PLAN_FORM, source: "native", kind: "sent", status: "sent", sent_at: hoursFromNow(-30), reminders_enabled: true, reminder_count: 0, created_at: hoursFromNow(-30) });
    const first = await runMeetingFormReminders(db);
    expect(first.sent).toBe(1);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ user: "client-user", title: "Before our call", key: "meeting_form:meet-B:day_before" });
    expect(db.rows("coaching_session_forms")[0].reminder_count).toBe(1);
    const second = await runMeetingFormReminders(db);
    expect(second.sent).toBe(0);
    expect(pushes).toHaveLength(1);
    // the coach's own nudge: once a day
    db.rows("coaching_session_forms")[0].last_reminded_at = hoursFromNow(-25);
    expect(await o.remindMeetingForm(caller(), { linkId: "L-r" })).toMatchObject({ sent: true });
    expect(await o.remindMeetingForm(caller(), { linkId: "L-r" })).toMatchObject({ sent: false, reason: "today" });
    expect(pushes).toHaveLength(2);
  });

  it("the coach's setting off means none", async () => {
    const { runMeetingFormReminders } = await import("@/lib/coaching-sessions/form-reminders.server");
    db.rows("coach_meeting_settings").push({ coach_id: "coach-1", form_reminders: false });
    db.rows("coaching_session_forms").push({ id: "L-r", session_id: "meet-B", client_id: "client-1", form_id: COMPETITION_PLAN_FORM, source: "native", kind: "sent", status: "sent", sent_at: hoursFromNow(-30), reminders_enabled: true, reminder_count: 0, created_at: hoursFromNow(-30) });
    const r = await runMeetingFormReminders(db);
    expect(r.sent).toBe(0);
    expect(pushes).toHaveLength(0);
  });
});

describe("suggestions for a meeting", () => {
  it("what's on file is offered as a link, setup forms only when they filled them in", async () => {
    const o = await ops();
    const none = await o.suggestMeetingForms(caller(), { clientId: "client-1", purpose: "Competition prep" });
    expect(none.suggestions.map((s) => [s.formId, s.action])).toEqual([
      [COMPETITION_PLAN_FORM, "send"],
      [CUE_PROFILE_FORM, "send"],
    ]);
    db.rows("nf_submissions").push({ id: "plan-1", form_id: COMPETITION_PLAN_FORM, client_id: "client-1", status: "pending_review", submitted_at: hoursFromNow(-48), created_at: hoursFromNow(-48) });
    const recent = await o.suggestMeetingForms(caller(), { clientId: "client-1", purpose: "competition_prep", sessionId: "meet-A" });
    expect(recent.suggestions[0]).toMatchObject({ formId: COMPETITION_PLAN_FORM, action: "link", submissionId: "plan-1", linked: false });
    expect(recent.hasApp).toBe(true);
    const progress = await o.suggestMeetingForms(caller(), { clientId: "client-1", purpose: "progress_review" });
    expect(progress.suggestions[0]).toMatchObject({ checkinId: "ci-1", action: "link" });
  });
});

describe("syncQuestionnaire: a meeting reads only its own pre-call answers", () => {
  const real = () => vi.importActual<typeof import("@/lib/coaching-sessions/sessions.server")>("@/lib/coaching-sessions/sessions.server");
  const preCallQuestion = { id: "pq", form_id: PRE_CALL_FORM, label: "How's training feeling?", order_index: 0, question_type: "short_text", validation: { session_key: "training_feel" }, archived_at: null };

  it("two meetings asked: the answer after the second send is the second meeting's", async () => {
    const { syncQuestionnaire } = await real();
    const A = db.rows("coaching_sessions").find((s) => s.id === "meet-A")!;
    const B = db.rows("coaching_sessions").find((s) => s.id === "meet-B")!;
    A.questionnaire = { sent_at: hoursFromNow(-48), keys: ["training_feel"], answers: {} };
    B.questionnaire = { sent_at: hoursFromNow(-24), keys: ["training_feel"], answers: {} };
    db.rows("nf_questions").push(preCallQuestion);
    db.rows("coaching_session_forms").push(
      { id: "pc-A", session_id: "meet-A", client_id: "client-1", form_id: PRE_CALL_FORM, source: "native", kind: "sent", status: "submitted", submission_id: "pre-1", sent_at: A.questionnaire.sent_at },
      { id: "pc-B", session_id: "meet-B", client_id: "client-1", form_id: PRE_CALL_FORM, source: "native", kind: "sent", status: "submitted", submission_id: "pre-1", sent_at: B.questionnaire.sent_at },
    );
    db.rows("nf_submissions").push({ id: "pre-1", form_id: PRE_CALL_FORM, client_id: "client-1", status: "pending_review", submitted_at: hoursFromNow(-2), created_at: hoursFromNow(-3) });
    db.rows("nf_answers").push({ submission_id: "pre-1", question_id: "pq", value_text: "Heavy but good" });
    expect(await syncQuestionnaire(db, A)).toBeNull();
    const b = await syncQuestionnaire(db, B);
    expect(b).toMatchObject({ submission_id: "pre-1", answers: { training_feel: { label: "How's training feeling?", text: "Heavy but good" } } });
  });

  it("before links existed: each meeting's own send decides", async () => {
    const { syncQuestionnaire } = await real();
    const A = db.rows("coaching_sessions").find((s) => s.id === "meet-A")!;
    const B = db.rows("coaching_sessions").find((s) => s.id === "meet-B")!;
    A.questionnaire = { sent_at: hoursFromNow(-48), keys: ["training_feel"], answers: {} };
    B.questionnaire = { sent_at: hoursFromNow(-24), keys: ["training_feel"], answers: {} };
    db.rows("nf_questions").push(preCallQuestion);
    // answered between the two sends: the first meeting's
    db.rows("nf_submissions").push({ id: "pre-0", form_id: PRE_CALL_FORM, client_id: "client-1", status: "pending_review", submitted_at: hoursFromNow(-30), created_at: hoursFromNow(-31) });
    db.rows("nf_answers").push({ submission_id: "pre-0", question_id: "pq", value_text: "Fine" });
    expect(await syncQuestionnaire(db, A)).toMatchObject({ submission_id: "pre-0" });
    expect(await syncQuestionnaire(db, B)).toBeNull();
  });
});
