import { afterEach, describe, expect, it, vi } from "vitest";
import { getPovChatSummary } from "@/lib/pov-chat-summary.functions";
import { listMyCleoInbox } from "@/lib/premium/premium.functions";
import { visibleCoachMessage } from "@/lib/coach-chat-access";
import { FakeDb } from "./helpers/plan-fakes";

const target = { sessionId: "00000000-0000-4000-8000-000000000001", clientId: "00000000-0000-4000-8000-000000000002", userId: "00000000-0000-4000-8000-000000000003" };
const { verify, premium, storage } = vi.hoisted(() => ({ verify: vi.fn(), premium: vi.fn(), storage: { db: null as any } }));
vi.mock("@/lib/pov/require-pov-target.server", () => ({ requirePovTarget: verify }));
vi.mock("@/lib/native-purchases.server", () => ({ digitalPaidAllowedFor: async () => true }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: premium, from: (table: string) => storage.db.from(table) } }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const builder: any = { middleware: () => builder, inputValidator: () => builder, handler: (fn: any) => fn };
    return builder;
  },
}));

afterEach(() => vi.clearAllMocks());

describe("Messages in a verified account preview", () => {
  it("returns only the unread count for private chats and the target's coach-run group preferences", async () => {
    verify.mockResolvedValue(target);
    const privateDm = { group_id: "dm", last: { sender_id: "other", body: "Private message", created_at: "2026-12-01" }, read_at: null };
    const privateCrew = { group_id: "crew", status: "invited", invited_by: "private person", read_at: null };
    const groupPref = { thread_key: "coach-group", pinned_at: "2026-12-01", muted: false, unread_at: null, hidden_at: null };
    const results: Record<string, any> = {
      direct_threads: [privateDm], crew_threads: [privateCrew],
      chat_prefs: [groupPref, { ...groupPref, thread_key: "crew", muted: true }],
      nav_data: { groupMemberships: [{ group_id: "coach-group" }] },
    };
    const rpc = vi.fn(async (_fn: string, args: any) => {
      expect(args._session).toBe(target.sessionId);
      return { data: results[args._read], error: null };
    });
    const context = { userId: "staff", supabase: { rpc } };
    const result = await (getPovChatSummary as any)({ context, data: target });
    expect(verify).toHaveBeenCalledWith(context, target);
    expect(result).toEqual({ groupPrefs: [groupPref], privateUnread: 1 });
    verify.mockRejectedValueOnce(new Error("Expired view"));
    await expect((getPovChatSummary as any)({ context, data: target })).rejects.toThrow("Expired view");
    expect(rpc).toHaveBeenCalledTimes(4);
  });

  it("shows no Cleo thread for a Free target and only that person's recaps for a Premium target", async () => {
    verify.mockResolvedValue(target);
    storage.db = new FakeDb({ cleo_inbox_messages: [{ user_id: target.userId, title: "Member recap" }, { user_id: "staff", title: "Staff recap" }] });
    premium.mockResolvedValueOnce({ data: false }).mockResolvedValueOnce({ data: true });
    const args = { context: { userId: "staff", supabase: {} }, data: { pov: target } };
    expect(await (listMyCleoInbox as any)(args)).toEqual({ premium: false, items: [] });
    const result = await (listMyCleoInbox as any)(args);
    expect(result.items.map((x: any) => x.title)).toEqual(["Member recap"]);
    expect(premium).toHaveBeenCalledWith("premium_active", { _user_id: target.userId });
  });

  it("shows only delivered non-internal rows from a staff realtime subscription in the member thread", () => {
    expect(visibleCoachMessage({ is_internal_note: false, delivery_status: "sent" }, "client")).toBe(true);
    expect(visibleCoachMessage({ is_internal_note: true, delivery_status: "sent" }, "client")).toBe(false);
    expect(visibleCoachMessage({ is_internal_note: false, delivery_status: "scheduled" }, "client")).toBe(false);
    expect(visibleCoachMessage({ is_internal_note: true, delivery_status: "sent" }, "admin")).toBe(true);
  });
});
