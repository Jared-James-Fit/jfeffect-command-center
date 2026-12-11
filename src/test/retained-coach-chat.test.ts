import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/plan-fakes";
import { replyToRetainedCoachChat } from "@/lib/retained-coach-chat.functions";

vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    middleware: () => ({
      inputValidator: (parse: (input: unknown) => unknown) => ({
        handler: (handler: any) => (context: any, data: unknown) => handler({ context, data: parse(data) }),
      }),
    }),
  }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => db.from(table),
    rpc: (fn: string, args: unknown) => mediaObject(fn, args),
  },
}));

const userId = "00000000-0000-4000-8000-000000000001";
const clientId = "00000000-0000-4000-8000-000000000002";
const priorId = "00000000-0000-4000-8000-000000000003";
const id = "00000000-0000-4000-8000-000000000004";
const input = { id, clientId, body: "Thanks! I can get to Workouts now." };
let db: FakeDb;
const mediaObject = vi.fn<(fn: string, args: unknown) => Promise<any>>();

const send = async (overrides = {}, actor = userId) =>
  (replyToRetainedCoachChat as any)({ userId: actor, supabase: db }, { ...input, ...overrides });

beforeEach(() => {
  db = new FakeDb({
    clients: [{ id: clientId, user_id: userId, service_tier: "self_serve", status: "Member" }],
    app_members: [{ id: "member", user_id: userId, status: "Active", subscription_status: "Free", messaging_permission: "support_only" }],
    messages: [{
      id: priorId, client_id: clientId, sender_role: "admin", body: "Your account is on Free.",
      is_internal_note: false, delivery_status: "sent", attachments: [],
    }],
  });
  vi.spyOn(db, "violates").mockImplementation((table, row) =>
    table === "messages" && db.rows(table).some((old) => old.id === row.id) ? "messages_pkey" : null);
  mediaObject.mockReset();
});

describe("replying to a retained coach thread", () => {
  it("delivers to the same thread as the logged-in member and recovers a retried send", async () => {
    const saved = await send({ replyTo: priorId });
    expect(saved).toMatchObject({ id, client_id: clientId, sender_id: userId, sender_role: "client", priority: null,
      is_internal_note: false, reply_to_message_id: priorId, reply_preview: { body: "Your account is on Free." } });
    expect(await send({ replyTo: priorId })).toEqual(saved);
    expect(db.rows("messages")).toHaveLength(2);
  });

  it.each([
    ["clients", { service_tier: "coaching" }], ["clients", { portal_access_disabled: true }],
    ["clients", { archived: true }], ["clients", { status: "Suspended" }],
    ["app_members", { status: "Suspended" }], ["app_members", { manual_access_disabled: true }], ["app_members", { access_end_date: "2000-01-01" }],
    ["app_members", { subscription_status: "Hold Plan" }], ["app_members", { messaging_permission: "none" }],
    ["messages", { client_id: id }], ["messages", { deleted_at: new Date().toISOString() }],
    ["messages", { is_internal_note: true }], ["messages", { delivery_status: "scheduled" }],
  ] as const)("requires an accessible account and a visible conversation (%s %j)", async (table, state) => {
    Object.assign(db.rows(table)[0], state);
    await expect(send()).rejects.toThrow("Not allowed");
    expect(db.rows("messages")).toHaveLength(1);
  });

  it("requires the authenticated owner, an existing quote in that thread, and no pending account deletion", async () => {
    await expect(send({}, id)).rejects.toThrow("Not allowed");
    await expect(send({ replyTo: id })).rejects.toThrow("Not allowed");
    db.rows("messages").push({ ...db.rows("messages")[0], id, is_internal_note: true });
    await expect(send({ replyTo: id })).rejects.toThrow("Not allowed");
    db.rows("messages").pop();
    db.rows("account_deletions").push({ user_id: userId, status: "pending" });
    await expect(send()).rejects.toThrow("Not allowed");
    expect(db.rows("messages")).toHaveLength(1);
  });

  it("rejects caller-supplied sender, staff card and quote metadata", async () => {
    await expect(send({ sender_id: id })).rejects.toThrow();
    await expect(send({ replyPreview: { body: "forged" } })).rejects.toThrow();
    await expect(send({ attachments: [{ url: "https://example.com", type: "link", kind: "payment_request" }] })).rejects.toThrow();
    expect(db.rows("messages")).toHaveLength(1);
  });

  it("sends the member's uploaded photo and refuses foreign paths or objects", async () => {
    const photo = (path: string) => ({ type: "image", url: "", storage_path: path });
    await expect(send({ attachments: [photo(id + "/photo.jpg")] })).rejects.toThrow("Invalid attachment");
    expect(mediaObject).not.toHaveBeenCalled();
    const attachments = [photo(clientId + "/photo.jpg")];
    mediaObject.mockResolvedValue({ data: { id: "file", owner: id }, error: null });
    await expect(send({ attachments })).rejects.toThrow("Invalid attachment");
    mediaObject.mockResolvedValue({ data: { id: "file", owner: userId }, error: null });
    await expect(send({ attachments })).resolves.toMatchObject({ attachments });
  });
});
