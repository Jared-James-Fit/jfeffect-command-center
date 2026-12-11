import { describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";
import { getCurrentMember } from "@/lib/members.functions";

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const builder: any = { middleware: () => builder, inputValidator: () => builder, handler: (handler: any) => handler };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/native-purchases.server", () => ({ digitalPaidAllowedFor: async () => false }));

const member = { id: "m", user_id: "u", account_type: "jf_member", status: "Active", subscription_status: "Free" };
const read = (supabase: unknown) => getCurrentMember({ context: { supabase, userId: member.user_id } } as any);

describe("reading a member's portal access", () => {
  it("returns the restored Free app grant on iPhone", async () => {
    const db = new FakeDb({ app_members: [member] });
    expect(await read(db)).toEqual({ member, access: [] });
    const grant = { member_id: member.id, access_level_key: "app_membership", active: true };
    db.rows("member_access").push(grant, { ...grant, access_level_key: "jf_premium" });
    expect(await read(db)).toEqual({ member, access: [grant] });
  });

  it.each(["app_members", "member_access"])("does not cache a failed %s read as an empty result", async (failedTable) => {
    const db = new FakeDb({ app_members: [member] });
    const failedRead = Object.assign(Promise.resolve({ data: null, error: { message: "Request timed out" } }), {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockReturnThis(),
    });
    const supabase = { from: (table: string) => table === failedTable ? failedRead : db.from(table) };
    await expect(read(supabase)).rejects.toThrow("Request timed out");
  });
});
