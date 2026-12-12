import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { allowedCoachPovStorage, coachPovStorageHeaders, COACH_POV_HEADER, COACH_POV_UPLOAD_MAX } from "@/lib/pov/coach-pov-transport";
import { base64ToBytes, bytesToBase64 } from "@/lib/pov/base64";

const G = "11111111-1111-4111-8111-111111111111";
const calls: any[] = [];
const boot = { current: null as any };

vi.mock("@/lib/pov/coach-pov-browser", () => ({
  getCoachPovBoot: () => boot.current,
  isCoachPovGrant: (b: any) => !!b && !("invalid" in b),
  coachPovUser: (p: any) => ({ id: p.coachUserId }),
}));
vi.mock("@/lib/pov/coach-pov-session.functions", () => ({
  storageCoachPovFn: async ({ data }: any) => {
    calls.push(data);
    return { status: 200, headers: { "content-type": "application/json" }, bodyBase64: bytesToBase64(new TextEncoder().encode(JSON.stringify({ Key: "photos/c1/a.jpg", Id: "x" }))) };
  },
  writeCoachPovRestFn: async () => { throw new Error("not this path"); },
  readCoachPovRestFn: async () => { throw new Error("not this path"); },
}));

beforeEach(() => {
  calls.length = 0;
  boot.current = { id: G, coachId: G, coachUserId: G, actorId: G, name: "Coach", mode: "view", targetRole: "coach", expiresAt: new Date(Date.now() + 3600_000).toISOString() };
});

describe("coach POV uploads", () => {
  it("only stored-file paths, never auth, buckets or dot segments", () => {
    expect(allowedCoachPovStorage("/storage/v1/object/photos/c1/a.jpg", "POST")).toBe(true);
    expect(allowedCoachPovStorage("/storage/v1/object/sign/photos/c1/a.jpg", "POST")).toBe(true);
    expect(allowedCoachPovStorage("/storage/v1/object/photos", "DELETE")).toBe(true);
    expect(allowedCoachPovStorage("/storage/v1/bucket/photos", "POST")).toBe(false);
    expect(allowedCoachPovStorage("/auth/v1/user", "PUT")).toBe(false);
    expect(allowedCoachPovStorage("/storage/v1/object/../bucket", "POST")).toBe(false);
    expect(allowedCoachPovStorage("/storage/v1/object/%2e%2e/bucket", "POST")).toBe(false);
    expect(allowedCoachPovStorage("/storage/v1/object/photos/a.jpg", "PATCH")).toBe(false);
    expect(coachPovStorageHeaders(new Headers({ "content-type": "image/jpeg", "x-upsert": "true", authorization: "Bearer x", [COACH_POV_HEADER]: G }))).toEqual({ "content-type": "image/jpeg", "x-upsert": "true" });
  });

  it("base64 keeps every byte", () => {
    const bytes = new Uint8Array(70_000).map((_, i) => (i * 37) % 256);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });

  it("a supabase-js photo upload in the coach view arrives whole at the server function", async () => {
    const { createCoachPovClient } = await import("@/lib/pov/coach-pov-client");
    const client = createCoachPovClient("https://db.example.co", "pk");
    const photo = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 250, 251, 0]);
    const { data, error } = await client.storage.from("photos").upload("c1/a.jpg", new Blob([photo], { type: "image/jpeg" }), { upsert: true });
    expect(error).toBeNull();
    expect(data?.path).toBe("c1/a.jpg");
    expect(calls).toHaveLength(1);
    const sent = calls[0];
    expect(sent.sessionId).toBe(G);
    expect(sent.request.path).toBe("/storage/v1/object/photos/c1/a.jpg");
    expect(sent.request.method).toBe("POST");
    const body = base64ToBytes(sent.request.bodyBase64);
    // the multipart body carries the photo's bytes unchanged
    const hay = Array.from(body).join(",");
    expect(hay).toContain(Array.from(photo).join(","));
  });

  it("finance views and oversize files never upload", async () => {
    const { createCoachPovClient } = await import("@/lib/pov/coach-pov-client");
    boot.current = { ...boot.current, targetRole: "finance" };
    const fin = createCoachPovClient("https://db.example.co", "pk");
    const r1 = await fin.storage.from("photos").upload("c1/a.jpg", new Blob([new Uint8Array([1])], { type: "image/jpeg" }));
    expect(r1.error).not.toBeNull();
    boot.current = { ...boot.current, targetRole: "coach" };
    const coach = createCoachPovClient("https://db.example.co", "pk");
    const r2 = await coach.storage.from("photos").upload("c1/big.jpg", new Blob([new Uint8Array(COACH_POV_UPLOAD_MAX + 1)], { type: "image/jpeg" }));
    expect(r2.error?.message).toMatch(/too big/);
    expect(calls).toHaveLength(0);
  });

  it("is checked server-side like every other change: Edit on, as the admin", () => {
    const fns = readFileSync("src/lib/pov/coach-pov-session.functions.ts", "utf8");
    const at = fns.indexOf("export const storageCoachPovFn");
    const block = fns.slice(at, at + 1500);
    expect(block).toContain("if (req?.headers.get(COACH_POV_HEADER)!==data.sessionId || !authorization) throw unavailable();");
    expect(block).toContain("if (!g) throw new Error(COACH_POV_EDIT_OFF);");
    expect(block).toContain("return forwardCoachPovStorage(authorization,data.request);");
  });
});

describe("forwardCoachPovStorage", () => {
  it("sends the bytes with the admin's token and no coach scope header", async () => {
    process.env.SUPABASE_URL = "https://db.example.co";
    process.env.SUPABASE_PUBLISHABLE_KEY = "pk";
    const { forwardCoachPovStorage } = await import("@/lib/pov/coach-pov-act.server");
    const bytes = new Uint8Array([9, 8, 7, 0, 255]);
    const send = vi.fn(async (url: any, init: any) => {
      expect(String(url)).toBe("https://db.example.co/storage/v1/object/photos/c1/a.jpg");
      const h = init.headers as Headers;
      expect(h.get("authorization")).toBe("Bearer admin-token");
      expect(h.get(COACH_POV_HEADER)).toBeNull();
      expect(h.get("content-type")).toBe("image/jpeg");
      expect(new Uint8Array(init.body)).toEqual(bytes);
      return new Response('{"Key":"photos/c1/a.jpg"}', { status: 200, headers: { "content-type": "application/json" } });
    });
    const r = await forwardCoachPovStorage("Bearer admin-token", { path: "/storage/v1/object/photos/c1/a.jpg", method: "POST", headers: { "content-type": "image/jpeg" }, bodyBase64: bytesToBase64(bytes) }, send as any);
    expect(r.status).toBe(200);
    expect(new TextDecoder().decode(base64ToBytes(r.bodyBase64!))).toContain("photos/c1/a.jpg");
    await expect(forwardCoachPovStorage("Bearer admin-token", { path: "/storage/v1/bucket/photos", method: "POST", headers: {} }, send as any)).rejects.toThrow();
  });
});
