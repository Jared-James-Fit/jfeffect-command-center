import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMeeting } from "@/lib/coaching-sessions/sessions.ops.server";

const fakes = vi.hoisted(() => ({
  reach: vi.fn(),
  consent: vi.fn(),
  ask: vi.fn(),
  admin: vi.fn(),
  load: vi.fn(),
  prepare: vi.fn(),
  log: vi.fn(),
}));
// Calls & Meetings ships behind CALLS_MEETINGS_RELEASED (off until its schema is in):
// these tests cover the feature as it behaves once it's released.
vi.mock("@/lib/coaching-sessions/release", async (orig) => ({
  ...(await orig<typeof import("@/lib/coaching-sessions/release")>()),
  CALLS_MEETINGS_RELEASED: true,
  requireMeetingRelease: () => {},
  meetingProjection: (columns: string) => columns,
}));
vi.mock("@/lib/coaching-sessions/sessions.server", () => ({
  assertReach: fakes.reach,
  hasCleo: async () => true,
  admin: fakes.admin,
  loadSessionContext: fakes.load,
  prepareFor: fakes.prepare,
  prepHash: () => "hash",
  logSessionEvent: fakes.log,
}));
vi.mock("@/lib/ai-consent/consent.server", () => ({ requireClientAiConsent: fakes.consent }));
vi.mock("@/lib/ai/route-call.server", () => ({ askRoute: fakes.ask }));

const request = {
  requestId: "36ee007f-b1d4-4f36-9366-23bb58ace5af",
  clientId: "b77bde71-c353-4e19-bb57-a39c803979be",
  direction: "Review the squat and next week's training",
};
const caller = { supabase: {}, userId: "a228b560-e586-47e0-8c03-5123ed78938b" };
const rows = new Map<string, any>();
let schemaError = "";
const deckTime = "2026-12-03T19:03:00Z";
const event = {
  key: "competition:local",
  title: "Winter Classic",
  kind: "competition",
  date: "2026-12-07",
  daysOut: 4,
  phase: "Meet week",
  competitionId: "local",
};
const reply = {
  purpose: "Review squat readiness",
  topic: "competition_prep",
  eventKey: event.key,
  minutes: 20,
  outcome: "Agree on when to check in after the last squat",
  sections: [
    {
      section: "connect",
      refs: [],
      say: "Ask how squats have felt.",
      ask: "",
      listen: "How they feel opening the session.",
    },
    {
      section: "align",
      refs: [],
      say: "Agree on the next check-in.",
      ask: "When will you check in after the last squat?",
      listen: "A time that works for both.",
    },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  rows.clear();
  schemaError = "";
  fakes.load.mockResolvedValue({
    firstName: "Sam",
    today: "2026-12-03",
    events: [event],
    commitments: [],
  });
  fakes.prepare.mockResolvedValue({
    prep: { observations: [], missing: [] },
    agenda: {
      version: 2,
      objective: "Training",
      minutes: 20,
      outcome: "",
      nextObjective: null,
      sections: [],
      clarify: [],
    },
  });
  fakes.ask.mockResolvedValue({ text: JSON.stringify(reply) });
  fakes.admin.mockResolvedValue({
    from: () => ({
      select: () => ({
        eq: (_: string, id: string) => ({
          maybeSingle: async () => ({
            data: rows.get(id),
            error: schemaError ? { message: schemaError } : null,
          }),
        }),
      }),
      insert: (payload: any) => ({
        select: () => ({
          single: async () => {
            if (rows.has(payload.id)) return { error: { code: "23505", message: "duplicate key" } };
            rows.set(payload.id, JSON.parse(JSON.stringify(payload)));
            return { data: { id: payload.id, deck_updated_at: deckTime } };
          },
        }),
      }),
    }),
  });
});

describe("creating a meeting", () => {
  it("uses one consented OpenAI request and persists the generated plan, event and deck on the same row", async () => {
    const result = await createMeeting(caller, request);
    expect(result).toEqual({ id: request.requestId, existing: false });
    const saved = rows.get(result.id);
    expect(saved).toMatchObject({
      event,
      purpose: reply.purpose,
      minutes: 20,
      status: "ready",
      write_up_status: "none",
      agenda: { objectivePrivate: true },
      deck: { title: event.title },
      live: { draft_request: request.requestId },
    });
    expect(fakes.consent).toHaveBeenCalledExactlyOnceWith(request.clientId);
    expect(fakes.ask).toHaveBeenCalledTimes(1);
    // a client-scoped request is OpenAI-only (askRoute: openaiOnly = scope !== null)
    expect(fakes.ask.mock.calls[0]?.[2]).toMatchObject({ scope: { clientId: request.clientId } });
    expect(await createMeeting(caller, request)).toEqual({ id: result.id, existing: true });
    expect(rows.size).toBe(1);
    expect(fakes.ask).toHaveBeenCalledTimes(1);
  });

  it("returns the same row when two overlapping requests submit the same draft", async () => {
    const submission = { ...request, overrides: { manual: true } };
    const results = await Promise.all([createMeeting(caller, submission), createMeeting(caller, submission)]);
    expect(rows.size).toBe(1);
    expect(results.filter((r) => r.existing)).toHaveLength(1);
    expect(fakes.log).toHaveBeenCalledTimes(1);
  });

  it("uses overrides and can create without consented AI when explicitly chosen", async () => {
    await createMeeting(caller, {
      ...request,
      overrides: { manual: true, minutes: 30, eventKey: null },
    });
    expect(fakes.prepare).toHaveBeenLastCalledWith(
      caller.supabase,
      expect.anything(),
      expect.objectContaining({ event: null, minutes: 30 }),
    );
    expect(fakes.ask).not.toHaveBeenCalled();
    expect(fakes.consent).not.toHaveBeenCalled();
  });

  it("fails before sending any data when the schema, staff access or consent check fails", async () => {
    fakes.reach.mockRejectedValueOnce(new Error("Staff access required"));
    await expect(createMeeting(caller, request)).rejects.toThrow("Staff access required");
    schemaError = "column coaching_sessions.deck does not exist";
    await expect(createMeeting(caller, request)).rejects.toThrow("column coaching_sessions.deck");
    schemaError = "";
    fakes.consent.mockRejectedValueOnce(new Error("Client consent required"));
    await expect(createMeeting(caller, request)).rejects.toThrow("Client consent required");
    expect(fakes.ask).not.toHaveBeenCalled();
    expect(rows.size).toBe(0);
  });
});
