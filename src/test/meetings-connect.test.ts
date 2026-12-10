import { describe, expect, it, vi } from "vitest";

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
import {
  deckSummaryOf,
  formsLine,
  laterMeetingOf,
  meetingAccess,
  newAnswersNotice,
  nextConversation,
  recapDraft,
  sessionFormsOf,
  type FormLinkLike,
  type SessionForm,
} from "@/lib/coaching-sessions/connect";
import { buildDeck, applyDeckOp, type Deck } from "@/lib/coaching-sessions/deck";
import { draftGamePlan } from "@/lib/coaching-sessions/presentation";
import { planAgenda, type Agenda, type SessionPrep } from "@/lib/coaching-sessions/prepare";
import { formCountWords } from "@/components/coaching-sessions/meeting-links";

/**
 * How a meeting's parts connect on the coach's screens (connect.ts): the
 * forms linked to it and answers that came in after the plan, its
 * presentation in a few numbers, how the call happens (Join · Call · Copy),
 * the next conversation an analysis agreed on, and the recap drafted from
 * what the slides showed.
 */

const link = (x: Partial<FormLinkLike>): FormLinkLike => ({
  id: "l1",
  formId: "f1",
  title: "Before our call",
  status: "not_started",
  required: false,
  answers: [],
  unanswered: [],
  submittedAt: null,
  kind: "sent",
  sentAt: "2026-12-01T15:00:00.000Z",
  answersUpdatedAt: null,
  updatesAvailable: false,
  isPreCall: false,
  ...x,
});

describe("the meeting's forms", () => {
  it("reads each link as the deck's summary plus where it stands, removed ones left out", () => {
    const forms = sessionFormsOf([
      link({
        id: "a",
        status: "submitted",
        answers: [{ id: "q1", label: "How's training?", value: "Good" }],
        submittedAt: "2026-12-01T18:00:00Z",
        updatesAvailable: true,
        isPreCall: true,
      }),
      link({ id: "b", status: "cancelled" }),
      link({ id: "c", status: "partial", title: "Meet checklist", required: true }),
    ]);
    expect(forms.map((f) => f.linkId)).toEqual(["a", "c"]);
    expect(forms[0]).toMatchObject({
      formId: "f1",
      status: "submitted",
      updatesAvailable: true,
      isPreCall: true,
      kind: "sent",
    });
    expect(forms[1]).toMatchObject({ status: "partial", required: true });
    expect(sessionFormsOf(null)).toEqual([]);
  });

  it("says in a few words how they stand", () => {
    expect(formsLine([])).toBeNull();
    expect(formsLine([{ status: "submitted", updatesAvailable: false }])).toBe(
      "1 form · 1 answered",
    );
    expect(
      formsLine([
        { status: "not_started", updatesAvailable: false },
        { status: "partial", updatesAvailable: false },
      ]),
    ).toBe("2 forms");
    expect(formCountWords({ linked: 3, answered: 2, updates: 1 })).toBe("3 forms · 2 answered");
    expect(formCountWords({ linked: 0, answered: 0, updates: 0 })).toBeNull();
  });
});

describe("new answers after the plan was made", () => {
  const forms = sessionFormsOf([
    link({
      id: "a",
      title: "Before our call",
      status: "submitted",
      updatesAvailable: true,
      submittedAt: "2026-12-01T18:00:00Z",
    }),
    link({
      id: "b",
      title: "Meet checklist",
      status: "submitted",
      updatesAvailable: true,
      submittedAt: "2026-12-01T19:00:00Z",
      answersUpdatedAt: "2026-12-02T08:00:00Z",
    }),
    link({ id: "c", title: "Read already", status: "submitted", updatesAvailable: false }),
    // a draft is never "new answers" (only what they sent)
    link({ id: "d", title: "Still typing", status: "partial", updatesAvailable: true }),
  ]);

  it("names the client and the forms, the newest answer first", () => {
    const n = newAnswersNotice(forms, "Marc", "ready");
    expect(n?.headline).toBe("New answers from Marc");
    expect(n?.titles).toEqual(["Meet checklist", "Before our call"]);
    expect(n?.latestAt).toBe("2026-12-02T08:00:00Z");
    expect(n?.forms.map((f) => f.linkId)).toEqual(["b", "a"]);
  });

  it("is nothing once read, on a finished meeting, or with no forms", () => {
    expect(
      newAnswersNotice(
        forms.map((f) => ({ ...f, updatesAvailable: false })),
        "Marc",
        "ready",
      ),
    ).toBeNull();
    expect(newAnswersNotice(forms, "Marc", "done")).toBeNull();
    expect(newAnswersNotice(forms, "Marc", "cancelled")).toBeNull();
    expect(newAnswersNotice(null, "Marc")).toBeNull();
    expect(newAnswersNotice(forms, null, "ready")?.headline).toBe("New answers from your client");
  });
});

