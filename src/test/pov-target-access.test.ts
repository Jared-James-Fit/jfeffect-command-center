import { describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/plan-fakes";
import { requirePovTarget } from "@/lib/pov/require-pov-target.server";
import { programHistoryEntry } from "@/lib/pov/program-history.server";

const ledger = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: ledger }));

const target = { sessionId: "view", clientId: "client", userId: "athlete" };
const session = { id: "view", auth_session_id: "login", staff_user_id: "staff", client_id: "client", target_user_id: "athlete",
  ended_at: null, expires_at: "2099-01-02", max_until: "2099-01-03" };
function fixture(sessionPatch = {}, role = "admin", assigned = true) {
  const db = new FakeDb({ admin_pov_sessions: [{ ...session, ...sessionPatch }], clients: [
    { id: "client", user_id: "athlete", service_tier: "self_serve", status: "Member" },
    { id: "other", user_id: "other-login", service_tier: "coaching", status: "Active" },
  ] });
  const rpc = vi.fn(async (name: string, args: { _role?: string }) => ({
    data: name === "has_role" ? role === args._role : assigned ? ["client"] : [], error: null,
  }));
  ledger.from.mockImplementation(db.from.bind(db));
  const ctx = { supabase: { from: (table: string) => {
    if (table === "admin_pov_sessions") throw new Error("The session ledger is admin-only");
    return db.from(table);
  }, rpc }, userId: "staff", claims: { session_id: "login" } };
  return { db, ctx: ctx as any };
}

describe("the selected account is bound to the active staff login", () => {
  it("returns the selected client's tier to an admin or their currently authorized coach", async () => {
    for (const role of ["admin", "coach"]) {
      expect(await requirePovTarget(fixture({}, role).ctx, target)).toEqual({ clientId: "client", userId: "athlete", tier: "self_serve", status: "Member" });
    }
  });
  it.each([{ staff_user_id: "different" }, { auth_session_id: "old login" }, { expires_at: "2000-01-01" }, { max_until: "2000-01-01" }, { ended_at: "2025-01-01" }])("refuses closed or unrelated sessions", async (patch) => {
    await expect(requirePovTarget(fixture(patch).ctx, target)).rejects.toThrow("unavailable");
  });
  it("rejects a swapped target, reassigned client, removed coach or missing claims", async () => {
    const { ctx } = fixture();
    await expect(requirePovTarget(ctx, { ...target, clientId: "other", userId: "other-login" })).rejects.toThrow();
    await expect(requirePovTarget(ctx, { ...target, userId: "other-login" })).rejects.toThrow();
    await expect(requirePovTarget(fixture({}, "coach", false).ctx, target)).rejects.toThrow();
    await expect(requirePovTarget(fixture({}, "client").ctx, target)).rejects.toThrow();
    await expect(requirePovTarget({ ...ctx, claims: {} }, target)).rejects.toThrow();
  });
});

it("reconstructs the viewed member's paused program from their own blocks and logged days", () => {
  const offOn = "2026-06-08";
  const day = (day_index: number, extra: Record<string, unknown> = {}) => ({ day_index, title: `Day ${day_index}`, completions: [], scheduled: [], exercises: [], ...extra });
  const block = { id: "a", name: "Volume", prep_id: "prep", start_date: "2026-06-01", end_date: "2026-06-30",
    prep: { title: "Summer block", source_template_id: "source" }, weeks: [
      { week_index: 1, days: [day(1, { completions: [{ completed_at: "2026-06-01T07:00:00Z" }] }), day(2, { exercises: [{ results: [{ id: "set" }] }] }),
        day(3, { scheduled: [{ scheduled_date: "2026-06-05" }] }), day(4, { is_optional: true, scheduled_date: offOn })] },
      { week_index: 2, days: [day(1), day(2, { archived: true })] },
      { week_index: 3, archived: true, days: [day(1)] },
    ] };
  const marker = { program_key: "prep", reason: "paused", off_on: offOn, archived_at: "2026-06-08T07:00:00Z", hidden_at: null };
  const summarize = (eligible: boolean) => programHistoryEntry([block as any], marker, "America/Winnipeg", eligible, new Map([["source", "plan"]]), new Map());
  expect(summarize(true)).toMatchObject({ name: "Summer block", reason: "paused", origin: "jf", plan_id: "plan", weeks: 2,
    total: 5, done: 2, remaining: 2, last_trained: "2026-06-01T07:00:00Z", days_per_week: 3,
    next: { week: 1, day: 4, title: "Day 4" }, can_resume: true });
  expect(summarize(false).can_resume).toBe(false);
});
