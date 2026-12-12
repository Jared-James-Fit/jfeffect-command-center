import { describe, expect, it } from "vitest";
import {
  exportAccess,
  importExport,
  storageLinks,
  MAX_LINKS,
  LINK_SECONDS,
  BACKEND_MOVE_WORKFLOW,
} from "@/lib/backend-move/export-access.server";
import { r2Config } from "@/lib/r2.server";
import { isDatabaseExportBucket } from "@/lib/storage-mirror.server";

const cfg = r2Config({ R2_ACCESS_KEY_ID: "id", R2_SECRET_ACCESS_KEY: "secret" })!;
const objects = [
  { key: "exports/", size: 0, etag: "x" },
  { key: "exports/lovable-2026-12-11.dump", size: 210_000_000, etag: "abc" },
];
const deps = (calls: string[]) => ({
  list: async (_c: unknown, prefix: string) => {
    calls.push(`list:${prefix}`);
    return objects;
  },
  presign: async (_c: unknown, key: string, s: number) => {
    calls.push(`presign:${key}:${s}`);
    return `https://signed/${key}`;
  },
});

describe("backend-move export access", () => {
  it("only the backend-move workflow, only by hand", () => {
    expect(BACKEND_MOVE_WORKFLOW).toEqual({
      audience: "jfeffect-backend-move",
      workflow: ".github/workflows/backend-move.yml",
      events: ["workflow_dispatch"],
    });
  });

  it("lists exports without the folder marker and signs nothing unasked", async () => {
    const calls: string[] = [];
    const r = await exportAccess(cfg, undefined, deps(calls));
    expect(r.exports.map((o) => o.key)).toEqual(["exports/lovable-2026-12-11.dump"]);
    expect(r.url).toBeUndefined();
    expect(calls).toEqual(["list:exports/"]);
  });

  it("signs a 15-minute link for an existing export only", async () => {
    const calls: string[] = [];
    const r = await exportAccess(cfg, "exports/lovable-2026-12-11.dump", deps(calls));
    expect(r.url).toBe("https://signed/exports/lovable-2026-12-11.dump");
    expect(calls).toContain(`presign:exports/lovable-2026-12-11.dump:${LINK_SECONDS}`);
    expect(LINK_SECONDS).toBe(900);
  });

  it("refuses keys outside exports/ and missing ones", async () => {
    const calls: string[] = [];
    expect((await exportAccess(cfg, "storage/avatars/a.png", deps(calls))).error).toBe("bad_key");
    expect((await exportAccess(cfg, "exports/../storage/x", deps(calls))).error).toBe("bad_key");
    expect((await exportAccess(cfg, "exports/nope.dump", deps(calls))).error).toBe("not_found");
    expect(calls.some((c) => c.startsWith("presign"))).toBe(false);
  });
});

