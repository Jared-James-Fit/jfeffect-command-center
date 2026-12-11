import { describe, expect, it, vi } from "vitest";
const { confirm } = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock("@/lib/mfa-guard.server", () => ({ sessionConfirmedLive: confirm }));
import { FakeDb } from "./helpers/fake-supabase";
import { requireCoachPovTarget } from "@/lib/pov/coach-pov-target.server";

const actor = "administrator", target = "coach-login", coachId = "coach-record";
function fixture() {
  confirm.mockReset().mockResolvedValue(true);
  const db = new FakeDb({
    user_roles: [{ user_id: actor, role: "admin" }, { user_id: target, role: "coach" }],
    coaches: [
      { id: coachId, user_id: target, full_name: "Coach", email: "same@example.test", status: "Active", archived: false },
      { id: "draft", user_id: null, full_name: "Draft", email: "same@example.test", status: "Active", archived: false },
    ],
  });
  const rpc = vi.spyOn(db, "rpc");
  (rpc as any).mockImplementation(async (name: string) => ({
    data: name === "is_business_owner" ? false : true, error: null,
  }));
  const ctx = { supabase: db as any, userId: actor, claims: { sub: actor, session_id: "real-session" } };
  return { db, ctx, rpc };
}

describe("coach POV target authorization", () => {
  it("resolves the selected real coach record, not a matching email", async () => {
    const { ctx } = fixture();
    await expect(requireCoachPovTarget(ctx, coachId)).resolves.toEqual({
      actorUserId: actor, actorSessionId: "real-session", coachId,
      coachUserId: target, name: "Coach",
    });
    await expect(requireCoachPovTarget(ctx, "draft")).rejects.toThrow("unavailable");
    await expect(requireCoachPovTarget(ctx, "missing")).rejects.toThrow("unavailable");
  });
  it("rejects unauthenticated, mismatched and non-admin actors", async () => {
    const { db, ctx } = fixture();
    await expect(requireCoachPovTarget({ ...ctx, claims: { ...ctx.claims, sub: target } }, coachId)).rejects.toThrow();
    await expect(requireCoachPovTarget({ ...ctx, claims: { ...ctx.claims, session_id: "" } }, coachId)).rejects.toThrow();
    db.rows("user_roles")[0].role = "finance";
    await expect(requireCoachPovTarget(ctx, coachId)).rejects.toThrow();
  });
  it("lets an admin session in without a second step (two-step is off)", async () => {
    const { ctx } = fixture();
    confirm.mockResolvedValue(false);
    await expect(requireCoachPovTarget(ctx, coachId)).resolves.toMatchObject({ coachUserId: target });
    expect(confirm).not.toHaveBeenCalled();
  });
  it("uses the signed actor MFA and does not require target login verification", async () => {
    const { ctx } = fixture();
    confirm.mockResolvedValue(false);
    await expect(requireCoachPovTarget({ ...ctx, claims: { ...ctx.claims, aal: "aal2" } }, coachId)).resolves.toMatchObject({ coachUserId: target });
    expect(confirm).not.toHaveBeenCalled();
  });
  it("rejects own, inactive, archived and elevated target accounts", async () => {
    for (const patch of [{ user_id: actor }, { status: "Inactive" }, { archived: true }]) {
      const { db, ctx } = fixture();
      Object.assign(db.rows("coaches")[0], patch);
      await expect(requireCoachPovTarget(ctx, coachId)).rejects.toThrow();
    }
    for (const role of ["admin", "finance", "media_manager", "specialist"]) {
      const { db, ctx } = fixture();
      db.rows("user_roles").push({ user_id: target, role });
      await expect(requireCoachPovTarget(ctx, coachId)).rejects.toThrow();
    }
  });
  it("fails closed when the target is an owner, loses the role or has ambiguous active mappings", async () => {
    const a = fixture();
    (a.rpc as any).mockResolvedValue({ data: true, error: null });
    await expect(requireCoachPovTarget(a.ctx, coachId)).rejects.toThrow();
    const b = fixture();
    b.db.rows("user_roles")[1].role = "client";
    await expect(requireCoachPovTarget(b.ctx, coachId)).rejects.toThrow();
    const c = fixture();
    c.db.rows("coaches")[1].user_id = target;
    await expect(requireCoachPovTarget(c.ctx, coachId)).rejects.toThrow();
  });
});
