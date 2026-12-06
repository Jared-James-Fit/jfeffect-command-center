import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/plan-fakes";
import { getMyJfBilling } from "@/lib/jf-billing.functions";
import { getLibraryPlanDetail, listSavedPlans } from "@/lib/membership-library.functions";

const deps = vi.hoisted(() => ({ from: vi.fn(), verify: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    middleware() { return this; },
    inputValidator() { return this; },
    handler(fn: unknown) { return fn; },
  }),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: deps }));
vi.mock("@/lib/pov/require-pov-target.server", () => ({ requirePovTarget: deps.verify }));
vi.mock("@/lib/native-purchases.server", () => ({ digitalPaidAllowedFor: async () => true }));

const target = { clientId: "target-client", userId: "member", sessionId: "authorized-view" };
const plan = { id: "plan", source_template_id: "template", status: "Published", membership_status: "live",
  required_access_level: "special", audience_mode: "restricted", allow_pdf_download: true, published_payload: { weeks: [1] } };
let db: FakeDb;
function invoke(handler: unknown, data: unknown, userId: string) {
  return (handler as (args: unknown) => Promise<any>)({ data, context: { supabase: db, userId } });
}
beforeEach(() => {
  db = new FakeDb({
    app_members: [
      { id: "m", user_id: "member", account_type: "jf_member", status: "Active", subscription_status: "Free" },
      { id: "s", user_id: "staff", account_type: "jf_member", status: "Active", subscription_status: "Active" },
    ],
    jf_membership_settings: [{ id: true }],
    member_plans: [plan, { ...plan, id: "hidden", membership_status: "unpublished" }],
    member_access: [
      { member_id: "m", access_level_key: "special", active: true, expires_at: "2000-01-01" },
      { member_id: "s", access_level_key: "special", active: true, expires_at: null },
    ],
    member_plan_saved: [{ member_id: "m", plan_id: "plan" }, { member_id: "s", plan_id: "staff-bookmark" }],
  });
  deps.from.mockImplementation(db.from.bind(db));
  deps.verify.mockReset().mockResolvedValue(target);
});

describe("membership and programs in the selected account", () => {
  it("returns the same Free status and saved programs as the member's own login", async () => {
    for (const read of [getMyJfBilling, listSavedPlans]) {
      expect(await invoke(read, target, "staff")).toEqual(await invoke(read, undefined, "member"));
    }
    expect((await invoke(getMyJfBilling, target, "staff")).member.subscription_status).toBe("Free");
    expect((await invoke(listSavedPlans, target, "staff")).ids).toEqual(["plan"]);
    expect((await invoke(getMyJfBilling, undefined, "staff")).member.subscription_status).toBe("Active");
  });
  it("uses the target's live grants and published plans when reading a plan detail", async () => {
    const read = (id: string, as: typeof target | null, uid: string) =>
      invoke(getLibraryPlanDetail, { planId: id, pov: as }, uid);
    expect(await read("plan", target, "staff")).toEqual(await read("plan", null, "member"));
    expect(await read("plan", target, "staff")).toMatchObject({ unlocked: false, plan: { published_payload: null, allow_pdf_download: false } });
    expect(await read("plan", null, "staff")).toMatchObject({ unlocked: true, plan: { published_payload: { weeks: [1] } } });
    expect(await read("hidden", target, "staff")).toBeNull();
  });
  it("stops before reading another account when the view is closed", async () => {
    deps.verify.mockRejectedValue(new Error("Reopen this view"));
    deps.from.mockClear();
    await expect(invoke(getMyJfBilling, target, "staff")).rejects.toThrow("Reopen");
    await expect(invoke(listSavedPlans, target, "staff")).rejects.toThrow("Reopen");
    expect(deps.from).not.toHaveBeenCalled();
  });
});
