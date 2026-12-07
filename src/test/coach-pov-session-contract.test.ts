import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(p, "utf8");
const sql = read("drizzle/migrations/0034_coach_pov_session_grants.sql");
const fn = read("src/lib/pov/coach-pov-session.functions.ts");
describe("coach POV delegation contract", () => {
  it("keeps live actor MFA, target identity and session binding separate", () => {
    expect(sql).toContain("s.id = public.jwt_session_id() AND s.user_id = auth.uid()");
    expect(sql).toContain("public.two_step_session_live(auth.uid(), public.jwt_session_id())");
    expect(sql).toContain("actor_session_id=public.jwt_session_id()");
    expect(sql).toContain("actor_user_id=auth.uid()");
    expect(sql).toContain("ended_at IS NULL AND expires_at>now()");
    expect(sql).toContain("public._coach_pov_target_ok(s.coach_id,s.coach_user_id)");
    expect(sql).toContain("coach_pov_distinct_identity");
    expect(sql).toContain("u.deleted_at IS NULL");
  });
  it("does not expose the grant ledger, target credentials or arbitrary access", () => {
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("REVOKE ALL ON TABLE public.coach_pov_sessions FROM PUBLIC, anon, authenticated");
    expect(sql).not.toMatch(/set_config\s*\(|ALTER ROLE|auth\.users\s+SET|EXECUTE\s+format\(/i);
    expect(fn).not.toMatch(/generateLink|verifyOtp|setSession|refresh_token/);
    expect(fn).toContain('requireCoachPovTarget(context, data.coachId)');
  });
  it("scopes the roster to the validated grant, including meet handling", () => {
    expect(sql).toContain("s public.coach_pov_sessions := public._coach_pov_require(_session)");
    expect(sql).toContain("c.assigned_coach_id=s.coach_id");
    expect(sql).toContain("h.handler_user_id=s.coach_user_id");
    expect(sql).toContain("h.status<>'cancelled'");
    expect(fn).toContain('rpc("coach_pov_roster", { _session: data.sessionId })');
  });
  it("keeps the migration in the managed journal", () => {
    const journal = JSON.parse(read("drizzle/migrations/meta/_journal.json"));
    expect(journal.entries.some((row: { tag: string }) => row.tag === "0034_coach_pov_session_grants")).toBe(true);
  });
  it("fails closed and identifies the exact opening stage instead of hiding all errors", () => {
    expect(fn).toContain("probe.failure.toUpperCase()");
    expect(fn).toContain('failure = "IDENTITY"');
    expect(fn).toContain("identity?.coachUserId !== target.coachUserId");
    expect(fn).toContain('rpc("coach_pov_end", { _session: parsed.data.id })');
    expect(fn).toContain("throw openFailure(failure)");
  });
});
