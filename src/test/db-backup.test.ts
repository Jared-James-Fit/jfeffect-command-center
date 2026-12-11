import { describe, expect, it } from "vitest";
import { backupDay, dbBackupAccess, type DbBackupDeps } from "@/lib/backup/db-backup.server";
import type { R2Config, R2Object } from "@/lib/r2.server";

const cfg = { bucket: "jfeffect-backups" } as R2Config;
const NOW = new Date("2026-12-12T07:41:00Z");

function deps(existing: string[] = []): DbBackupDeps & { puts: string[] } {
  const puts: string[] = [];
  return {
    puts,
    list: async (_c, prefix) =>
      existing
        .filter((k) => k.startsWith(prefix))
        .map((key): R2Object => ({ key, size: 1, etag: "x" })),
    presignGet: async (_c, key) => `https://r2/get/${key}`,
    presignPut: async (_c, key) => {
      puts.push(key);
      return `https://r2/put/${key}`;
    },
  };
}

describe("database backups into R2", () => {
  it("files today's dump under its UTC day", async () => {
    expect(backupDay(NOW)).toBe("2026-12-12");
    const d = deps();
    const a = await dbBackupAccess(cfg, { action: "upload", name: "jfeffect.dump" }, d, NOW);
    expect(a).toEqual({
      key: "backups/db/2026-12-12/jfeffect.dump",
      url: "https://r2/put/backups/db/2026-12-12/jfeffect.dump",
    });
  });

  it("never overwrites a backup already made that day", async () => {
    const d = deps(["backups/db/2026-12-12/jfeffect.dump"]);
    expect(await dbBackupAccess(cfg, { action: "upload", name: "jfeffect.dump" }, d, NOW)).toEqual({
      error: "exists",
    });
    expect(d.puts).toEqual([]);
  });

  it("writes only the two known files, nowhere else", async () => {
    for (const name of ["../exports/x", "storage/a.jpg", "", 5, undefined]) {
      expect(await dbBackupAccess(cfg, { action: "upload", name }, deps(), NOW)).toEqual({
        error: "bad_request",
      });
    }
    expect(await dbBackupAccess(cfg, { action: "delete" }, deps(), NOW)).toEqual({
      error: "bad_request",
    });
  });

  it("reads back only existing backups", async () => {
    const d = deps(["backups/db/2026-12-11/jfeffect.dump", "exports/lovable.backup"]);
    expect(
      await dbBackupAccess(cfg, { action: "get", key: "backups/db/2026-12-11/jfeffect.dump" }, d),
    ).toMatchObject({
      url: "https://r2/get/backups/db/2026-12-11/jfeffect.dump",
    });
    expect(await dbBackupAccess(cfg, { action: "get", key: "exports/lovable.backup" }, d)).toEqual({
      error: "bad_request",
    });
    expect(await dbBackupAccess(cfg, { action: "get", key: "backups/db/../x" }, d)).toEqual({
      error: "bad_request",
    });
    expect(
      await dbBackupAccess(cfg, { action: "get", key: "backups/db/2026-12-10/jfeffect.dump" }, d),
    ).toEqual({ error: "not_found" });
    expect(await dbBackupAccess(cfg, { action: "list" }, d)).toEqual({
      backups: [{ key: "backups/db/2026-12-11/jfeffect.dump", size: 1, etag: "x" }],
    });
  });
});
