import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  bearerToken,
  decodeJwtClaims,
  roleRequiresMfa,
  serverRefusesForMfa,
  TWO_STEP_ENABLED,
  verifiedFactorCount,
} from "@/lib/mfa-rules";
import { twoStepGateStep } from "@/lib/two-step";

const rpc = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: (...a: any[]) => rpc.fn(...a) } }));

import { checkStaffMfa, resetMfaGuardCache } from "@/lib/mfa-guard.server";

const ADMIN = "00000000-0000-0000-0000-00000000000a";
const CLIENT = "00000000-0000-0000-0000-00000000000c";

function token(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(claims)}.c2lnbmF0dXJl`;
}

describe("who has to set up or enter a code", () => {
  const gate = (o: Partial<Parameters<typeof twoStepGateStep>[0]>) =>
    twoStepGateStep({ team: false, required: false, aal: "aal1", verifiedFactors: 0, rememberedVerified: false, status: null, ...o });
  const verified = { verified: true, methods: [{ id: "1", kind: "sms" as const, label: "", createdAt: null, lastUsedAt: null }] };
  const unverified = { ...verified, verified: false };

  it("is admins only: coaches, finance, staff, clients and members sign in with a password", () => {
    expect(roleRequiresMfa("admin")).toBe(true);
    for (const r of ["finance", "coach", "client", "member", "media_manager", null, undefined, ""]) expect(roleRequiresMfa(r as any)).toBe(false);
  });

  it("lets an admin in once they've confirmed, with a code or any other way: no second setup wall", () => {
    const way = (kind: "passkey" | "totp") => ({ id: "2", kind, label: "", createdAt: null, lastUsedAt: null });
    const strong = (kind: "passkey" | "totp") => ({ verified: true, methods: [...verified.methods, way(kind)] });
    expect(gate({ team: true, required: true, status: unverified })).toBe("verify");
    expect(gate({ team: true, required: true, status: verified })).toBe("pass");
    expect(gate({ team: true, required: true, status: strong("passkey") })).toBe("pass");
    expect(gate({ team: true, required: true, status: strong("totp") })).toBe("pass");
    // a coach who turned two-step on keeps it, emailed code and all, with no setup asked
    expect(gate({ team: true, required: false, status: verified })).toBe("pass");
    expect(gate({ team: true, required: false, status: unverified })).toBe("verify");
  });

  it("lets clients and members straight through with no request", () => {
    expect(gate({ team: false })).toBe("pass");
    expect(gate({ team: false, aal: "aal2" })).toBe("pass");
  });

  it("asks the server about a team login, unless this device confirmed the session already", () => {
    expect(gate({ team: true, required: true })).toBe("check");
    expect(gate({ team: true, required: true, rememberedVerified: true })).toBe("pass");
    expect(gate({ team: true, verifiedFactors: 1, aal: "aal2" })).toBe("pass");
  });

  it("asks a login that needs one and has none to set one up, and anyone else with none passes", () => {
    expect(gate({ team: true, required: true, status: { verified: false, methods: [] } })).toBe("enroll");
    // the finance login's old aal2 session, from an authenticator since removed, still sets one up
    expect(gate({ team: true, required: true, aal: "aal2", status: { verified: true, methods: [] } })).toBe("enroll");
    expect(gate({ team: true, required: false, status: { verified: false, methods: [] } })).toBe("pass");
  });

  it("asks a login with any way (text, passkey, app) to confirm once per session", () => {
    expect(gate({ team: true, required: true, status: unverified })).toBe("verify");
    expect(gate({ team: true, required: false, status: verified })).toBe("pass");
    // the server's answer wins over what this device remembered
    expect(gate({ team: true, required: true, rememberedVerified: true, status: unverified })).toBe("verify");
    // anyone with an authenticator app, whatever their role
    expect(gate({ team: false, verifiedFactors: 1, status: unverified })).toBe("verify");
  });

  it("counts only verified authenticators (a half-finished setup is none)", () => {
    expect(verifiedFactorCount({ factors: [{ status: "verified" }, { status: "unverified" }] })).toBe(1);
    expect(verifiedFactorCount({ factors: [] })).toBe(0);
    expect(verifiedFactorCount(null)).toBe(0);
    expect(verifiedFactorCount({})).toBe(0);
  });
});

describe("reading the session's level from its token", () => {
  it("reads a Supabase token's claims, accents and all", () => {
    const claims = decodeJwtClaims(token({ sub: ADMIN, aal: "aal2", email: "josé@example.com" }));
    expect(claims).toMatchObject({ sub: ADMIN, aal: "aal2", email: "josé@example.com" });
  });

  it("gives nothing for anything that isn't a token", () => {
    for (const t of [null, undefined, "", "abc", "a.b", "a.!!!.c", "a.b.c.d"]) expect(decodeJwtClaims(t as any)).toBeNull();
  });

  it("takes the token from a Bearer header only", () => {
    expect(bearerToken("Bearer abc.def.ghi")).toBe("abc.def.ghi");
    expect(bearerToken("bearer  abc ")).toBe("abc");
    expect(bearerToken("Basic xyz")).toBeNull();
    expect(bearerToken(null)).toBeNull();
    expect(bearerToken("Bearer ")).toBeNull();
  });

  it("refuses only a login with an authenticator whose session hasn't had its code", () => {
    const enrolled = new Set([ADMIN]);
    expect(serverRefusesForMfa({ sub: ADMIN, aal: "aal1" }, enrolled)).toBe(true);
    expect(serverRefusesForMfa({ sub: ADMIN }, enrolled)).toBe(true);
    expect(serverRefusesForMfa({ sub: ADMIN, aal: "aal2" }, enrolled)).toBe(false);
    expect(serverRefusesForMfa({ sub: CLIENT, aal: "aal1" }, enrolled)).toBe(false);
    expect(serverRefusesForMfa({ sub: ADMIN, aal: "aal1" }, null)).toBe(false);
    expect(serverRefusesForMfa(null, enrolled)).toBe(false);
    expect(serverRefusesForMfa({ role: "service_role" }, enrolled)).toBe(false);
  });
});

describe("the server guard every server function runs through (two-step is off)", () => {
  beforeEach(() => {
    resetMfaGuardCache();
    rpc.fn.mockReset();
    rpc.fn.mockResolvedValue({ data: [ADMIN], error: null });
  });

  it("is switched off: TWO_STEP_ENABLED is false", () => {
    expect(TWO_STEP_ENABLED).toBe(false);
  });

  it("lets every login through on a password alone and never asks the database", async () => {
    await expect(checkStaffMfa(`Bearer ${token({ sub: ADMIN, aal: "aal1" })}`)).resolves.toBeUndefined();
    await expect(checkStaffMfa(`Bearer ${token({ sub: ADMIN, aal: "aal1", session_id: "a1000000-0000-0000-0000-000000000001" })}`)).resolves.toBeUndefined();
    await expect(checkStaffMfa(`Bearer ${token({ sub: CLIENT, aal: "aal1" })}`)).resolves.toBeUndefined();
    await expect(checkStaffMfa(null)).resolves.toBeUndefined();
    expect(rpc.fn).not.toHaveBeenCalled();
  });
});

describe("wired in everywhere", () => {
  it("runs the guard on every server function, before the team-preview guard", () => {
    const start = readFileSync("src/start.ts", "utf8");
    expect(start).toContain("functionMiddleware: [attachSupabaseAuth, staffMfaGuard, coachPovGuard, teamPreviewGuard, povGuard, nativeAppMark]");
    expect(start).toContain('import("@/lib/mfa-guard.server")');
  });

  it("shows no two-step screen over signed-in pages and no two-step card on the admin's account", () => {
    const layout = readFileSync("src/routes/_authenticated/route.tsx", "utf8");
    expect(layout).not.toContain("StaffMfaGate");
    expect(readFileSync("src/routes/_authenticated/admin/account.tsx", "utf8")).not.toContain("TwoStepCard");
  });
});

describe("the database half (20270424091500_staff_mfa.sql)", () => {
  const sql = readFileSync("supabase/migrations/20270424091500_staff_mfa.sql", "utf8");
  const fn = (name: string) => {
    const at = sql.indexOf(`FUNCTION public.${name}(`);
    return sql.slice(at, sql.indexOf("$function$;", at));
  };

  it("lets a session use a login's staff rights only once it's confirmed, if that login has a way to confirm (20270512090000)", () => {
    const later = readFileSync("supabase/migrations/20270512090000_two_step_sms_passkeys.sql", "utf8");
    const at = later.indexOf("FUNCTION public.caller_mfa_ok(");
    const ok = later.slice(at, later.indexOf("$function$;", at));
    expect(ok).toContain("_uid IS DISTINCT FROM auth.uid()");
    expect(ok).toContain("coalesce(auth.jwt() ->> 'aal', '') = 'aal2'");
    expect(ok).toContain("NOT public.two_step_login_has(_uid)");
    expect(ok).toContain("public.two_step_session_live(_uid, public.jwt_session_id())");
    expect(later).toContain("f.user_id = _uid AND f.status = 'verified'");
  });

  it("checks it in all four functions, only after the role is found, and never for the client role", () => {
    for (const name of ["has_role", "has_permission", "is_admin_viewer", "is_business_owner"]) {
      const body = fn(name);
      expect(body, name).toMatch(/CASE[\s\S]*THEN[\s\S]*caller_mfa_ok/);
    }
    expect(fn("has_role")).toContain("_role = 'client' OR public.caller_mfa_ok(_user_id)");
    // the finance login's admin view still goes through is_admin_viewer, in read-only transactions
    expect(fn("has_role")).toContain("current_setting('transaction_read_only') = 'on'");
    expect(fn("has_role")).toContain("public.is_admin_viewer()");
  });

  it("keeps the list of logins with two-step for the server only", () => {
    for (const f of [sql, readFileSync("supabase/migrations/20270512090000_two_step_sms_passkeys.sql", "utf8")]) {
      expect(f).toContain("REVOKE ALL ON FUNCTION public.mfa_enforced_logins() FROM PUBLIC, anon, authenticated;");
      expect(f).toContain("GRANT EXECUTE ON FUNCTION public.mfa_enforced_logins() TO service_role;");
    }
  });

  it("defines is_business_owner before has_permission uses it, and gives up on a busy lock", () => {
    expect(sql.indexOf("FUNCTION public.is_business_owner(")).toBeLessThan(sql.indexOf("FUNCTION public.has_permission("));
    expect(sql).toContain("SET lock_timeout = '5s';");
    expect(sql.trim().endsWith("RESET lock_timeout;")).toBe(true);
  });
});
