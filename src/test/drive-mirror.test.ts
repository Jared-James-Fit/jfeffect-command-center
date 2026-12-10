import { describe, expect, it, vi } from "vitest";
import { r2Config } from "@/lib/r2.server";
import {
  DRIVE_MANIFEST_KEY,
  driveCopyKey,
  driveMirrorBatch,
  pendingDriveItems,
} from "@/lib/drive-mirror.server";

const MD5 = "0123456789abcdef0123456789abcdef";

// A fake R2 bucket: PUT stores size + the given ETag, GET reads, list-type=2 lists.
function fakeR2(etagFor: (key: string) => string) {
  const objects = new Map<string, { size: number; etag: string; body?: string }>();
  const puts: string[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const key = decodeURIComponent(u.pathname.replace(/^\/jfeffect-backups\/?/, ""));
    if (init?.method === "PUT") {
      puts.push(key);
      const len = Number((init.headers as Record<string, string>)["content-length"] ?? 0);
      const body = typeof init.body === "string" ? init.body : undefined;
      objects.set(key, { size: body ? body.length : len, etag: etagFor(key), body });
      return new Response("", { status: 200 });
    }
    if (u.searchParams.get("list-type") === "2") {
      const prefix = u.searchParams.get("prefix") ?? "";
      const xml = [...objects]
        .filter(([k]) => k.startsWith(prefix))
        .map(
          ([k, o]) =>
            `<Contents><Key>${k}</Key><Size>${o.size}</Size><ETag>"${o.etag}"</ETag></Contents>`,
        )
        .join("");
      return new Response(
        `<ListBucketResult><IsTruncated>false</IsTruncated>${xml}</ListBucketResult>`,
      );
    }
    const o = objects.get(key);
    return o?.body != null ? new Response(o.body) : new Response("", { status: 404 });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, puts, objects };
}

const cfg = r2Config({ R2_ACCESS_KEY_ID: "a", R2_SECRET_ACCESS_KEY: "b" })!;
const items = [
  { id: "row-1", driveFileId: "d1" },
  { id: "row-2", driveFileId: "d2" },
];
const meta = async () => ({ size: 4, md5: MD5, mimeType: "video/mp4" });
const download = async () => new Response(new Uint8Array(4), { status: 200 });

describe("drive-only media → R2", () => {
  it("copies each item, records it only after R2's MD5 matches Drive's, and skips it next time", async () => {
    const r2 = fakeR2(() => MD5);
    const r = await driveMirrorBatch({ cfg, items, meta, download, fetchImpl: r2.fetchImpl });
    expect(r).toMatchObject({ items: 2, copied: 2, failed: 0, remaining: 0, verified: 2 });
    expect(r2.puts).toEqual([
      driveCopyKey("row-1"),
      DRIVE_MANIFEST_KEY,
      driveCopyKey("row-2"),
      DRIVE_MANIFEST_KEY,
    ]);
    const again = await driveMirrorBatch({ cfg, items, meta, download, fetchImpl: r2.fetchImpl });
    expect(again).toMatchObject({ copied: 0, remaining: 0, verified: 2 });
  });

  it("does not record a copy whose MD5 differs, and reports no ids", async () => {
    const r2 = fakeR2((k) => (k === DRIVE_MANIFEST_KEY ? "x" : "ffffffffffffffffffffffffffffffff"));
    const r = await driveMirrorBatch({ cfg, items, meta, download, fetchImpl: r2.fetchImpl });
    expect(r).toMatchObject({ copied: 0, failed: 2, remaining: 2, verified: 0 });
    expect(r.errors.join(" ")).toContain("does not match Drive");
    expect(r.errors.join(" ")).not.toContain("row-");
    expect(r2.puts).not.toContain(DRIVE_MANIFEST_KEY);
  });

  it("refuses a file Drive gives no MD5 for (e.g. a Google Doc) without uploading it", async () => {
    const r2 = fakeR2(() => MD5);
    const r = await driveMirrorBatch({
      cfg,
      items: [items[0]],
      meta: async () => ({ size: 4, md5: null, mimeType: "application/vnd.google-apps.document" }),
      download,
      fetchImpl: r2.fetchImpl,
    });
    expect(r).toMatchObject({ copied: 0, failed: 1, remaining: 1 });
    expect(r2.puts).toEqual([]);
  });

  it("treats a changed Drive file id as pending again", () => {
    expect(pendingDriveItems(items, { "row-1": `d1:4:${MD5}`, "row-2": `old:4:${MD5}` })).toEqual([
      items[1],
    ]);
  });
});