describe("how the call happens", () => {
  const now = new Date("2026-12-02T15:50:00Z");
  const at = { startsAt: "2026-12-02T16:00:00Z", endsAt: "2026-12-02T16:30:00Z" };

  it("a Meet joins by its link (Join and Copy link), joinable from 15 minutes before", () => {
    const a = meetingAccess(
      { ...at, method: "meet", joinUrl: "https://meet.google.com/abc-defg-hij" },
      now,
    )!;
    expect(a).toMatchObject({
      method: "meet",
      label: "Google Meet",
      joinUrl: "https://meet.google.com/abc-defg-hij",
      telUrl: null,
      joinable: true,
    });
    expect(a.copy).toEqual({ label: "Copy link", value: "https://meet.google.com/abc-defg-hij" });
    expect(
      meetingAccess(
        { ...at, method: "meet", joinUrl: "https://meet.google.com/x" },
        new Date("2026-12-02T15:00:00Z"),
      )!.joinable,
    ).toBe(false);
  });

  it("a Meet whose link Google hasn't made yet says so and offers nothing to tap", () => {
    expect(meetingAccess({ ...at, method: "meet", joinUrl: null }, now)).toMatchObject({
      joinUrl: null,
      copy: null,
      detail: "Google is still making the link",
      joinable: false,
    });
  });

  it("the coach's own link joins like a Meet; a link that isn't https is never offered", () => {
    expect(
      meetingAccess({ ...at, method: "custom", joinUrl: "https://zoom.us/j/1" }, now),
    ).toMatchObject({ label: "Video link", joinUrl: "https://zoom.us/j/1" });
    expect(
      meetingAccess({ ...at, method: "custom", joinUrl: "http://zoom.us/j/1" }, now),
    ).toMatchObject({ joinUrl: null, detail: "No link set for this call" });
  });

  it("a phone call the coach makes has Call (tel:) and Copy number; one they make shows only the number", () => {
    const mine = meetingAccess(
      { ...at, method: "phone", phoneDirection: "coach_calls", phone: "(204) 555-0100" },
      now,
    )!;
    expect(mine).toMatchObject({
      label: "Phone call",
      telUrl: "tel:2045550100",
      detail: "You call them on (204) 555-0100",
      joinUrl: null,
      joinable: false,
    });
    expect(mine.copy).toEqual({ label: "Copy number", value: "(204) 555-0100" });
    const theirs = meetingAccess(
      { ...at, method: "phone", phoneDirection: "client_calls", phone: "204-555-0199" },
      now,
    )!;
    expect(theirs).toMatchObject({ telUrl: null, detail: "They call you on 204-555-0199" });
    expect(
      meetingAccess({ ...at, method: "phone", phoneDirection: "coach_calls", phone: null }, now),
    ).toMatchObject({ telUrl: null, copy: null, detail: "You call them (no number on file)" });
  });

  it("in person says where; a booking from before the method was stored reads its link or its place", () => {
    expect(
      meetingAccess({ ...at, method: "in_person", location: "800 Vaughan Ave" }, now),
    ).toMatchObject({
      label: "In person",
      detail: "800 Vaughan Ave",
      copy: { label: "Copy address", value: "800 Vaughan Ave" },
    });
    expect(
      meetingAccess({ ...at, method: null, meetLink: "https://meet.google.com/old" }, now),
    ).toMatchObject({ method: "meet", joinUrl: "https://meet.google.com/old" });
    expect(meetingAccess({ ...at, method: null, location: "The gym" }, now)).toMatchObject({
      method: "in_person",
      detail: "The gym",
    });
    expect(meetingAccess(null)).toBeNull();
  });
});

