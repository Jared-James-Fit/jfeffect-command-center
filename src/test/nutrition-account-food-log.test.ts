import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";

const env = vi.hoisted(() => ({ db: null as any }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b: any = { middleware: () => b, inputValidator: () => b, handler: (fn: any) => fn };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ get supabaseAdmin() { return env.db; } }));

import { getActiveMemberTargets, getCoachTargetChangeForMe, getMemberTargetsHistory } from "@/lib/nutrition-targets/member-targets.functions";
import { getNutritionDashboard } from "@/lib/nutrition-dashboard.functions";

const day = "2026-12-06";
const read = (userId: string, pov: { viewAsUserId?: string; viewAsClientId?: string } = {}) =>
  (getNutritionDashboard as any)({ data: { date: day, ...pov }, context: { supabase: env.db, userId } });

describe("each nutrition food log resolves one account", () => {
  beforeEach(() => {
    env.db = new FakeDb({
      clients: [{ id: "athlete", user_id: "a" }, { id: "unlinked", user_id: null }, { id: "new", user_id: "new-athlete" }],
      app_members: [{ id: "ma", user_id: "a" }, { id: "mb", user_id: "b" }, { id: "ms", user_id: "staff" }],
      member_nutrition_targets: [
        { id: "new-a", member_id: "ma", created_at: "2026-12-06", calories: 1800, source: "coach", active: true },
        { id: "old-a", member_id: "ma", created_at: "2026-11-06", calories: 2100, active: false },
        { id: "staff-only", member_id: "ms", created_at: "2026-12-06", calories: 3000, source: "coach", active: true },
      ],
      member_meal_logs: [
        { name: "Athlete meal", member_id: "ma", logged_at: day + "T12:00:00.000Z" },
        { name: "Another meal", member_id: "mb", logged_at: day + "T12:00:00.000Z" },
      ],
    });
    env.db.rpc = (name: string) => Promise.resolve({ data: name === "has_role", error: null });
  });

  it("switching between two real users reads their respective meals", async () => {
    expect((await read("a")).meals.map((m: any) => m.name)).toEqual(["Athlete meal"]);
    expect((await read("b")).meals.map((m: any) => m.name)).toEqual(["Another meal"]);
  });

  it("previewing by client on an older caller uses the same food log as the athlete", async () => {
    expect(await read("staff", { viewAsClientId: "athlete" })).toEqual(await read("a"));
    expect(await read("staff", { viewAsClientId: "athlete", viewAsUserId: "a" })).toEqual(await read("a"));
  });

  it("an unlinked or mismatched preview never falls back to the staff member", async () => {
    await expect(read("staff", { viewAsClientId: "unlinked" })).rejects.toThrow("unavailable");
    await expect(read("staff", { viewAsClientId: "athlete", viewAsUserId: "b" })).rejects.toThrow("unavailable");
  });

  it("current targets, history, and a coach update read the same member in preview and on their login", async () => {
    const own = { context: { supabase: env.db, userId: "a" }, data: {} };
    const preview = { context: { supabase: env.db, userId: "staff" }, data: { viewAsClientId: "athlete", viewAsUserId: "a" } };
    for (const reader of [getActiveMemberTargets, getMemberTargetsHistory, getCoachTargetChangeForMe] as any[]) {
      expect(await reader(preview)).toEqual(await reader(own));
      await expect(reader({ ...preview, data: { viewAsClientId: "unlinked" } })).rejects.toThrow("unavailable");
    }
    expect((await (getMemberTargetsHistory as any)(preview)).map((r: any) => r.id)).toEqual(["new-a", "old-a"]);
    expect((await (getCoachTargetChangeForMe as any)(preview)).current.id).toBe("new-a");
  });

  it("reading an empty tracker in preview leaves the athlete's membership untouched", async () => {
    expect((await read("staff", { viewAsClientId: "new", viewAsUserId: "new-athlete" })).member).toBeNull();
    expect(env.db.rows("app_members")).toHaveLength(3);
  });
});
