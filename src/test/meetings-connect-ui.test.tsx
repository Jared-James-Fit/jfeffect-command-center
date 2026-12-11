/**
 * The meeting's screens render what connect.ts decided (Calls & Meetings, Dec
 * 2 2026): the command centre's Prepare stage (new answers pinned with Review,
 * how they meet with Join · Call · Copy, Book this meeting when it isn't on the
 * calendar, the presentation and forms cards), the Execute stage's record of
 * what was asked, shown and decided and its next conversation, and the meeting
 * strip's Slides and Book.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Calls & Meetings ships behind CALLS_MEETINGS_RELEASED (off until its schema is in):
// these tests cover the feature as it behaves once it's released.
vi.mock("@/lib/coaching-sessions/release", async (orig) => ({
  ...(await orig<typeof import("@/lib/coaching-sessions/release")>()),
  CALLS_MEETINGS_RELEASED: true,
  requireMeetingRelease: () => {},
  meetingProjection: (columns: string) => columns,
}));
vi.mock("@tanstack/react-start", () => {
  const chain = (): any => {
    const c: any = {
      middleware: () => c,
      inputValidator: () => c,
      validator: () => c,
      server: () => c,
      client: () => c,
      handler: () => vi.fn(),
    };
    return c;
  };
  return {
    useServerFn: (fn: unknown) => fn,
    createServerFn: chain,
    createMiddleware: chain,
    createIsomorphicFn: chain,
    createServerOnlyFn: (f: any) => f,
    createClientOnlyFn: (f: any) => f,
  };
});
vi.mock("@tanstack/react-router", async () => {
  const { createElement: h } = await import("react");
  return {
    Link: ({ children, to, hash, ...rest }: any) =>
      h(
        "a",
        {
          href: `${String(to ?? "")}${hash ? `#${hash}` : ""}`,
          "data-to": to,
          ...Object.fromEntries(
            Object.entries(rest).filter(([k]) => k.startsWith("data-") || k === "aria-label"),
          ),
        },
        children,
      ),
    useNavigate: () => () => undefined,
    useRouter: () => ({ navigate: () => undefined }),
    useLocation: () => ({ pathname: "/admin/meetings/m1", hash: "" }),
  };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({}),
    rpc: async () => ({ data: null, error: null }),
    auth: { getUser: async () => ({ data: { user: null } }) },
  },
}));

const { buildDeck } = await import("@/lib/coaching-sessions/deck");
const { planAgenda } = await import("@/lib/coaching-sessions/prepare");
const { meetingAccess, deckSummaryOf, nextConversation } =
  await import("@/lib/coaching-sessions/connect");
const { MeetingCommandCentre } = await import("@/components/coaching-sessions/command-centre");
const { SessionAfter } = await import("@/components/coaching-sessions/session-after");
const { MeetingStrip, nextMeetingKey } =
  await import("@/components/coaching-sessions/meeting-strip");
const { sessionKey } = await import("@/components/coaching-sessions/keys");

const NOW = "2026-12-02T15:00:00.000Z";
const agenda = planAgenda(
  {
    objective: "Set up the next block",
    outcome: "They leave knowing the next block",
    connect: [],
    goingWell: [{ text: "Squat up 10 kg this block", source: "record", slot: "win-squat" }],
    observations: [
      { text: "Bench stalled for three weeks", source: "record", slot: "bench-stall" },
    ],
    improve: [],
    recommendations: [],
    athleteNeeds: [],
    coachNeeds: [],
    clientActions: [],
    coachActions: [],
    clarify: [],
    missing: [],
    decisions: [],
    milestones: [],
    nextObjective: "Pick the meet",
    carriedOver: [],
  } as any,
  { minutes: 30, format: "call", firstName: "Marc", now: NOW },
);
const answered = {
  linkId: "L1",
  formId: "f1",
  title: "Training check",
  status: "submitted" as const,
  required: false,
  answers: [{ id: "q1", label: "How did the block feel?", value: "Heavy but good" }],
  unanswered: [],
  submittedAt: "2026-12-02T12:00:00.000Z",
  kind: "sent" as const,
  sentAt: "2026-12-01T12:00:00.000Z",
  answersUpdatedAt: null,
  updatesAvailable: true,
  isPreCall: false,
};

const base = (session: any, extra: any = {}) => ({
  session: {
    id: "m1",
    client_id: "c1",
    status: "ready",
    format: "call",
    agenda,
    live: {},
    questionnaire: null,
    write_up_status: "none",
    changes: [],
    updated_at: NOW,
    created_at: NOW,
    ...session,
  },
  firstName: "Marc",
  clientName: "Marc Asugui",
  hasApp: true,
  unit: "lb",
  cleo: false,
  questions: null,
  reviewedBefore: null,
  changesSinceReview: [],
  appointment: null,
  readiness: null,
  audio: [],
  commitments: [],
  recommendations: [],
  intelligence: [],
  memories: [],
  access: null,
  forms: [],
  deck: deckSummaryOf(buildDeck(agenda, { firstName: "Marc", now: NOW }), false),
  nextConversation: null,
  ...extra,
});

function render(el: any, seed?: (qc: QueryClient) => void) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  seed?.(qc);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, el));
}

describe("the command centre's Prepare stage", () => {
  it("pins new answers with Review, offers Schedule when it isn't booked, and keeps forms collapsed", () => {
    const html = render(createElement(MeetingCommandCentre, { sessionId: "m1" }), (qc) =>
      qc.setQueryData(sessionKey("m1"), base({}, { forms: [answered] })),
    );
    expect(html).toContain("data-new-answers-notice");
    expect(html).toContain("New answers from Marc");
    expect(html).toContain("Training check");
    expect(html).toContain("data-review-new-answers");
    expect(html).toContain("data-book-this-meeting");
    expect(html).toContain("Schedule");
    expect(html).toContain('id="slides"');
    expect(html).toContain("data-deck-summary");
    expect(html).toContain('id="forms"');
    expect(html).not.toContain("data-meeting-forms");
    expect(html).toContain("data-start-meeting");
  });

  it("a booked phone call: Call and Copy number, and Reschedule or cancel, never a Join", () => {
    const appointment = {
      ptSessionId: "p1",
      title: "General Call",
      startsAt: "2026-12-03T16:00:00Z",
      endsAt: "2026-12-03T16:30:00Z",
      location: null,
      meetLink: null,
      method: "phone",
      state: "confirmed",
      status: "Scheduled",
      pendingChange: null,
    };
    const access = meetingAccess({
      ...appointment,
      method: "phone",
      phoneDirection: "coach_calls",
      phone: "(204) 555-0100",
    } as any);
    const html = render(createElement(MeetingCommandCentre, { sessionId: "m1" }), (qc) =>
      qc.setQueryData(sessionKey("m1"), base({ pt_session_id: "p1" }, { appointment, access })),
    );
    expect(html).toContain('data-meeting-access="phone"');
    expect(html).toContain('href="tel:2045550100"');
    expect(html).toContain("Copy number");
    expect(html).toContain("Reschedule or cancel");
    expect(html).not.toContain("data-join");
    expect(html).not.toContain("Book this meeting");
  });

  it("a Meet: Join and Copy link", () => {
    const appointment = {
      ptSessionId: "p1",
      title: "General Call",
      startsAt: "2026-12-03T16:00:00Z",
      endsAt: "2026-12-03T16:30:00Z",
      location: null,
      meetLink: "https://meet.google.com/abc",
      method: "meet",
      state: "scheduled",
      status: "Scheduled",
      pendingChange: null,
    };
    const access = meetingAccess({ ...appointment, joinUrl: "https://meet.google.com/abc" } as any);
    const html = render(createElement(MeetingCommandCentre, { sessionId: "m1" }), (qc) =>
      qc.setQueryData(sessionKey("m1"), base({ pt_session_id: "p1" }, { appointment, access })),
    );
    expect(html).toContain('href="https://meet.google.com/abc"');
    expect(html).toContain("Copy link");
  });
});

describe("after the meeting", () => {
  const done = (extra: any = {}) =>
    base(
      {
        status: "done",
        live: { started_at: NOW, decisions: ["Paused bench on Fridays"] },
        analysis: null,
      },
      {
        forms: [{ ...answered, updatesAvailable: false }],
        nextConversation: nextConversation({
          followUp: { level: "touch_base", when: "in two weeks", why: "Check the paused bench" },
          meetingOn: "2026-12-02",
          later: null,
          suggestion: { id: "s1", status: "open", sessionId: null },
        }),
        ...extra,
      },
    );

  it("records what was asked, shown and decided, and offers to book the next conversation", () => {
    const html = render(
      createElement(SessionAfter, {
        data: done(),
        clientId: "c1",
        today: "2026-12-02",
        refresh: () => undefined,
      }),
    );
    expect(html).toContain("data-meeting-record");
    expect(html).toContain("What was asked, shown and decided");
    expect(html).toContain("Asked");
    expect(html).toContain("Shown");
    expect(html).toContain("1 decision");
    expect(html).toContain('data-next-conversation="open"');
    expect(html).toContain("A touch-base");
    expect(html).toContain("Check the paused bench");
    expect(html).toContain("data-book-next");
  });

  it("a booked follow-up says so and opens it, with no Book", () => {
    const next = nextConversation({
      followUp: { level: "call", when: null, why: null },
      meetingOn: "2026-12-02",
      later: { id: "m9", at: "2026-12-16T16:00:00Z", state: "booked" },
      suggestion: null,
    });
    const html = render(
      createElement(SessionAfter, {
        data: done({ nextConversation: next }),
        clientId: "c1",
        today: "2026-12-02",
        refresh: () => undefined,
      }),
    );
    expect(html).toContain('data-next-conversation="booked"');
    expect(html).toContain("Booked for");
    expect(html).not.toContain("data-book-next");
    expect(html).toContain("/admin/meetings/$sessionId");
  });

  it("a meeting logged after the fact never claims slides were shown", () => {
    const html = render(
      createElement(SessionAfter, {
        data: done({ session: { ...done().session, format: "retrospective", live: {} } }),
        clientId: "c1",
        today: "2026-12-02",
        refresh: () => undefined,
      }),
    );
    expect(html).not.toContain("data-record-slides");
    expect(html).not.toContain(">Shown<");
  });
});

describe("the meeting strip", () => {
  it("a booked call: Join with the coach's own link, Prepare and Slides", () => {
    const soon = new Date(Date.now() + 5 * 60_000).toISOString();
    const html = render(createElement(MeetingStrip, { clientId: "c1" }), (qc) =>
      qc.setQueryData(nextMeetingKey("c1"), {
        call: {
          id: "p1",
          title: "General Call",
          startsAt: soon,
          endsAt: new Date(Date.now() + 35 * 60_000).toISOString(),
          timezone: null,
          location: null,
          meetLink: "https://zoom.us/j/1",
          method: "custom",
          sessionDate: null,
          startTime: null,
          endTime: null,
          status: "Scheduled",
          state: "confirmed",
        },
        meeting: {
          id: "m1",
          status: "ready",
          title: "Check-in",
          booked: true,
          changes: 0,
          briefStatus: "none",
        },
        openAfter: 0,
      }),
    );
    expect(html).toContain('href="https://zoom.us/j/1"');
    expect(html).toContain("data-meeting-prepare");
    expect(html).toContain("data-meeting-slides");
    expect(html).not.toContain("data-meeting-book");
  });

  it("a meeting made and not booked yet: Not booked yet, with Book and Slides", () => {
    const html = render(createElement(MeetingStrip, { clientId: "c1" }), (qc) =>
      qc.setQueryData(nextMeetingKey("c1"), {
        call: null,
        meeting: {
          id: "m2",
          status: "ready",
          title: "Competition prep",
          booked: false,
          changes: 0,
          briefStatus: "none",
        },
        openAfter: 0,
      }),
    );
    expect(html).toContain("Not booked yet");
    expect(html).toContain("Competition prep");
    expect(html).toContain("data-meeting-book");
    expect(html).toContain("data-meeting-slides");
  });
});