const prep = (): SessionPrep => ({
  objective: "Set up the next block",
  outcome: "They leave knowing the next block",
  connect: [],
  goingWell: [{ text: "Squat up 10 kg this block", source: "record", slot: "win-squat" }],
  observations: [{ text: "Bench stalled for three weeks", source: "record", slot: "bench-stall" }],
  improve: [],
  recommendations: [{ text: "Add a paused bench day", source: "coach", slot: "rec-pause" }],
  athleteNeeds: [],
  coachNeeds: [],
  clientActions: [{ text: "Log every top set", source: "coach", slot: "action-log" }],
  coachActions: [],
  clarify: [],
  missing: [],
  decisions: [],
  milestones: [],
  nextObjective: "Pick the meet",
  carriedOver: [],
});
const agenda = (): Agenda =>
  planAgenda(prep(), {
    minutes: 30,
    format: "call",
    firstName: "Marc",
    now: "2026-12-01T00:00:00Z",
  });
/** the plan's point id for a line of the prep */
const pointOf = (text: string) => {
  for (const s of agenda().sections) for (const i of s.items) if (i.text === text) return i.id;
  throw new Error(`no point for ${text}`);
};

describe("the presentation in a few numbers", () => {
  it("counts slides, shown ones, updates and Cleo's drafts, and lists what the client saw", () => {
    const deck = buildDeck(agenda(), { firstName: "Marc", now: "2026-12-01T00:00:00Z" });
    const sum = deckSummaryOf(deck, false)!;
    expect(sum.stored).toBe(false);
    expect(sum.slides).toBe(deck.slides.length);
    expect(sum.shown).toBe(deck.slides.filter((s) => !s.hidden).length);
    expect(sum.updates).toBe(0);
    expect(sum.drafts).toBe(0);
    expect(sum.updatedAt).toBeNull();
    expect(sum.shownTitles.length).toBe(sum.shown);
    const hidden = applyDeckOp(
      deck,
      { op: "hide", id: deck.slides[1]!.id, hidden: true },
      "2026-12-01T01:00:00Z",
    );
    const after = deckSummaryOf(hidden, true)!;
    expect(after.shown).toBe(sum.shown - 1);
    expect(after.shownTitles).not.toContain(deck.slides[1]!.title);
    expect(after.stored).toBe(true);
    expect(deckSummaryOf(null, false)).toBeNull();
  });
});