describe("backend-move export import", () => {
  const src = "database_export_10_12_26/jfeffect-command-center_261210.backup";
  const mk = (opts: { length?: string | null; stored?: number; ok?: boolean }) => {
    const calls: string[] = [];
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push(`get:${url}:${(init.headers as Record<string, string>).apikey}`);
      const headers: Record<string, string> = { etag: '"051e-9"' };
      if (opts.length !== null) headers["content-length"] = opts.length ?? "4";
      return new Response(opts.ok === false ? null : bytes, {
        status: opts.ok === false ? 404 : 200,
        headers,
      });
    }) as unknown as typeof fetch;
    return {
      calls,
      deps: {
        cfg,
        supabaseUrl: "https://old.supabase.co/",
        serviceKey: "svc",
        isExportBucket: isDatabaseExportBucket,
        fetchImpl,
        put: async (_c: unknown, key: string, _b: ReadableStream, o: { contentLength: number }) => {
          calls.push(`put:${key}:${o.contentLength}`);
        },
        list: async (_c: unknown, prefix: string) => {
          calls.push(`list:${prefix}`);
          return [{ key: prefix, size: opts.stored ?? 4, etag: "md5hex" }];
        },
      },
    };
  };

  it("copies server to server into exports/<bucket>/<path> and reads back R2's MD5", async () => {
    const { calls, deps } = mk({});
    const r = await importExport(src, 4, deps);
    expect(r).toEqual({
      key: `exports/${src}`,
      size: 4,
      r2Md5: "md5hex",
      sourceEtag: "051e-9",
    });
    expect(calls).toEqual([
      `get:https://old.supabase.co/storage/v1/object/authenticated/${src}:svc`,
      `put:exports/${src}:4`,
      `list:exports/${src}`,
    ]);
  });

  it("only takes database export buckets and no path tricks", async () => {
    for (const bad of [
      "avatars/a.png",
      "database_export_1/../x",
      "database_export_1/",
      "/x",
      "x",
    ]) {
      const { calls, deps } = mk({});
      expect(await importExport(bad, undefined, deps)).toEqual({ error: "bad_source" });
      expect(calls).toEqual([]);
    }
  });

  it("refuses a size it didn't expect and a short write", async () => {
    expect(await importExport(src, 5, mk({}).deps)).toEqual({ error: "size_mismatch" });
    expect(await importExport(src, 4, mk({ stored: 3 }).deps)).toEqual({ error: "size_mismatch" });
    expect(await importExport(src, 4, mk({ ok: false }).deps)).toEqual({ error: "read_failed" });
    expect((await importExport(src, 4, mk({ length: null }).deps)) as unknown).toMatchObject({
      size: 4,
    });
  });

  it("reads a file still on the old Lovable Storage through its signed link, nothing else", async () => {
    const src2 = "database_export_12_12_26/jfeffect-command-center_261212.backup";
    const link = `https://ojrsinmwkqfuukfmtryx.supabase.co/storage/v1/object/sign/${src2}?token=t`;
    const { calls, deps } = mk({});
    expect(await importExport(src2, 4, { ...deps, from: link })).toEqual({
      key: `exports/${src2}`,
      size: 4,
      r2Md5: "md5hex",
      sourceEtag: "051e-9",
    });
    expect(calls[0]).toBe(`get:${link}:undefined`);
    for (const bad of [
      link.replace("https:", "http:"),
      link.replace("ojrsinmwkqfuukfmtryx", "evil"),
      link.replace("?token=t", ""),
      link.replace("/sign/", "/public/"),
      link.replace("261212", "261210"),
      `https://ojrsinmwkqfuukfmtryx.supabase.co/storage/v1/object/sign/avatars/a.png?token=t`,
      "not a url",
    ]) {
      const m = mk({});
      expect(await importExport(src2, 4, { ...m.deps, from: bad })).toEqual({ error: "bad_source" });
      expect(m.calls).toEqual([]);
    }
  });

  it("keeps database exports out of the nightly mirror", () => {
    expect(isDatabaseExportBucket("database_export_10_12_26")).toBe(true);
    expect(isDatabaseExportBucket("avatars")).toBe(false);
    expect(isDatabaseExportBucket("database_export_x")).toBe(false);
  });
});

describe("backend-move storage links", () => {
  const stored = [
    { key: "storage/avatars/u1/a.png", size: 1234, etag: '"0cc175b9c0f1b6a831c399e269772661"' },
    { key: "storage/videos/u2/lift clip.mp4", size: 99, etag: "92eb5ffee6ae2fec3ad71c777531578f" },
  ];
  const sdeps = (calls: string[]) => ({
    list: async (_c: unknown, prefix: string) => {
      calls.push(`list:${prefix}`);
      return stored;
    },
    presign: async (_c: unknown, key: string, s: number) => {
      calls.push(`presign:${key}:${s}`);
      return `https://signed/${key}`;
    },
  });

  it("signs mirrored files with R2's size and unquoted MD5, and reports missing ones", async () => {
    const calls: string[] = [];
    const r = await storageLinks(
      cfg,
      ["storage/avatars/u1/a.png", "storage/videos/u2/lift clip.mp4", "storage/avatars/gone.png"],
      sdeps(calls),
    );
    expect(r.error).toBeUndefined();
    expect(r.links).toEqual([
      {
        key: "storage/avatars/u1/a.png",
        url: "https://signed/storage/avatars/u1/a.png",
        size: 1234,
        md5: "0cc175b9c0f1b6a831c399e269772661",
      },
      {
        key: "storage/videos/u2/lift clip.mp4",
        url: "https://signed/storage/videos/u2/lift clip.mp4",
        size: 99,
        md5: "92eb5ffee6ae2fec3ad71c777531578f",
      },
    ]);
    expect(r.missing).toEqual(["storage/avatars/gone.png"]);
    expect(calls).toEqual([
      "list:storage/",
      `presign:storage/avatars/u1/a.png:${LINK_SECONDS}`,
      `presign:storage/videos/u2/lift clip.mp4:${LINK_SECONDS}`,
    ]);
  });

  it("refuses anything outside storage/, traversal, non-strings, empty and oversized batches", async () => {
    const calls: string[] = [];
    for (const bad of [
      ["exports/jfeffect.backup"],
      ["storage/../exports/x"],
      ["storage/a/./b"],
      [42],
      [],
      "storage/a",
      undefined,
    ])
      expect((await storageLinks(cfg, bad, sdeps(calls))).error).toBe("bad_key");
    const many = Array.from({ length: MAX_LINKS + 1 }, (_, i) => `storage/b/${i}`);
    expect((await storageLinks(cfg, many, sdeps(calls))).error).toBe("too_many");
    expect(calls).toEqual([]);
  });
});
