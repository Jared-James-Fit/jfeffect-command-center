import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COACH_POV_SCOPED_FNS, COACH_POV_SERVER_FNS, allowedCoachPovRequest } from "@/lib/pov/coach-pov-transport";

const read = (p: string) => readFileSync(p, "utf8");
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== "test") sources(p, out); }
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
const all = sources("src").map((p) => ({ p, s: read(p) }));

describe("Coach POV: the coach's client workspace", () => {
  it("runs each reviewed read handler as the coach, never with the administrator's reads", () => {
    expect(COACH_POV_SCOPED_FNS.size).toBeGreaterThan(50);
    for (const name of COACH_POV_SCOPED_FNS) {
      const defs = all.filter(({ s }) => new RegExp(`export const ${name}\\s*=\\s*createServerFn\\(`).test(s));
      // one handler per name: the guard and the scoping both go by the handler's name
      expect(defs.map((d) => d.p), name).toHaveLength(1);
      const def = defs[0].s.slice(defs[0].s.search(new RegExp(`export const ${name}\\s*=`)));
      const head = def.slice(0, def.indexOf(".handler("));
      // requireSupabaseAuth is what hands it the coach-scoped context
      expect(head, name).toContain(".middleware([requireSupabaseAuth])");
      // a handler that scopes itself is a COACH_POV_SERVER_FNS entry instead (scoping twice fails closed)
      expect(COACH_POV_SERVER_FNS.has(name), name).toBe(false);
    }
    const auth = read("src/integrations/supabase/auth-middleware.ts");
    expect(auth).toContain("if (coachPovGrant && COACH_POV_SCOPED_FNS.has(serverFnMeta?.name ?? ''))");
    expect(auth).toContain("scopeCoachPovRead({ supabase, userId: data.claims.sub }, coachPovGrant, authHeader)");
    // only the coach's id goes on; never the administrator's claims
    expect(auth).toContain("claims: { sub: context.userId, role: 'authenticated' }");
    expect(read("src/start.ts")).toContain("!COACH_POV_SERVER_FNS.has(fnName) && !COACH_POV_SCOPED_FNS.has(fnName)");
  });

  it("leaves out admin-only, Stripe, Google, AI and saved-data handlers", () => {
    for (const name of [
      "getAutoPayCard", "getClientBillingOverview", "getPlanChangeReviewFn", "adminPreviewClientPlanChange",
      "adminPreviewScheduledPlan", "previewGoogleSessionImport", "previewSessionPrebook", "getBookingOptionsFn",
      "readLinkFn", "intelligenceFn", "getSessionFn", "accessLogFn", "accessSessionFn", "getSetupLink",
      "getPasswordResetLink", "getClientMemberLinkFn", "listCoachingProducts", "getPhotoReminderSettings",
    ]) expect(COACH_POV_SCOPED_FNS.has(name), name).toBe(false);
  });

  it("reads the workspace's database functions, which are STABLE and answer by auth.uid()", () => {
    for (const rpc of [
      "program_gaps", "pl_logged_ids", "session_balance", "is_assigned_coach", "is_assigned_coach_for_client",
      "cleo_my_capabilities", "activity_feed", "client_recent_records",
    ]) expect(allowedCoachPovRequest(`/rest/v1/rpc/${rpc}`, "POST"), rpc).toBe(true);
    // writers and the denial log stay out
    for (const rpc of ["account_access_check", "pl_recompute_block_status", "save_progress_bodyweight", "mark_checkin_reviewed"])
      expect(allowedCoachPovRequest(`/rest/v1/rpc/${rpc}`, "POST"), rpc).toBe(false);
  });

  it("skips each read's own bookkeeping writes while an administrator views as the coach", () => {
    const pov = "inCoachPovRequest()";
    expect(read("src/lib/plan-changes.server.ts")).toContain(`if (await ${pov}) return changes;`);
    expect(read("src/lib/competition/prep.server.ts")).toContain("const persist = !opts.readOnly && !(await");
    expect(read("src/lib/nutrition-roadmap/roadmap.server.ts")).toContain(`!loaded.archived && !(await (await import("@/lib/pov/coach-pov-request.server")).${pov})`);
    expect(read("src/lib/client-gcal.server.ts")).toContain("if (due && (await");
    expect(read("src/lib/goal-intel/goals.server.ts")).toContain("if ((stale || opts.refresh) && !(await");
    expect(read("src/lib/coaching-sessions/sessions.ops.server.ts")).toContain("for (const call of povView ? [] :");
    const headshots = read("src/lib/headshots/headshots.functions.ts");
    expect(headshots).toContain("if (!povView) await s.recoverPendingHeadshot(");
    expect(headshots).toContain("{ logView: !povView }");
    expect(read("src/lib/headshots/headshots.server.ts")).toContain("opts.logView !== false");
    expect(read("src/lib/athlete-intel/intel.functions.ts")).toContain("if (!(context as any).povScoped) await (await import(\"./worker.server\")).recheckConsent(");
    const competition = read("src/lib/competition/competition.functions.ts");
    expect(competition).toContain("if (!(context as any).povScoped) {\n      const { importCompetitionChatFiles }");
    expect(competition).toContain("const row = data.markOpened && !povView");
    expect(read("src/lib/competition/handling.functions.ts")).toContain("if (data.save && (context as any).povScoped) throw");
  });
});

describe("Coach POV: View as a client", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  const client = "11111111-2222-3333-4444-555555555555";

  it("hands off to the administrator's own client view once, fresh, in this tab only", async () => {
    const { queueClientViewHandoff, takeClientViewHandoff } = await import("@/components/clients/use-enter-client-pov");
    queueClientViewHandoff({ clientId: client, name: "Matt", to: "/portal/workouts?open=2026-12-15" });
    const h = takeClientViewHandoff();
    expect(h).toMatchObject({ clientId: client, name: "Matt", to: "/portal/workouts?open=2026-12-15" });
    expect(takeClientViewHandoff()).toBeNull();
  });

  it("drops a stale, malformed or off-portal hand-off", async () => {
    const { queueClientViewHandoff, takeClientViewHandoff } = await import("@/components/clients/use-enter-client-pov");
    queueClientViewHandoff({ clientId: client, name: null });
    expect(takeClientViewHandoff(Date.now() + 3 * 60_000)).toBeNull();
    queueClientViewHandoff({ clientId: "not-a-client", name: null });
    expect(takeClientViewHandoff()).toBeNull();
    queueClientViewHandoff({ clientId: client, name: null, to: "https://elsewhere.example/portal" });
    expect(takeClientViewHandoff()).toBeNull();
  });

  it("closes the coach view first, then opens the client view from the admin's own app", () => {
    const hook = read("src/components/clients/use-enter-client-pov.ts");
    expect(hook).toContain('const coachHandoff = coachPov?.targetRole === "coach";');
    expect(hook).toContain('await exitCoachPov("/admin/clients");');
    expect(hook).toContain('if (started.current || loading || coachPov || viewOnly || role !== "admin") return;');
    expect(read("src/routes/_authenticated/admin/route.tsx")).toContain("useClientViewHandoff();");
    // signOut passes a click event: only an in-app admin path is followed
    expect(read("src/lib/pov/coach-pov-browser.ts")).toContain('typeof next === "string" && /^\\/admin\\/[^/]/.test(next)');
  });
});
