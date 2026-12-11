/**
 * Nightly database backups of JF Effect's own Supabase project into the R2
 * bucket, with no Lovable involved (.github/workflows/db-backup.yml).
 *
 * The workflow proves who it is with GitHub OIDC (this repository, this
 * workflow, main) and never holds the R2 keys: it asks this module for a
 * 15-minute link to write one dated object (`backups/db/<YYYY-MM-DD>/<name>`)
 * or to read one existing backup back for the integrity check. Nothing here
 * can delete or overwrite an older day's backup.
 */

import type { R2Config, R2Object } from "@/lib/r2.server";

export const DB_BACKUP_WORKFLOW = {
  audience: "jfeffect-db-backup",
  workflow: ".github/workflows/db-backup.yml",
  events: ["schedule", "workflow_dispatch"],
} as const;

export const DB_BACKUP_PREFIX = "backups/db/";
export const DB_BACKUP_NAMES = ["jfeffect.dump", "manifest.json"] as const;
export const DB_BACKUP_LINK_SECONDS = 15 * 60;

export type DbBackupDeps = {
  list: (cfg: R2Config, prefix: string) => Promise<R2Object[]>;
  presignGet: (cfg: R2Config, key: string, seconds: number) => Promise<string>;
  presignPut: (cfg: R2Config, key: string, seconds: number) => Promise<string>;
};

export type DbBackupAnswer =
  | { key: string; url: string; error?: never }
  | { backups: R2Object[]; error?: never }
  | { error: "bad_request" | "exists" | "not_found" };

/** The UTC day a backup made at `now` is filed under. */
export function backupDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export async function dbBackupAccess(
  cfg: R2Config,
  body: unknown,
  deps: DbBackupDeps,
  now: Date = new Date(),
): Promise<DbBackupAnswer> {
  const b = (body && typeof body === "object" ? body : {}) as {
    action?: unknown;
    name?: unknown;
    key?: unknown;
  };
  if (b.action === "list") {
    const backups = (await deps.list(cfg, DB_BACKUP_PREFIX)).filter(
      (o) => o.key !== DB_BACKUP_PREFIX,
    );
    return { backups };
  }
  if (b.action === "upload") {
    if (typeof b.name !== "string" || !(DB_BACKUP_NAMES as readonly string[]).includes(b.name))
      return { error: "bad_request" };
    const key = `${DB_BACKUP_PREFIX}${backupDay(now)}/${b.name}`;
    // One write per day per file: a second run the same day can't replace a good backup.
    if ((await deps.list(cfg, key)).some((o) => o.key === key)) return { error: "exists" };
    return { key, url: await deps.presignPut(cfg, key, DB_BACKUP_LINK_SECONDS) };
  }
  if (b.action === "get") {
    if (
      typeof b.key !== "string" ||
      !b.key.startsWith(DB_BACKUP_PREFIX) ||
      b.key.includes("..") ||
      b.key.length > 200
    )
      return { error: "bad_request" };
    const key = b.key;
    if (!(await deps.list(cfg, key)).some((o) => o.key === key)) return { error: "not_found" };
    return { key, url: await deps.presignGet(cfg, key, DB_BACKUP_LINK_SECONDS) };
  }
  return { error: "bad_request" };
}