describe("the next conversation", () => {
  const followUp = {
    level: "touch_base",
    when: "in two weeks",
    why: "Check the paused bench is moving",
  };

  it("is a touch-base or a call, around when the meeting said, with what it's for", () => {
    const n = nextConversation({
      followUp,
      meetingOn: "2026-12-02",
      later: null,
      suggestion: null,
    })!;
    expect(n).toMatchObject({
      level: "touch_base",
      levelWords: "A touch-base",
      minutes: 15,
      state: "open",
      aroundDate: "2026-12-16",
      purpose: "Follow up: Check the paused bench is moving",
      suggestionId: null,
      attachSessionId: null,
    });
    expect(
      nextConversation({
        followUp: { level: "call", when: null, why: null },
        meetingOn: "2026-12-02",
        later: null,
        suggestion: null,
      }),
    ).toMatchObject({
      level: "call",
      minutes: 30,
      purpose: "Follow up on our last meeting",
      aroundDate: "2026-12-16",
    });
  });

  it("says when it's booked, and never offers to book it again", () => {
    const n = nextConversation({
      followUp,
      meetingOn: "2026-12-02",
      later: { id: "m2", at: "2026-12-15T16:00:00Z", state: "booked" },
      suggestion: { id: "s1", status: "booked", sessionId: "m2" },
    })!;
    expect(n).toMatchObject({
      state: "booked",
      meetingId: "m2",
      meetingAt: "2026-12-15T16:00:00Z",
      suggestionId: null,
      attachSessionId: null,
    });
  });

  it("books onto the meeting already made for it (a prepared suggestion, or one the coach made) and marks the suggestion", () => {
    const fromSweep = nextConversation({
      followUp,
      meetingOn: "2026-12-02",
      later: null,
      suggestion: { id: "s1", status: "prepared", sessionId: "m9" },
    })!;
    expect(fromSweep).toMatchObject({
      state: "prepared",
      meetingId: "m9",
      attachSessionId: "m9",
      suggestionId: "s1",
    });
    const mine = nextConversation({
      followUp,
      meetingOn: "2026-12-02",
      later: { id: "m3", at: null, state: "prepared" },
      suggestion: { id: "s1", status: "open", sessionId: null },
    })!;
    expect(mine).toMatchObject({ state: "prepared", attachSessionId: "m3", suggestionId: "s1" });
  });

  it("books with the form the sweep suggested for it (still optional), never once it's booked", () => {
    const open = nextConversation({
      followUp,
      meetingOn: "2026-12-02",
      later: null,
      suggestion: { id: "s1", status: "open", sessionId: null, formId: "form-precall" },
    })!;
    expect(open.formId).toBe("form-precall");
    const booked = nextConversation({
      followUp,
      meetingOn: "2026-12-02",
      later: null,
      suggestion: { id: "s1", status: "booked", sessionId: "m2", formId: "form-precall" },
    })!;
    expect(booked).toMatchObject({ state: "booked", meetingId: "m2", formId: null });
  });

  it("a meeting that already happened since doesn't count as the next one, and no follow-up means nothing", () => {
    expect(
      nextConversation({
        followUp,
        meetingOn: "2026-12-02",
        later: { id: "m4", at: "2026-12-10", state: "done" },
        suggestion: null,
      })?.state,
    ).toBe("open");
    expect(
      nextConversation({ followUp: null, meetingOn: "2026-12-02", later: null, suggestion: null }),
    ).toBeNull();
    expect(
      nextConversation({
        followUp: { level: "", when: "", why: "" },
        meetingOn: null,
        later: null,
        suggestion: null,
      }),
    ).toBeNull();
  });
});

describe("the meeting after this one", () => {
  const row = (x: any) => ({
    status: "ready",
    scheduled_at: null,
    created_at: "2026-12-03T00:00:00Z",
    pt_session_id: null,
    auto_prepared: false,
    suggestion_id: null,
    coach_reviewed_at: null,
    ...x,
  });
  it("a booked call first, then one made and not booked, then one that already happened", () => {
    expect(
      laterMeetingOf([
        row({ id: "a" }),
        row({ id: "b", pt_session_id: "p", scheduled_at: "2026-12-20T16:00:00Z" }),
      ]),
    ).toEqual({ id: "b", at: "2026-12-20T16:00:00Z", state: "booked" });
    expect(laterMeetingOf([row({ id: "a" }), row({ id: "d", status: "done" })])).toMatchObject({
      id: "a",
      state: "prepared",
    });
    expect(
      laterMeetingOf([row({ id: "d", status: "done", scheduled_at: "2026-12-04T16:00:00Z" })]),
    ).toEqual({ id: "d", at: "2026-12-04T16:00:00Z", state: "done" });
    expect(laterMeetingOf([])).toBeNull();
  });
  it("never counts a cancelled meeting or a suggestion nobody opened", () => {
    expect(
      laterMeetingOf([
        row({ id: "x", status: "cancelled", pt_session_id: "p" }),
        row({ id: "y", auto_prepared: true, suggestion_id: "s" }),
      ]),
    ).toBeNull();
    expect(
      laterMeetingOf([
        row({
          id: "y",
          auto_prepared: true,
          suggestion_id: "s",
          coach_reviewed_at: "2026-12-04T00:00:00Z",
        }),
      ]),
    ).toMatchObject({ id: "y", state: "prepared" });
  });
});

