import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";

const env = vi.hoisted(() => ({
  db: null as any,
  digital: true,
  premium: false,
  active: true,
  spend: vi.fn(),
  settle: vi.fn(),
  model: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b: any = { middleware: () => b, inputValidator: () => b, handler: (h: any) => h };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({ get supabaseAdmin() { return env.db; } }));
vi.mock("@/lib/native-purchases.server", () => ({ digitalPaidAllowedFor: async () => env.digital }));
vi.mock("@/lib/ai-credits/meter.server", () => ({ spendAiCredits: env.spend }));
vi.mock("@/lib/ai-consent/consent.server", () => ({ requireOwnAiConsent: async () => {} }));
vi.mock("@/lib/ai/model-client.server", () => ({ estimateCost: () => 0 }));
vi.mock("@/lib/ai/route-call.server", () => ({ readRouteOverride: async () => null }));
vi.mock("@/lib/ai/staged-call.server", () => ({ stagedCall: env.model, WaitingForModel: class extends Error {}, ModelsExhausted: class extends Error {}, OPENAI_CREDITS_HINT: "" }));

import { startMealPlanCreate, retryMealPlanImport, startMealPlanImport } from "@/lib/nutrition-import/import.functions";
import { getMyNutritionPlanningAccess } from "@/lib/premium/premium.functions";
import { decideRevision } from "@/lib/nutrition-roadmap/roadmap.server";
import { ensureCheckinPlan } from "@/lib/checkin-coordination/plan.server";
import { evaluateRoadmap, runRoadmapTick } from "@/lib/nutrition-roadmap/evaluate.server";
import { getMyRoadmapFn, explainRoadmapFn, saveMyRoadmapGoalFn, submitRoadmapCheckinFn, setRoadmapConsentFn } from "@/lib/nutrition-roadmap/roadmap.functions";
import { runQueuedMealImport } from "@/lib/nutrition-import/import.server";

const targets = { calories: 2200, protein_g: 160, carbs_g: 230, fat_g: 70 };
const args = (data: any) => ({ context: { userId: "u", supabase: env.db }, data }) as any;
const create = () => startMealPlanCreate(args({ answers: { trainingDays: 0, mealsPerDay: 4, health: ["none"] } }));

beforeEach(() => {
  vi.clearAllMocks();
  env.premium = false;
  env.active = true;
  env.digital = true;
  env.db = new FakeDb({
    clients: [{ id: "c", user_id: "u", service_tier: "self_serve", archived: false, date_of_birth: "1990-01-01" }],
    app_members: [{ id: "m", user_id: "u" }],
    member_nutrition_targets: [{ ...targets, member_id: "m", active: true }],
    nutrition_targets: [{ id: "saved", client_id: "c" }],
  });
  env.spend.mockResolvedValue({ data: { ok: true, use_id: "credit" } });
  env.db.rpc = async (name: string, fields: any) => {
    if (name === "premium_active") return { data: env.premium && fields._user_id === "u" };
    if (name === "member_can_consume") return { data: env.active && fields._user_id === "u" };
    if (name === "ai_credits_settle") { env.settle(fields); return { data: true }; }
    throw new Error("Unexpected RPC " + name);
  };
});

describe("member meal planning", () => {
  it.each(["free", "iPhone", "lapsed", "coached", "archived"])("denies a new draft and a retry before charging for %s", async (member) => {
    env.premium = member !== "free";
    env.digital = member !== "iPhone";
    env.active = member !== "lapsed";
    if (member === "coached") env.db.rows("clients")[0].service_tier = "coaching";
    if (member === "archived") env.db.rows("clients")[0].archived = true;
    await expect(getMyNutritionPlanningAccess(args({}))).resolves.toEqual({ premium: false });
    expect(await create()).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(env.db.rows("nutrition_imports")).toHaveLength(0);
    env.db.rows("nutrition_imports").push({ id: "attempt", user_id: "u", kind: "create", audience: "member", status: "failed" });
    expect(await retryMealPlanImport(args({ id: "attempt" }))).toMatchObject({ ok: false });
    expect(env.spend).not.toHaveBeenCalled();
  });

  it("queues an entitled member's draft with their targets", async () => {
    env.premium = true;
    await expect(getMyNutritionPlanningAccess(args({}))).resolves.toEqual({ premium: true });
    expect(await create()).toMatchObject({ ok: true });
    expect(env.spend).toHaveBeenCalledWith("u", "nutrition_create", null);
    expect(env.db.rows("nutrition_imports")[0]).toMatchObject({ status: "pending", answers: { targets } });
  });

  it("refunds a queued draft if Premium ended, keeping previously saved plans", async () => {
    env.db.rows("nutrition_imports").push({ id: "pending", user_id: "u", kind: "create", audience: "member", status: "pending", updated_at: new Date().toISOString(), credit_use_id: "credit" });
    expect(await runQueuedMealImport(env.db, "pending")).toMatchObject({ status: "failed" });
    expect(env.model).not.toHaveBeenCalled();
    expect(env.settle).toHaveBeenCalledWith(expect.objectContaining({ _use_id: "credit", _ok: false }));
    expect(env.db.rows("nutrition_targets")).toEqual([{ id: "saved", client_id: "c" }]);
  });

  it("imports a free member's own meal plan independently of draft access", async () => {
    const r = await startMealPlanImport(args({ audience: "member", kind: "text", text: "TRAINING-DAY MENU\nMeal 1: Breakfast\n3 eggs\n100 g strawberries", rightsConfirmed: true }));
    expect(r).toMatchObject({ ok: true, status: "ready" });
    expect(env.spend).not.toHaveBeenCalled();
  });
});

describe("adaptive member targets", () => {
  const proposal = { id: "r", client_id: "c", status: "proposed", decider: "athlete", plan: { blocks: [] }, proposal: { next: { kcal: 2100, proteinG: 160, carbsG: 230, fatG: 60 } } } as any;

  it("blocks approval of a previously issued proposal when the grant ends, but allows dismissal", async () => {
    env.db.rows("nutrition_roadmap_revisions").push({ ...proposal });
    await expect(decideRevision(env.db, proposal, "approve", "u", null)).rejects.toThrow("Adaptive target");
    expect(env.db.rows("member_nutrition_targets")).toHaveLength(1);
    expect(env.db.rows("nutrition_roadmap_revisions")[0].status).toBe("proposed");
    await expect(decideRevision(env.db, proposal, "reject", "u", null)).resolves.toMatchObject({ targetsWritten: false });
    expect(env.db.rows("nutrition_roadmap_revisions")[0].status).toBe("rejected");
  });

  it("writes an approved Premium target and keeps the old targets as history", async () => {
    env.premium = true;
    env.db.rows("member_nutrition_targets")[0].id = "old";
    env.db.rows("nutrition_roadmap_revisions").push({ ...proposal });
    await expect(decideRevision(env.db, proposal, "approve", "u", null)).resolves.toMatchObject({ targetsWritten: true });
    expect(env.db.rows("member_nutrition_targets")).toEqual([
      expect.objectContaining({ id: "old", active: false }),
      expect.objectContaining({ calories: 2100, active: true }),
    ]);
  });

  it("permits free members to disable an old consent while requiring a current grant to enable it", async () => {
    await expect(setRoadmapConsentFn(args({ consent: true }))).rejects.toThrow("unavailable");
    await expect(setRoadmapConsentFn(args({ consent: false }))).resolves.toMatchObject({ ok: true });
    expect(env.db.rows("nutrition_roadmaps")).toHaveLength(0);
    env.premium = true;
    await expect(setRoadmapConsentFn(args({ consent: true }))).resolves.toMatchObject({ ok: true });
  });
});

describe("nutrition roadmap membership", () => {
  it.each(["new", "downgraded", "native", "lapsed"])("does no planning work for a %s free view, including bookmarked actions", async (state) => {
    if (state === "native" || state === "lapsed") env.premium = true;
    if (state === "native") env.digital = false;
    if (state === "lapsed") env.active = false;
    const c = env.db.rows("clients")[0];
    c.bodyweight_goal_type = "lose";
    if (state !== "new") {
      env.db.rows("nutrition_roadmaps").push({ client_id: "c", active_revision_id: "saved", auto_adjust: true });
      env.db.rows("nutrition_roadmap_revisions").push({ id: "saved", client_id: "c", status: "active" });
    }
    const before = structuredClone(env.db.rows("nutrition_roadmaps"));
    const beforeRevisions = structuredClone(env.db.rows("nutrition_roadmap_revisions"));
    const read = vi.spyOn(env.db, "from");
    await expect(getMyRoadmapFn(args({}))).resolves.toBeNull();
    await expect(explainRoadmapFn(args({}))).resolves.toBeNull();
    await expect(evaluateRoadmap(env.db, "c", { trigger: "checkin" })).resolves.toBeNull();
    await expect(saveMyRoadmapGoalFn(args({ type: null }))).rejects.toThrow("unavailable");
    await expect(submitRoadmapCheckinFn(args({ answers: { training: 4 } }))).rejects.toThrow("unavailable");
    expect(read.mock.calls.every(([table]) => table === "clients")).toBe(true);
    await expect(runRoadmapTick(env.db)).resolves.toEqual({ clients: 0, created: 0, failed: 0 });
    expect(c.bodyweight_goal_type).toBe("lose");
    expect(env.db.rows("nutrition_roadmaps")).toEqual(before);
    expect(env.db.rows("nutrition_roadmap_revisions")).toEqual(beforeRevisions);
    expect(env.db.rows("nutrition_roadmap_checkins")).toHaveLength(0);
    expect(env.db.rows("member_nutrition_targets")).toEqual([{ ...targets, member_id: "m", active: true }]);
  });

  it("resolves a coach preview against the viewed account's grant and checks permission first", async () => {
    const userRpc = env.db.rpc;
    let staff = true;
    env.db.rpc = (name: string, fields: any) =>
      ["has_role", "is_assigned_coach"].includes(name) ? Promise.resolve({ data: staff }) : userRpc(name, fields);
    const preview = { context: { userId: "coach", supabase: env.db }, data: { viewAsClientId: "c" } } as any;
    await expect(getMyNutritionPlanningAccess(preview)).resolves.toEqual({ premium: false });
    env.premium = true;
    await expect(getMyNutritionPlanningAccess(preview)).resolves.toEqual({ premium: true });
    staff = false;
    await expect(getMyNutritionPlanningAccess(preview)).rejects.toThrow("Forbidden");
  });

  it("drops roadmap questions from an open check-in on downgrade and preserves completed history", async () => {
    const plan = { version: 1, extras: [{ key: "roadmap", asks: ["tracking"] }, { key: "bodyweight" }], skipped: [] };
    const row = { id: "check", client_id: "c", created_at: "2026-12-06T12:00:00Z", status: "pending", plan };
    env.db.rows("messenger_checkins").push({ ...row });
    expect((await ensureCheckinPlan(env.db, { ...row, status: "completed" } as any))?.extras).toEqual(plan.extras);
    const open = await ensureCheckinPlan(env.db, row as any);
    expect(open?.extras).toEqual([{ key: "bodyweight" }]);
    expect(env.db.rows("messenger_checkins")[0].plan).toEqual(open);
  });

  it("protects approval of an old roadmap even when it proposes no target changes", async () => {
    const proposal = { id: "p", client_id: "c", status: "proposed", decider: "athlete", proposal: null } as any;
    env.db.rows("nutrition_roadmap_revisions").push(proposal);
    await expect(decideRevision(env.db, proposal, "approve", "u", null)).rejects.toThrow("unavailable");
    expect(proposal.status).toBe("proposed");
  });

  it.each(["coaching", "self_serve"])("keeps the roadmap read for eligible %s athletes", async tier => {
    env.db.rows("clients")[0].service_tier = tier;
    env.db.rows("member_nutrition_targets")[0].created_at = "2026-11-23T10:00:00Z";
    env.premium = tier === "self_serve";
    await expect(getMyRoadmapFn(args({}))).resolves.toMatchObject({ state: "no_goal", selfCoached: tier === "self_serve" });
  });
});
