import { beforeEach, describe, expect, it, vi } from "vitest";
import { PostgrestClient } from "@supabase/postgrest-js";
import { createMessengerCheckinRequest, getMessengerCheckin, submitMessengerCheckin } from "@/lib/messenger-checkins.functions";
import { OWNER_PERSONAL, OWNER_STAFF } from "@/lib/linked-owner";
import { FakeDb } from "./helpers/fake-supabase";

vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ get supabaseAdmin() { return transport ?? db; } }));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (value: unknown) => value;
    const builder = {
      middleware: () => builder,
      inputValidator: (parse: typeof validate) => { validate = parse; return builder; },
      handler: (handler: any) => (context: any, input: unknown) => handler({ context, data: validate(input) }),
    };
    return builder;
  },
}));

const clientId = "00000000-0000-4000-8000-000000000001";
const submissionId = "00000000-0000-4000-8000-000000000002";
const requestId = "00000000-0000-4000-8000-000000000003";
const messageId = "00000000-0000-4000-8000-000000000004";
const athlete = "00000000-0000-4000-8000-000000000005";
const work = { submissionId, linkedWorkClientId: clientId, linkedWorkMessageId: messageId };
let db: FakeDb;
let transport: PostgrestClient<any> | undefined;
let linked: boolean;

async function read(input: Partial<typeof work> = work, userId = OWNER_PERSONAL) {
  const supabase = {
    from: db.from.bind(db),
    rpc: async (fn: string) => ({
      data: fn === "linked_messaging_preference_peer" ? (linked ? OWNER_STAFF : null) : userId === OWNER_STAFF,
      error: null,
    }),
  };
  return (getMessengerCheckin as any)({ userId, supabase }, input);
}

beforeEach(() => {
  linked = true;
  transport = undefined;
  db = new FakeDb({
    clients: [{ id: clientId, user_id: athlete, assigned_coach_id: "coach" }],
    coaches: [{ id: "coach", user_id: "coach-user" }],
    messenger_checkins: [{
      id: submissionId, client_id: clientId, task_type: "weekly_checkin", status: "completed",
      request_message_id: requestId, answers: { weekly_note: "Good week" }, submitted_at: "2026-12-04",
      ai_status: "ready", ai_analysis: { summary: "Good week", suggested_response: "How was Friday?", coach_notes: ["private"] },
      context_snapshot: { private: true }, plan: { private: true },
    }],
    messages: [
      { id: messageId, client_id: clientId, sender_role: "client", sender_id: athlete,
        is_internal_note: false, delivery_status: "sent", message_type: "Check-In",
        attachments: [{ kind: "checkin_submission", checkin_submission_id: submissionId, checkin_task_type: "weekly_checkin" }] },
      { id: requestId, client_id: clientId, sender_role: "admin", sender_id: OWNER_STAFF,
        is_internal_note: false, delivery_status: "sent", message_type: "Check-In",
        attachments: [{ kind: "checkin_request", checkin_submission_id: submissionId, checkin_task_type: "weekly_checkin" }] },
    ],
  });
});

