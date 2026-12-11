import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseListPage, type R2Config } from "@/lib/r2.server";
import { plainMd5, verifyBatch, VERIFY_KEY } from "@/lib/storage-verify.server";

const cfg: R2Config = { accessKeyId: "k", secretAccessKey: "s", bucket: "jfeffect-backups", endpoint: "https://acct.r2.cloudflarestorage.com", region: "auto" };
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const nodeMd5 = async (body: ReadableStream<Uint8Array>) => {
  const h = createHash("md5");
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) h.update(chunk);
  return h.digest("hex");
};

// Storage: bucket → path → { body, eTag }; R2: key → body (its ETag is its MD5)
function world(storage: Record<string, Record<string, { body: string; eTag: string }>>, r2: Record<string, string>) {
  const puts: Record<string, string> = {};
  const api = {
    listBuckets: async () => ({ data: Object.keys(storage).map((id) => ({ id, name: id })), error: null }),
    from: (b: string) => ({
      list: async (prefix: string) => ({
        data: prefix ? [] : Object.entries(storage[b]).map(([name, f]) => ({ name, id: name, metadata: { size: f.body.length, eTag: f.eTag } })),
        error: null,
      }),
    }),
  };
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    if (u.pathname.startsWith("/storage/v1/object/authenticated/")) {
      const [b, ...p] = u.pathname.slice("/storage/v1/object/authenticated/".length).split("/").map(decodeURIComponent);
      return new Response(storage[b][p.join("/")].body);
    }
    if (u.searchParams.get("list-type") === "2") {
      const items = Object.entries(r2).map(([k, body]) => `<Contents><Key>${k}</Key><Size>${body.length}</Size><ETag>&quot;${md5(body)}&quot;</ETag></Contents>`);
      return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${items.join("")}</ListBucketResult>`);
    }
    const key = decodeURIComponent(u.pathname.split("/").slice(2).join("/"));
    if (init?.method === "PUT") { puts[key] = String(init.body); return new Response(""); }
    return puts[key] != null ? new Response(puts[key]) : new Response("", { status: 404 });
  }) as typeof fetch;
  return { api, fetchImpl, puts };
}

describe("Storage → R2 backup check", () => {
  it("reads a plain MD5 eTag, and not a multipart one", () => {
    expect(plainMd5(`"${md5("a")}"`)).toBe(md5("a"));
    expect(plainMd5('"0123456789abcdef0123456789abcdef-3"')).toBeNull();
  });

  it("parses a listing page and its continuation", () => {
    const page = parseListPage("<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>t&amp;1</NextContinuationToken><Contents><Key>storage/a/x &amp; y.png</Key><Size>3</Size><ETag>&quot;abc&quot;</ETag></Contents></ListBucketResult>");
    expect(page).toEqual({ objects: [{ key: "storage/a/x & y.png", size: 3, etag: "abc" }], next: "t&1" });
  });

  it("matches count, size and MD5 per bucket, hashing multipart sources once", async () => {
    const w = world(
      {
        avatars: { "a.png": { body: "AAAA", eTag: `"${md5("AAAA")}"` } },
        "lift-videos": { "v.mp4": { body: "VIDEO", eTag: '"ffffffffffffffffffffffffffffffff-2"' } },
      },
      { "storage/avatars/a.png": "AAAA", "storage/lift-videos/v.mp4": "VIDEO", "storage/avatars/gone.png": "old" },
    );
    const r = await verifyBatch({ cfg, storage: w.api, supabaseUrl: "https://db.example", serviceKey: "svc", md5Stream: nodeMd5, fetchImpl: w.fetchImpl });
    expect(r.ok).toBe(true);
    expect(r.hashed).toBe(1);
    const by = Object.fromEntries(r.buckets.map((b) => [b.bucket, b]));
    expect(by.avatars).toMatchObject({ files: 1, copies: 1, checksumMatched: 1, extra: 1, missing: 0 });
    expect(by["lift-videos"]).toMatchObject({ files: 1, copies: 1, checksumMatched: 1, toHash: 0 });
    // remembered: the next check hashes nothing
    expect(JSON.parse(w.puts[VERIFY_KEY])["lift-videos/v.mp4"]).toBe(`5:"ffffffffffffffffffffffffffffffff-2"|${md5("VIDEO")}`);
    const again = await verifyBatch({ cfg, storage: w.api, supabaseUrl: "https://db.example", serviceKey: "svc", md5Stream: nodeMd5, fetchImpl: w.fetchImpl });
    expect(again).toMatchObject({ ok: true, hashed: 0 });
  });

  it("reports a missing copy, a size difference and a corrupt copy", async () => {
    const w = world(
      { b: { "missing.bin": { body: "M", eTag: `"${md5("M")}"` }, "short.bin": { body: "LONG", eTag: `"${md5("LONG")}"` }, "bad.bin": { body: "GOOD", eTag: `"${md5("GOOD")}"` } } },
      { "storage/b/short.bin": "LON", "storage/b/bad.bin": "EVIL" },
    );
    const r = await verifyBatch({ cfg, storage: w.api, supabaseUrl: "https://db.example", serviceKey: "svc", md5Stream: nodeMd5, fetchImpl: w.fetchImpl });
    expect(r.ok).toBe(false);
    expect(r.buckets[0]).toMatchObject({ files: 3, copies: 2, missing: 1, sizeMismatch: 1, checksumMismatched: 1 });
  });
});