describe("the recap reads what the slides showed", () => {
  const commitments = [
    { owner: "athlete" as const, text: "Film every top set", status: "open", confirmed: true },
    { owner: "coach" as const, text: "Send the new block", status: "open", confirmed: true },
  ];

  it("without a presentation on file it's the plan's draft, unchanged", () => {
    expect(
      recapDraft({
        agenda: agenda(),
        deck: null,
        decisions: ["Paused bench on Fridays"],
        commitments,
      }),
    ).toEqual(draftGamePlan(agenda(), ["Paused bench on Fridays"], commitments));
  });

  const slideWith = (deck: Deck, pointId: string) => {
    const s = deck.slides.find((x) => x.bullets.some((b) => b.pointId === pointId))!;
    return { slide: s, bullet: s.bullets.find((b) => b.pointId === pointId)! };
  };

  it("files each shown point by the plan stage it came from, whatever slide the template put it on", () => {
    const deck: Deck = buildDeck(agenda(), { firstName: "Marc", now: "2026-12-01T00:00:00Z" });
    const plan = recapDraft({
      agenda: agenda(),
      deck,
      decisions: ["Paused bench on Fridays"],
      commitments,
    });
    expect(plan.goingWell).toEqual(["Squat up 10 kg this block"]);
    expect(plan.improving).toEqual(expect.arrayContaining(["Bench stalled for three weeks"]));
    expect(plan.agreed).toEqual(["Paused bench on Fridays"]);
    expect(plan.athleteDoes).toEqual(["Film every top set"]);
    expect(plan.coachDoes).toEqual(["Send the new block"]);
    expect(plan.next).toBe("Pick the meet");
    // the plan's own private action isn't on the screen, so it isn't in the recap
    expect(
      recapDraft({ agenda: agenda(), deck, decisions: [], commitments: [] }).athleteDoes,
    ).toEqual([]);
  });

  it("a point the coach put on the screen in the slides reaches the recap, though the plan kept it private", () => {
    const deck: Deck = buildDeck(agenda(), { firstName: "Marc", now: "2026-12-01T00:00:00Z" });
    const log = slideWith(deck, pointOf("Log every top set"));
    const shared = applyDeckOp(
      deck,
      { op: "bullet_share", slideId: log.slide.id, id: log.bullet.id, share: true },
      "2026-12-01T01:00:00Z",
    );
    expect(draftGamePlan(agenda(), [], []).athleteDoes).toEqual([]);
    expect(
      recapDraft({ agenda: agenda(), deck: shared, decisions: [], commitments: [] }).athleteDoes,
    ).toEqual(["Log every top set"]);
  });

  it("follows the coach's edits: a point taken off the screen never reaches the recap, a reworded one reads as shown", () => {
    const deck: Deck = buildDeck(agenda(), { firstName: "Marc", now: "2026-12-01T00:00:00Z" });
    const squat = slideWith(deck, pointOf("Squat up 10 kg this block"));
    let edited = applyDeckOp(
      deck,
      { op: "bullet_share", slideId: squat.slide.id, id: squat.bullet.id, share: false },
      "2026-12-01T01:00:00Z",
    );
    expect(
      recapDraft({ agenda: agenda(), deck: edited, decisions: [], commitments: [] }).goingWell,
    ).toEqual([]);
    const bench = slideWith(edited, pointOf("Bench stalled for three weeks"));
    edited = applyDeckOp(
      edited,
      {
        op: "bullet_edit",
        slideId: bench.slide.id,
        id: bench.bullet.id,
        text: "Bench has stalled since Nov 10",
      },
      "2026-12-01T01:05:00Z",
    );
    const plan = recapDraft({ agenda: agenda(), deck: edited, decisions: [], commitments: [] });
    expect(plan.improving).toContain("Bench has stalled since Nov 10");
    expect(plan.improving).not.toContain("Bench stalled for three weeks");
    // a hidden slide shows nothing, so the recap leaves it out too
    const hidden = applyDeckOp(
      deck,
      {
        op: "hide",
        id: slideWith(deck, pointOf("Squat up 10 kg this block")).slide.id,
        hidden: true,
      },
      "2026-12-01T01:10:00Z",
    );
    expect(
      recapDraft({ agenda: agenda(), deck: hidden, decisions: [], commitments: [] }).goingWell,
    ).toEqual([]);
  });
});

