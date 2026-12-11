import { describe, expect, it } from "vitest";
import {
  exportAccess,
  LINK_SECONDS,
  BACKEND_MOVE_WORKFLOW,
} from "@/lib/backend-move/export-access.server";
import { r2Config } from "@/lib/r2.server";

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
