import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";
import { changePlanFn } from "@/lib/admin-intel/membership.functions";

const state = vi.hoisted(() => ({ db: null as any, failGrant: false, granting: vi.fn<() => Promise<void>>() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const builder: any = { middleware: () => builder, inputValidator: () => builder, handler: (handler: any) => handler };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ get supabaseAdmin() { return state.db; } }));
vi.mock("@/lib/free-member-defaults.server", () => ({
  applyConvertedMemberDefaults: async (db: FakeDb, memberId: string) => {
    if (state.failGrant) throw new Error("Could not save access");
    await state.granting();
    const rows = db.rows("member_access");
    if (!rows.some((row) => row.member_id === memberId && row.access_level_key === "app_membership")) {
      rows.push({ member_id: memberId, access_level_key: "app_membership", active: true });
    }
  },
}));

beforeEach(() => {
  state.failGrant = false;
  state.granting.mockReset();
  state.db = new FakeDb({
    clients: [{ id: "c", user_id: "u", email: "member@example.test", full_name: "Member", service_tier: "coaching", assigned_coach_id: "coach" }],
  }, { app_members: [["user_id"], ["email"]] });
  state.db.rpc = vi.fn(async (name: string) => {
    if (name === "has_role") return { data: true };
    throw new Error(name);
  });
});

const move = () => changePlanFn({ context: { userId: "admin", supabase: state.db }, data: { clientId: "c", to: "membership" } } as any);

describe("admin move to Free", () => {
  it("records the move once across overlapping requests", async () => {
    let ready!: () => void;
    let finish!: () => void;
    const waiting = new Promise<void>((resolve) => { ready = resolve; });
    const resume = new Promise<void>((resolve) => { finish = resolve; });
    state.granting.mockImplementationOnce(async () => { ready(); await resume; });
    const first = move();
    await waiting;
    const second = await move();
    finish();
    const results = [await first, second];
    expect(results.map((r) => r.already).sort()).toEqual([false, true]);
    expect(state.db.rows("app_members")).toHaveLength(1);
    expect(state.db.rows("account_lifecycle_events")).toHaveLength(1);
    expect(state.db.rows("member_access")).toHaveLength(1);
  });

  it("reuses the member inserted for the same login between the read and insert", async () => {
    const db = state.db as FakeDb;
    const raced = { id: "concurrent", user_id: "u", email: "member@example.test", account_type: "jf_member", subscription_status: "Free" };
    vi.spyOn(db, "clash").mockImplementationOnce(() => {
      db.rows("app_members").push(raced);
      return raced;
    });
    await move();
    expect(db.rows("app_members")).toEqual([raced]);
    expect(db.rows("member_access")).toEqual([{ member_id: raced.id, access_level_key: "app_membership", active: true }]);
  });
  it("finishes only after defaults are ready and retries on the same record after a failure", async () => {
    state.failGrant = true;
    await expect(move()).rejects.toThrow("Could not save access");
    expect(state.db.rows("clients")[0]).toMatchObject({ service_tier: "coaching", assigned_coach_id: "coach" });
    expect(state.db.rows("account_lifecycle_events")).toHaveLength(0);
    const [member] = state.db.rows("app_members");
    expect(member).toMatchObject({ user_id: "u", account_type: "jf_member", subscription_status: "Free" });
    state.failGrant = false;
    await expect(move()).resolves.toMatchObject({ ok: true });
    await expect(move()).resolves.toMatchObject({ already: true });
    expect(state.db.rows("clients")[0]).toMatchObject({ id: "c", service_tier: "self_serve" });
    expect(state.db.rows("app_members")).toEqual([member]);
    expect(state.db.rows("account_lifecycle_events")).toHaveLength(1);
    expect(state.db.rows("member_access")).toEqual([{ member_id: member.id, access_level_key: "app_membership", active: true }]);
  });

  it.each(["app_member", "program_only"])("converts a linked %s in place and keeps disabled access and profile settings", async (accountType) => {
    const saved = { id: "old", user_id: "u", account_type: accountType, status: "Active", updated_at: "2026-01-01", manual_access_disabled: true, goals: "Keep this" };
    const revoked = { member_id: "old", access_level_key: "app_membership", active: false };
    state.db.rows("app_members").push({ ...saved });
    state.db.rows("member_access").push(revoked);
    await move();
    expect(state.db.rows("app_members")).toHaveLength(1);
    expect(state.db.rows("app_members")[0]).toMatchObject({ id: "old", account_type: "jf_member", subscription_status: "Free", manual_access_disabled: true, goals: saved.goals });
    expect(state.db.rows("member_access")).toEqual([revoked]);
  });

  it("keeps a separately billed member subscription intact", async () => {
    const paid = { id: "old", user_id: "u", account_type: "jf_member", subscription_status: "Active", stripe_subscription_id: "sub_paid" };
    state.db.rows("app_members").push({ ...paid });
    await expect(move()).rejects.toThrow("JF Membership would keep charging");
    expect(state.db.rows("app_members")).toEqual([paid]);
    expect(state.db.rows("clients")[0].service_tier).toBe("coaching");
    expect(state.db.rows("member_access")).toEqual([]);
  });

  it("keeps a deactivated member profile closed", async () => {
    state.db.rows("app_members").push({ id: "old", user_id: "u", account_type: "app_member", status: "Deactivated" });
    await expect(move()).rejects.toThrow("Reactivate their archived or deactivated member profile");
    expect(state.db.rows("member_access")).toEqual([]);
    expect(state.db.rows("clients")[0].service_tier).toBe("coaching");
  });
});