// keep the type honest: a SessionForm is a MeetingFormSummary the deck can read
const _typecheck: SessionForm = sessionFormsOf([link({})])[0]!;
void _typecheck;

/* ------------------------------------------------------------------ */
/* getSession: what the command centre reads, on an in-memory database */

describe("getSession carries the meeting's forms, presentation, access and next conversation", () => {
  const H = 3_600_000;
  const at = (h: number) => new Date(Date.now() + h * H).toISOString();
  const FORM = "11111111-1111-4111-8111-111111111111";

  async function seeded() {
    const { FakeDb } = await import("./helpers/fake-supabase");
    const db = new FakeDb({
      clients: [
        {
          id: "c1",
          first_name: "Marc",
          full_name: "Marc Asugui",
          user_id: "client-user",
          preferred_weight_unit: "lb",
          phone: "(204) 555-0100",
        },
      ],
      coaching_sessions: [
        {
          id: "m-done",
          client_id: "c1",
          status: "done",
          format: "call",
          scheduled_at: at(-72),
          created_at: at(-96),
          updated_at: at(-70),
          agenda: agenda(),
          deck: null,
          live: { started_at: at(-72), decisions: ["Paused bench on Fridays"] },
          analysis: {
            summary: "Good call",
            followUp: { level: "touch_base", when: "in two weeks", why: "Check the paused bench" },
          },
          questionnaire: null,
          changes: [],
        },
        {
          id: "m-next",
          client_id: "c1",
          status: "ready",
          format: "call",
          pt_session_id: "p-next",
          scheduled_at: at(240),
          created_at: at(-24),
          updated_at: at(-24),
          agenda: agenda(),
          questionnaire: null,
          changes: [],
        },
        {
          id: "m-old",
          client_id: "c1",
          status: "done",
          format: "call",
          scheduled_at: at(-400),
          created_at: at(-410),
          updated_at: at(-400),
          agenda: null,
          questionnaire: null,
          changes: [],
        },
        {
          id: "m-phone",
          client_id: "c1",
          status: "ready",
          format: "call",
          pt_session_id: "p-phone",
          scheduled_at: at(30),
          created_at: at(-10),
          updated_at: at(-10),
          agenda: agenda(),
          questionnaire: null,
          changes: [],
          purpose: "Program review",
        },
      ],
      pt_sessions: [
        {
          id: "p-next",
          client_id: "c1",
          title: "General Call",
          status: "Scheduled",
          starts_at: at(240),
          ends_at: at(240.5),
          meeting_method: "meet",
          meet_link: "https://meet.google.com/abc-defg-hij",
        },
        {
          id: "p-phone",
          client_id: "c1",
          title: "General Call",
          status: "Scheduled",
          starts_at: at(30),
          ends_at: at(30.5),
          meeting_method: "phone",
          phone_direction: "coach_calls",
          host_coach_id: "coach-1",
        },
      ],
      pt_session_change_requests: [],
      meeting_suggestions: [
        {
          id: "s-fu",
          client_id: "c1",
          dedupe_key: "c1:followup:m-done",
          kind: "followup",
          status: "booked",
          session_id: "m-next",
          created_at: at(-48),
        },
      ],
      coaching_session_commitments: [],
      coaching_session_recommendations: [],
      client_intelligence: [],
      coaching_session_audio: [],
      coaching_session_events: [],
      nf_forms: [
        {
          id: FORM,
          title: "Training check",
          form_type: "check_in",
          allow_updates: false,
          settings: {},
        },
      ],
      nf_questions: [
        {
          id: "q1",
          form_id: FORM,
          label: "How did the block feel?",
          order_index: 0,
          question_type: "long_text",
          required: true,
          validation: {},
          archived_at: null,
        },
      ],
      nf_submissions: [
        {
          id: "sub-1",
          form_id: FORM,
          client_id: "c1",
          status: "pending_review",
          submitted_at: at(-2),
          created_at: at(-3),
          updated_at: at(-2),
        },
      ],
      nf_answers: [{ submission_id: "sub-1", question_id: "q1", value_text: "Heavy but good" }],
      coaching_session_forms: [
        {
          id: "L1",
          session_id: "m-phone",
          client_id: "c1",
          form_id: FORM,
          source: "native",
          kind: "sent",
          status: "submitted",
          submission_id: "sub-1",
          submitted_at: at(-2),
          updates_available: true,
          sent_at: at(-20),
          reminders_enabled: true,
          reminder_count: 0,
          created_at: at(-20),
        },
      ],
    });
    // PostgREST's or() with a quoted-free and(...) group, as getSession sends it
    return db;
  }

  it("a finished meeting: what it asked and showed, and the next conversation already booked", async () => {
    const db = await seeded();
    h.db = db;
    const { getSession } = await import("@/lib/coaching-sessions/sessions.ops.server");
    const r: any = await getSession(
      { supabase: db, userId: "coach-user", trusted: true, cleo: false },
      { sessionId: "m-done" },
    );
    expect(r.forms).toEqual([]);
    expect(r.deck).toMatchObject({ stored: false, template: expect.any(String) });
    expect(r.deck.shown).toBeGreaterThan(0);
    expect(r.deck.shownTitles.length).toBe(r.deck.shown);
    expect(r.access).toBeNull();
    expect(r.nextConversation).toMatchObject({
      level: "touch_base",
      state: "booked",
      meetingId: "m-next",
      suggestionId: null,
      minutes: 15,
    });
  });

  it("a booked phone call: Call and Copy for the coach, and new answers to review", async () => {
    const db = await seeded();
    h.db = db;
    const { getSession } = await import("@/lib/coaching-sessions/sessions.ops.server");
    const r: any = await getSession(
      { supabase: db, userId: "coach-user", trusted: true, cleo: false },
      { sessionId: "m-phone" },
    );
    expect(r.access).toMatchObject({
      method: "phone",
      telUrl: "tel:2045550100",
      copy: { label: "Copy number", value: "(204) 555-0100" },
    });
    expect(r.readiness.items.find((i: any) => i.key === "access")).toMatchObject({
      value: "Phone call",
      tone: "done",
    });
    expect(r.forms).toHaveLength(1);
    expect(r.forms[0]).toMatchObject({
      linkId: "L1",
      title: "Training check",
      status: "submitted",
      updatesAvailable: true,
    });
    expect(r.forms[0].answers).toEqual([
      { id: "q1", label: "How did the block feel?", value: "Heavy but good" },
    ]);
    expect(newAnswersNotice(r.forms, r.firstName, r.session.status)?.headline).toBe(
      "New answers from Marc",
    );
    expect(r.nextConversation).toBeNull();
  });

  it("forms that can't be read never fail the meeting", async () => {
    const db = await seeded();
    const orig = db.from.bind(db);
    (db as any).from = (t: string) => {
      if (t === "coaching_session_forms") throw new Error("boom");
      return orig(t);
    };
    h.db = db;
    const { getSession } = await import("@/lib/coaching-sessions/sessions.ops.server");
    const r: any = await getSession(
      { supabase: db, userId: "coach-user", trusted: true, cleo: false },
      { sessionId: "m-phone" },
    );
    expect(r.forms).toBeNull();
    expect(r.deck.shown).toBeGreaterThan(0);
  });
});
