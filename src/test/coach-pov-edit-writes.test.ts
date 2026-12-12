import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { allowedCoachPovRequest, allowedCoachPovWrite, coachPovWriteHeaders, COACH_POV_HEADER } from "@/lib/pov/coach-pov-transport";

const grantRow = { current: null as any };
vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, _key: string, opts: any) => ({
    rpc: async (name: string, args: any) => {
      expect(name).toBe("coach_pov_check");
      expect(opts.global.headers.Authorization).toBe("Bearer admin-token");
      return grantRow.current?.id === args._session ? { data: grantRow.current, error: null } : { data: null, error: { message: "no" } };
    },
  }),
}));

const G = "11111111-1111-4111-8111-111111111111";
const soon = () => new Date(Date.now() + 4 * 60_000).toISOString();
const later = () => new Date(Date.now() + 60 * 60_000).toISOString();
const coachGrant = (extra: Record<string, unknown> = {}) => ({ id: G, coachId: "22222222-2222-4222-8222-222222222222", coachUserId: "33333333-3333-4333-8333-333333333333", targetRole: "coach", mode: "edit", editUntil: soon(), expiresAt: later(), ...extra });

beforeEach(() => {
  process.env.SUPABASE_URL = "https://db.example.co";
  process.env.SUPABASE_PUBLISHABLE_KEY = "pk";
  grantRow.current = coachGrant();
});

describe("coach POV edit mode: which requests are changes", () => {
  it("sends table writes and RPCs that aren't reviewed reads; reads stay on the coach-scoped transport", () => {
    expect(allowedCoachPovWrite("/rest/v1/pl_blocks?id=eq.1", "PATCH")).toBe(true);
    expect(allowedCoachPovWrite("/rest/v1/pl_exercise_rows", "POST")).toBe(true);
    expect(allowedCoachPovWrite("/rest/v1/pl_weeks?id=eq.1", "DELETE")).toBe(true);
    expect(allowedCoachPovWrite("/rest/v1/rpc/pl_logged_ids", "POST")).toBe(true);
    // a reviewed read never takes the write path
    expect(allowedCoachPovRequest("/rest/v1/rpc/pl_logged_ids", "POST")).toBe(true);
    expect(allowedCoachPovRequest("/rest/v1/pl_blocks?id=eq.1", "GET")).toBe(true);
    expect(allowedCoachPovRequest("/rest/v1/pl_blocks?id=eq.1", "PATCH")).toBe(false);
  });

  it("never reaches auth, storage or anything outside the REST API", () => {
    expect(allowedCoachPovWrite("/rest/v1/pl_blocks", "GET")).toBe(false);
    expect(allowedCoachPovWrite("/auth/v1/user", "PUT")).toBe(false);
    expect(allowedCoachPovWrite("/storage/v1/object/x", "POST")).toBe(false);
    expect(allowedCoachPovWrite("/rest/v1/rpc/anything", "PATCH")).toBe(false);
    expect(allowedCoachPovWrite("/rest/v1/../auth", "POST")).toBe(false);
    expect(allowedCoachPovWrite("/rest/v1/pl_blocks#x", "POST")).toBe(false);
  });

  it("keeps only the headers PostgREST needs to shape a write", () => {
    const h = coachPovWriteHeaders(new Headers({ prefer: "return=representation", "content-type": "application/json", authorization: "Bearer stolen", [COACH_POV_HEADER]: G }));
    expect(h).toEqual({ prefer: "return=representation", "content-type": "application/json" });
  });
});

describe("coach POV edit mode: the server check", () => {
  it("allows only this admin's own coach grant, with Edit on and not expired", async () => {
    const { coachPovEditGrant } = await import("@/lib/pov/coach-pov-act.server");
    expect(await coachPovEditGrant("Bearer admin-token", G)).toMatchObject({ id: G });
    grantRow.current = coachGrant({ mode: "view", editUntil: null });
    expect(await coachPovEditGrant("Bearer admin-token", G)).toBeNull();
    grantRow.current = coachGrant({ targetRole: "finance" });
    expect(await coachPovEditGrant("Bearer admin-token", G)).toBeNull();
    grantRow.current = coachGrant({ editUntil: new Date(Date.now() - 1000).toISOString() });
    expect(await coachPovEditGrant("Bearer admin-token", G)).toBeNull();
    grantRow.current = coachGrant({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(await coachPovEditGrant("Bearer admin-token", G)).toBeNull();
    grantRow.current = coachGrant();
    expect(await coachPovEditGrant(null, G)).toBeNull();
    expect(await coachPovEditGrant("Bearer admin-token", "not-a-grant")).toBeNull();
    expect(await coachPovEditGrant("Bearer admin-token", "44444444-4444-4444-8444-444444444444")).toBeNull();
  });

  it("sends the change as the admin (their token, no coach scope header) and never follows a redirect", async () => {
    const { forwardCoachPovWrite } = await import("@/lib/pov/coach-pov-act.server");
    const send = vi.fn(async (url: any, init: any) => {
      expect(String(url)).toBe("https://db.example.co/rest/v1/pl_blocks?id=eq.1");
      const h = init.headers as Headers;
      expect(h.get("authorization")).toBe("Bearer admin-token");
      expect(h.get("apikey")).toBe("pk");
      expect(h.get(COACH_POV_HEADER)).toBeNull();
      expect(h.get("prefer")).toBe("return=representation");
      expect(init.redirect).toBe("manual");
      return new Response('[{"id":"1"}]', { status: 200, headers: { "content-type": "application/json" } });
    });
    const r = await forwardCoachPovWrite("Bearer admin-token", { path: "/rest/v1/pl_blocks?id=eq.1", method: "PATCH", headers: { prefer: "return=representation" }, body: '{"name":"Peak"}' }, send as any);
    expect(r).toMatchObject({ status: 200, body: '[{"id":"1"}]' });
    const redirect = vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://elsewhere" } }));
    await expect(forwardCoachPovWrite("Bearer admin-token", { path: "/rest/v1/pl_blocks", method: "POST", headers: {} }, redirect as any)).rejects.toThrow();
    await expect(forwardCoachPovWrite("Bearer admin-token", { path: "/auth/v1/user", method: "PUT", headers: {} } as any, send as any)).rejects.toThrow();
  });

  it("is wired: unlisted server functions and REST changes need Edit on; finance views never write", () => {
    const start = readFileSync("src/start.ts", "utf8");
    expect(start).toContain("const g=await coachPovEditGrant(req?.headers.get(\"authorization\"),grantId);");
    expect(start).toContain("if(!g)throw new Error(COACH_POV_EDIT_OFF);");
    const fns = readFileSync("src/lib/pov/coach-pov-session.functions.ts", "utf8");
    expect(fns).toContain("if (req?.headers.get(COACH_POV_HEADER)!==data.sessionId || !authorization) throw unavailable();");
    expect(fns).toContain("if (!g) throw new Error(COACH_POV_EDIT_OFF);");
    const client = readFileSync("src/lib/pov/coach-pov-client.ts", "utf8");
    expect(client).toContain('p.targetRole!=="finance" && !allowedCoachPovRequest(path,method) && allowedCoachPovWrite(path,method)');
    const auth = readFileSync("src/lib/auth.tsx", "utf8");
    expect(auth).toContain("viewOnly:finance||!canEditCoachPov(verified)");
  });
});
