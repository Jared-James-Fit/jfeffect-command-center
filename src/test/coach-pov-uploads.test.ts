import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { allowedCoachPovStorage, coachPovStorageHeaders, coachPovUploadTarget, isSignedUploadPut, COACH_POV_HEADER } from "@/lib/pov/coach-pov-transport";
import { base64ToBytes, bytesToBase64 } from "@/lib/pov/base64";

const G = "11111111-1111-4111-8111-111111111111";
const calls: any[] = [];
const signs: any[] = [];
const puts: any[] = [];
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
  signCoachPovUploadFn: async ({ data }: any) => {
    signs.push(data);
    return { url: `/storage/v1/object/upload/sign/${data.bucket}/${data.object}?token=tok123` };
  },
  writeCoachPovRestFn: async () => { throw new Error("not this path"); },
  readCoachPovRestFn: async () => { throw new Error("not this path"); },
}));

beforeEach(() => {
  calls.length = 0;
  signs.length = 0;
  puts.length = 0;
  vi.stubGlobal("fetch", async (url: any, init: any) => {
    puts.push({ url: String(url), init });
    return new Response(JSON.stringify({ Key: "photos/c1/a.jpg" }), { status: 200, headers: { "content-type": "application/json" } });
  });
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

  it("tells uploads (any size) from other file requests", () => {
    expect(coachPovUploadTarget("/storage/v1/object/lift-videos/u1/a.mp4", "POST")).toEqual({ bucket: "lift-videos", object: "u1/a.mp4" });
    expect(coachPovUploadTarget("/storage/v1/object/lift-videos/u1/a.mp4", "PUT")).toEqual({ bucket: "lift-videos", object: "u1/a.mp4" });
    expect(coachPovUploadTarget("/storage/v1/object/sign/lift-videos/u1/a.mp4", "POST")).toBeNull();
    expect(coachPovUploadTarget("/storage/v1/object/list/lift-videos", "POST")).toBeNull();
    expect(coachPovUploadTarget("/storage/v1/object/lift-videos", "DELETE")).toBeNull();
    expect(isSignedUploadPut("/storage/v1/object/upload/sign/lift-videos/u1/a.mp4?token=t", "PUT")).toBe(true);
    expect(isSignedUploadPut("/storage/v1/object/upload/sign/lift-videos/u1/a.mp4", "PUT")).toBe(false);
  });

  it("a supabase-js photo upload gets a one-time link from the server, then goes straight to storage whole", async () => {
    const { createCoachPovClient } = await import("@/lib/pov/coach-pov-client");
    const client = createCoachPovClient("https://db.example.co", "pk");
    const photo = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 250, 251, 0]);
    const { data, error } = await client.storage.from("photos").upload("c1/a.jpg", new Blob([photo], { type: "image/jpeg" }), { upsert: true });
    expect(error).toBeNull();
    expect(data?.path).toBe("c1/a.jpg");
    expect(signs).toEqual([{ sessionId: G, bucket: "photos", object: "c1/a.jpg", upsert: true }]);
    expect(calls).toHaveLength(0);
    expect(puts).toHaveLength(1);
    expect(puts[0].url).toBe("https://db.example.co/storage/v1/object/upload/sign/photos/c1/a.jpg?token=tok123");
    expect(puts[0].init.method).toBe("PUT");
    const body = new Uint8Array(await new Response(puts[0].init.body).arrayBuffer());
    expect(Array.from(body).join(",")).toContain(Array.from(photo).join(","));
  });

  it("a big video uploads the same way, never through a server function", async () => {
    const { createCoachPovClient } = await import("@/lib/pov/coach-pov-client");
    const client = createCoachPovClient("https://db.example.co", "pk");
    const video = new Blob([new Uint8Array(40 * 1024 * 1024)], { type: "video/mp4" });
    const { error } = await client.storage.from("lift-videos").upload("u1/squat.mp4", video, { contentType: "video/mp4" });
    expect(error).toBeNull();
    expect(signs).toEqual([{ sessionId: G, bucket: "lift-videos", object: "u1/squat.mp4", upsert: false }]);
    expect(calls).toHaveLength(0);
    expect(puts).toHaveLength(1);
  });

  it("an upload to a link the server already made goes straight to storage", async () => {
    const { createCoachPovClient } = await import("@/lib/pov/coach-pov-client");
    const client = createCoachPovClient("https://db.example.co", "pk");
    const { error } = await (client.storage.from("set-videos") as any).uploadToSignedUrl("u1/b.mp4", "tok9", new Blob([new Uint8Array([1, 2])], { type: "video/mp4" }));
    expect(error).toBeNull();
    expect(signs).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect(puts[0].url).toBe("https://db.example.co/storage/v1/object/upload/sign/set-videos/u1/b.mp4?token=tok9");
  });

  it("other file requests (a viewing link) go through the server as the admin", async () => {
    const { createCoachPovClient } = await import("@/lib/pov/coach-pov-client");
    const client = createCoachPovClient("https://db.example.co", "pk");
    await client.storage.from("lift-videos").createSignedUrl("u1/squat.mp4", 3600);
    expect(calls).toHaveLength(1);
    expect(calls[0].request.path).toBe("/storage/v1/object/sign/lift-videos/u1/squat.mp4");
    expect(puts).toHaveLength(0);
  });

  it("finance views never upload", async () => {
    const { createCoachPovClient } = await import("@/lib/pov/coach-pov-client");
    boot.current = { ...boot.current, targetRole: "finance" };
    const fin = createCoachPovClient("https://db.example.co", "pk");
    const r1 = await fin.storage.from("photos").upload("c1/a.jpg", new Blob([new Uint8Array([1])], { type: "image/jpeg" }));
    expect(r1.error).not.toBeNull();
    expect(signs).toHaveLength(0);
    expect(puts).toHaveLength(0);
  });

  it("is checked server-side like every other change: Edit on, as the admin", () => {
    const fns = readFileSync("src/lib/pov/coach-pov-session.functions.ts", "utf8");
    const at = fns.indexOf("export const storageCoachPovFn");
    const block = fns.slice(at, at + 1500);
    const sat = fns.indexOf("export const signCoachPovUploadFn");
    const sign = fns.slice(sat, sat + 1500);
    expect(sign).toContain("if (req?.headers.get(COACH_POV_HEADER)!==data.sessionId || !authorization) throw unavailable();");
    expect(sign).toContain("if (!g) throw new Error(COACH_POV_EDIT_OFF);");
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

describe("signCoachPovUpload", () => {
  it("asks storage for a one-time link for exactly this file, as the admin", async () => {
    process.env.SUPABASE_URL = "https://db.example.co";
    process.env.SUPABASE_PUBLISHABLE_KEY = "pk";
    const { signCoachPovUpload } = await import("@/lib/pov/coach-pov-act.server");
    const send = vi.fn(async (url: any, init: any) => {
      expect(String(url)).toBe("https://db.example.co/storage/v1/object/upload/sign/lift-videos/u1/a.mp4");
      expect((init.headers as Headers).get("authorization")).toBe("Bearer admin-token");
      expect((init.headers as Headers).get("x-upsert")).toBe("true");
      expect((init.headers as Headers).get(COACH_POV_HEADER)).toBeNull();
      return new Response(JSON.stringify({ url: "/object/upload/sign/lift-videos/u1/a.mp4?token=abc" }), { status: 200 });
    });
    expect(await signCoachPovUpload("Bearer admin-token", { bucket: "lift-videos", object: "u1/a.mp4", upsert: true }, send as any)).toEqual({ url: "/storage/v1/object/upload/sign/lift-videos/u1/a.mp4?token=abc" });
    // a link for anything else is refused
    const odd = vi.fn(async () => new Response(JSON.stringify({ url: "/object/upload/sign/other/x?token=abc" }), { status: 200 }));
    await expect(signCoachPovUpload("Bearer admin-token", { bucket: "lift-videos", object: "u1/a.mp4", upsert: false }, odd as any)).rejects.toThrow();
    const denied = vi.fn(async () => new Response(JSON.stringify({ message: "new row violates row-level security policy" }), { status: 403 }));
    await expect(signCoachPovUpload("Bearer admin-token", { bucket: "lift-videos", object: "u1/a.mp4", upsert: false }, denied as any)).rejects.toThrow(/row-level security/);
    await expect(signCoachPovUpload("Bearer admin-token", { bucket: "../x", object: "a", upsert: false }, send as any)).rejects.toThrow();
  });
});