describe("weekly check-ins shared in Work messages", () => {
  it("opens both a legacy completion with its own message UUID and the original request", async () => {
    for (const message of [messageId, requestId]) {
      const result = await read({ ...work, linkedWorkMessageId: message });
      expect(result).toMatchObject({ id: submissionId, answers: { weekly_note: "Good week" }, ai_analysis: { suggested_response: "How was Friday?" } });
      expect(result).not.toHaveProperty("plan");
      expect(result).not.toHaveProperty("context_snapshot");
      expect(result.ai_analysis).not.toHaveProperty("coach_notes");
    }
    db.rows("messages")[0].id = submissionId;
    await expect(read({ ...work, linkedWorkMessageId: submissionId })).resolves.toMatchObject({ id: submissionId });
  });

  it("reads pending requests without drafts or coach-only metadata, and honors legacy consent failures locally", async () => {
    const row = db.rows("messenger_checkins")[0];
    row.ai_status = "failed";
    row.ai_error = "External AI is off for this client.";
    await expect(read()).resolves.toMatchObject({ ai_status: "ready", ai_analysis: { source: "in_app" } });
    expect(row.ai_status).toBe("failed");
    row.status = "pending";
    await expect(read({ ...work, linkedWorkMessageId: requestId })).resolves.toMatchObject({ status: "pending", answers: {}, ai_analysis: null });
    await expect(read()).rejects.toThrow("unavailable");
  });

  it.each([
    ["messages", { deleted_at: "2026-12-06" }], ["messages", { is_internal_note: true }],
    ["messages", { delivery_status: "scheduled" }], ["messages", { client_id: athlete }],
    ["messages", { sender_id: OWNER_STAFF }], ["messages", { sender_role: "admin" }],
    ["messages", { attachments: [{ kind: "checkin_submission", checkin_submission_id: messageId }] }],
    ["messages", { attachments: [{ kind: "file", checkin_submission_id: submissionId }] }],
    ["messages", { attachments: [{ kind: "checkin_submission", checkin_submission_id: submissionId, checkin_task_type: "nutrition_review" }] }],
    ["messenger_checkins", { client_id: athlete }], ["messenger_checkins", { task_type: "nutrition_review" }],
    ["clients", { archived: true }], ["clients", { user_id: OWNER_PERSONAL }],
  ])("rejects inaccessible or mismatched %s rows (%j)", async (table, patch) => {
    Object.assign(db.rows(table as string)[0], patch);
    await expect(read()).rejects.toThrow();
  });

  it("requires the verified link and exact visible card, including the recorded original request", async () => {
    await expect(read(work, athlete)).rejects.toThrow();
    linked = false;
    await expect(read()).rejects.toThrow();
    linked = true;
    await expect(read({ submissionId, linkedWorkClientId: clientId })).rejects.toThrow();
    await expect(read({ submissionId, linkedWorkMessageId: messageId })).rejects.toThrow();
    db.rows("messenger_checkins")[0].request_message_id = messageId;
    await expect(read({ ...work, linkedWorkMessageId: requestId })).rejects.toThrow();
    db.rows("account_deletions").push({ user_id: athlete, status: "pending" });
    await expect(read()).rejects.toThrow();
  });

  it("retains staff and athlete access on their own routes and denies unrelated callers", async () => {
    for (const staff of [OWNER_STAFF, "coach-user"]) {
      await expect(read({ submissionId }, staff)).resolves.toMatchObject({ plan: { private: true }, ai_analysis: { coach_notes: ["private"] } });
    }
    const result = await read({ submissionId }, athlete);
    expect(result).toMatchObject({ answers: { weekly_note: "Good week" }, ai_analysis: null });
    expect(result).not.toHaveProperty("plan");
    await expect(read({ submissionId })).rejects.toThrow();
  });
});

describe("confirming shared check-in messages", () => {
  it.each(["checkin_request", "checkin_submission"] as const)("sends a JSONB filter on %s creation and recovery", async (kind) => {
    const request = kind === "checkin_request";
    const receipt = request ? requestId : submissionId;
    let writes = 0;
    let filters = 0;
    transport = new PostgrestClient("https://db.example.test", {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/messages" && init?.method === "GET") {
          const filter = url.searchParams.get("attachments");
          expect(filter).toBe(`cs.${JSON.stringify([{ kind, checkin_submission_id: submissionId }])}`);
          expect(url.searchParams.get("client_id")).toBe(`eq.${clientId}`);
          filters++;
          return Response.json(writes ? [{ id: receipt }] : []);
        }
        if (url.pathname === "/messages" && init?.method === "POST") {
          writes++;
          return new Response(null, { status: 201 });
        }
        if (url.pathname === "/messenger_checkins" && init?.method === "GET") {
          return Response.json([{
            ...db.rows("messenger_checkins")[0], occurrence_id: requestId,
            status: request ? "pending" : "completed", request_message_id: null,
          }]);
        }
        if (url.pathname === "/messenger_checkins" && init?.method === "PATCH") return new Response(null, { status: 204 });
        if (url.pathname === "/client_task_occurrences") return Response.json([{ id: requestId, status: "completed" }]);
        throw new Error("Unexpected test query: " + url.pathname);
      },
    });
    for (let i = 0; i < 2; i++) {
      if (request) {
        const row = await createMessengerCheckinRequest(transport, { clientId, occurrenceId: requestId, senderId: OWNER_STAFF, taskType: "weekly_checkin" });
        expect(row.request_message_id).toBe(receipt);
      } else {
        const row = await (submitMessengerCheckin as any)({ supabase: db, userId: athlete }, { submissionId, answers: {} });
        expect(row.submission_message_id).toBe(receipt);
      }
    }
    expect(writes).toBe(1);
    expect(filters).toBe(3); // First search, post-write confirmation, then the successful retry.
  });
});
