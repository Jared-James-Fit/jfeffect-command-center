import { describe, expect, it } from "vitest";
import {
  exportAccess,
  importExport,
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

  it("keeps database exports out of the nightly mirror", () => {
    expect(isDatabaseExportBucket("database_export_10_12_26")).toBe(true);
    expect(isDatabaseExportBucket("avatars")).toBe(false);
    expect(isDatabaseExportBucket("database_export_x")).toBe(false);
  });
});
