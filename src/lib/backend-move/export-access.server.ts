/**
 * Lets the backend-move workflow fetch the Lovable Cloud database export that
 * the founder uploads to the R2 backup bucket under `exports/`. The workflow
 * proves who it is with GitHub OIDC (this repository, this workflow, main);
 * it never holds the R2 keys, only a 15-minute link to one object.
 */

import type { R2Config, R2Object } from "@/lib/r2.server";

export const BACKEND_MOVE_WORKFLOW = {
  audience: "jfeffect-backend-move",
  workflow: ".github/workflows/backend-move.yml",
  events: ["workflow_dispatch"],
} as const;

export const EXPORT_PREFIX = "exports/";
export const LINK_SECONDS = 15 * 60;

export type ExportAccess = {
  exports: R2Object[];
  key?: string;
  url?: string;
  error?: "not_found" | "bad_key";
};

/** Every export, and a short-lived link to the one asked for (only under exports/). */
export async function exportAccess(
  cfg: R2Config,
  requested: string | undefined,
  deps: {
    list: (cfg: R2Config, prefix: string) => Promise<R2Object[]>;
    presign: (cfg: R2Config, key: string, seconds: number) => Promise<string>;
  },
): Promise<ExportAccess> {
  const exports = (await deps.list(cfg, EXPORT_PREFIX)).filter((o) => o.key !== EXPORT_PREFIX);
  if (!requested) return { exports };
  if (!requested.startsWith(EXPORT_PREFIX) || requested.includes("..") || requested.length > 300)
    return { exports, error: "bad_key" };
  if (!exports.some((o) => o.key === requested)) return { exports, error: "not_found" };
  return { exports, key: requested, url: await deps.presign(cfg, requested, LINK_SECONDS) };
}
