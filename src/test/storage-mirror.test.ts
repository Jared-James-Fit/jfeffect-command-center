import { describe, expect, it, vi } from "vitest";
import { r2Config } from "@/lib/r2.server";
import {
  MANIFEST_KEY,
  listAllFiles,
  mirrorBatch,
  pendingFiles,
  type StoredFile,
} from "@/lib/storage-mirror.server";

const file = (bucket: string, path: string, size: number, version = "e1"): StoredFile => ({
  bucket,
  path,
  size,
  version,
  mime: "video/mp4",
});

// A fake Storage API: buckets of { "folder/file": size }.
function fakeStorage(buckets: Record<string, Record<string, number>>) {
  return {
    listBuckets: async () => ({
      data: Object.keys(buckets).map((id) => ({ id, name: id })),
      error: null,
    }),
    from: (bucket: string) => ({
      list: async (prefix: string) => {
        const names = new Map<string, { file: boolean; size: number }>();
        for (const [p, size] of Object.entries(buckets[bucket])) {
          if (prefix && !p.startsWith(prefix + "/")) continue;
          const rest = prefix ? p.slice(prefix.length + 1) : p;
          const [head, ...tail] = rest.split("/");
          names.set(head, tail.length ? { file: false, size: 0 } : { file: true, size });
        }
        return {
          data: [...names].map(([name, v]) => ({
            name,
            id: v.file ? `id-${name}` : null,
            metadata: v.file
              ? { size: v.size, eTag: `"e-${v.size}"`, mimetype: "video/mp4" }
              : null,
          })),
          error: null,
        };
      },
    }),
  };
}

describe("Storage → R2 mirror", () => {
  it("walks every bucket and folder", async () => {
    const files = await listAllFiles(
      fakeStorage({
        "lift-videos": { "u1/2026/a.mp4": 10, "u1/b.mp4": 20 },
        avatars: { "x.png": 5 },
      }),
    );
    expect(files.map((f) => `${f.bucket}/${f.path}:${f.size}`).sort()).toEqual([
      "avatars/x.png:5",
      "lift-videos/u1/2026/a.mp4:10",
      "lift-videos/u1/b.mp4:20",
    ]);
  });

  it("copies only new or changed files, smallest first", () => {
    const files = [
      file("b", "big", 100),
      file("b", "same", 5),
      file("b", "changed", 7, "e2"),
      file("b", "new", 3),
    ];
    const pending = pendingFiles(files, { "b/same": "5:e1", "b/changed": "7:e1" });
    expect(pending.map((f) => f.path)).toEqual(["new", "changed", "big"]);
  });

  it("streams each file to R2 and saves the manifest after every copy", async () => {
    const cfg = r2Config({ R2_ACCESS_KEY_ID: "a", R2_SECRET_ACCESS_KEY: "b" })!;
    const puts: string[] = [];
    let manifest = "";
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/storage/v1/object/authenticated/")) {
        return new Response(new Uint8Array(4), {
          status: 200,
          headers: { "content-length": "4", "content-type": "video/mp4" },
        });
      }
      const key = decodeURIComponent(new URL(url).pathname.replace("/jfeffect-backups/", ""));
      if (init?.method === "GET")
        return manifest ? new Response(manifest) : new Response("", { status: 404 });
      puts.push(key);
      if (key === MANIFEST_KEY) manifest = String(init?.body);
      return new Response("", { status: 200 });
    });
    const storage = fakeStorage({ "lift-videos": { "u1/a.mp4": 4, "u1/b.mp4": 4 } });
    const r = await mirrorBatch({
      cfg,
      storage,
      supabaseUrl: "https://ref.supabase.co",
      serviceKey: "svc",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(r).toMatchObject({ files: 2, copied: 2, failed: 0, remaining: 0 });
    expect(puts).toEqual([
      "storage/lift-videos/u1/a.mp4",
      MANIFEST_KEY,
      "storage/lift-videos/u1/b.mp4",
      MANIFEST_KEY,
    ]);
    // A second run finds nothing to copy.
    const again = await mirrorBatch({
      cfg,
      storage,
      supabaseUrl: "https://ref.supabase.co",
      serviceKey: "svc",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(again).toMatchObject({ copied: 0, remaining: 0 });
  });

  it("stops at the time budget and reports what remains; errors name the bucket only", async () => {
    const cfg = r2Config({ R2_ACCESS_KEY_ID: "a", R2_SECRET_ACCESS_KEY: "b" })!;
    let t = 0;
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/storage/v1/object/authenticated/"))
        return new Response("gone", { status: 404 });
      if (init?.method === "GET") return new Response("", { status: 404 });
      return new Response("", { status: 200 });
    });
    const r = await mirrorBatch({
      cfg,
      storage: fakeStorage({ media: { "client-123/a.mp4": 1, "client-123/b.mp4": 2 } }),
      supabaseUrl: "https://ref.supabase.co",
      serviceKey: "svc",
      budgetMs: 5,
      now: () => (t += 4),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(r.failed).toBe(1);
    expect(r.remaining).toBe(2);
    expect(r.errors).toEqual(["media: read 404"]);
  });
});
