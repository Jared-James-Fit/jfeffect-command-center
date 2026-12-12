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

export type ExportImport = {
  key: string;
  size: number;
  /** R2's ETag for a single PUT: the MD5 of the bytes it stored. */
  r2Md5: string;
  /** The source's ETag in Supabase Storage (multipart `<md5>-<parts>` for large uploads). */
  sourceEtag: string;
  error?: never;
};

/**
 * Copies one Lovable Cloud database export from Supabase Storage straight into
 * R2 under exports/<bucket>/<path> (server to server: the file never passes
 * through GitHub or a laptop), then reads back what R2 stored.
 *
 * Since the backend cutover the Worker's Supabase key is the new project's, so a
 * file still in the old Lovable Cloud Storage comes in through `from`: a
 * short-lived signed link made inside the old database. Only a link to that
 * exact file on the old project's Storage host is accepted.
 */
export const OLD_STORAGE_HOST = "ojrsinmwkqfuukfmtryx.supabase.co";

export function isOldExportLink(from: string, bucket: string, path: string): boolean {
  let u: URL;
  try {
    u = new URL(from);
  } catch {
    return false;
  }
  const want = `/storage/v1/object/sign/${encodeURIComponent(bucket)}/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
  return (
    u.protocol === "https:" &&
    u.host === OLD_STORAGE_HOST &&
    !u.username &&
    !u.password &&
    u.pathname === want &&
    !!u.searchParams.get("token")
  );
}

export async function importExport(
  source: string,
  expectSize: number | undefined,
  deps: {
    cfg: R2Config;
    supabaseUrl: string;
    serviceKey: string;
    isExportBucket: (bucket: string) => boolean;
    put: (
      cfg: R2Config,
      key: string,
      body: ReadableStream,
      opts: { contentType: string; contentLength: number },
    ) => Promise<void>;
    list: (cfg: R2Config, prefix: string) => Promise<R2Object[]>;
    fetchImpl?: typeof fetch;
    /** Signed link to the file on the old Lovable Cloud Storage (see isOldExportLink). */
    from?: string;
  },
): Promise<ExportImport | { error: "bad_source" | "read_failed" | "size_mismatch" }> {
  const slash = source.indexOf("/");
  const bucket = source.slice(0, slash);
  const path = source.slice(slash + 1);
  if (
    slash < 1 ||
    !path ||
    path.includes("..") ||
    source.length > 300 ||
    !deps.isExportBucket(bucket)
  )
    return { error: "bad_source" };
  if (deps.from !== undefined && !isOldExportLink(deps.from, bucket, path)) return { error: "bad_source" };
  const f = deps.fetchImpl ?? fetch;
  const src = deps.from !== undefined ? await f(deps.from, { headers: {} }) : await f(
    `${deps.supabaseUrl.replace(/\/$/, "")}/storage/v1/object/authenticated/${encodeURIComponent(bucket)}/${path
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`,
    { headers: { Authorization: `Bearer ${deps.serviceKey}`, apikey: deps.serviceKey } },
  );
  if (!src.ok || !src.body) return { error: "read_failed" };
  const header = src.headers.get("content-length");
  const size = header != null ? Number(header) : (expectSize ?? NaN);
  if (!Number.isSafeInteger(size) || size <= 0) {
    await src.body.cancel().catch(() => {});
    return { error: "read_failed" };
  }
  if (expectSize != null && size !== expectSize) {
    await src.body.cancel().catch(() => {});
    return { error: "size_mismatch" };
  }
  const sourceEtag = (src.headers.get("etag") ?? "").replace(/"/g, "");
  const key = `${EXPORT_PREFIX}${bucket}/${path}`;
  await deps.put(deps.cfg, key, src.body, {
    contentType: "application/octet-stream",
    contentLength: size,
  });
  const stored = (await deps.list(deps.cfg, key)).find((o) => o.key === key);
  if (!stored || stored.size !== size) return { error: "size_mismatch" };
  return { key, size, r2Md5: stored.etag, sourceEtag };
}

/** Where the nightly mirror keeps each Storage file in R2 (storage-mirror.server.ts). */
export const STORAGE_PREFIX = "storage/";
export const MAX_LINKS = 200;

export type StorageLinks = {
  links: { key: string; url: string; size: number; md5: string }[];
  missing: string[];
  error?: "bad_key" | "too_many";
};

/**
 * Short-lived links to mirrored Storage files, so the backend-move workflow can
 * load them into the new project without ever holding the R2 keys. Only keys
 * under storage/, at most MAX_LINKS a call; each comes with R2's size and MD5
 * (the single-PUT ETag) so the caller can prove what it downloaded.
 */
export async function storageLinks(
  cfg: R2Config,
  keys: unknown,
  deps: {
    list: (cfg: R2Config, prefix: string) => Promise<R2Object[]>;
    presign: (cfg: R2Config, key: string, seconds: number) => Promise<string>;
  },
): Promise<StorageLinks> {
  if (!Array.isArray(keys) || keys.length === 0)
    return { links: [], missing: [], error: "bad_key" };
  if (keys.length > MAX_LINKS) return { links: [], missing: [], error: "too_many" };
  for (const k of keys)
    if (
      typeof k !== "string" ||
      !k.startsWith(STORAGE_PREFIX) ||
      k.length > 1024 ||
      k.split("/").some((part) => part === ".." || part === ".")
    )
      return { links: [], missing: [], error: "bad_key" };
  const stored = new Map((await deps.list(cfg, STORAGE_PREFIX)).map((o) => [o.key, o]));
  const out: StorageLinks = { links: [], missing: [] };
  for (const key of keys as string[]) {
    const o = stored.get(key);
    if (!o) {
      out.missing.push(key);
      continue;
    }
    out.links.push({
      key,
      url: await deps.presign(cfg, key, LINK_SECONDS),
      size: o.size,
      md5: String(o.etag ?? "").replace(/"/g, ""),
    });
  }
  return out;
}
