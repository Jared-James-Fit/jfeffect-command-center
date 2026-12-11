/**
 * Mirrors every Supabase Storage file into the R2 backup bucket
 * (docs/migration/phase-2-plan.md). Supabase keeps no file backups; this copy
 * lives on Cloudflare, outside the database project, and replaces the Google
 * Drive archive. Files are streamed (never held in memory: the largest is
 * hundreds of MB, more than a Worker's memory). Nothing is ever deleted from the
 * mirror, so a file removed or overwritten in Storage stays recoverable from its
 * last copy. Server only.
 *
 * Layout: `storage/<bucket>/<path>`; `_manifest/storage.json` records what was
 * copied (`<bucket>/<path>` → `<size>:<etag or updated_at>`), so each run copies
 * only new or changed files. Called in batches by
 * .github/workflows/storage-backup.yml through /api/public/hooks/storage-mirror.
 */

import { r2GetText, r2Put, type R2Config } from "./r2.server";

export const MANIFEST_KEY = "_manifest/storage.json";

export type StoredFile = {
  bucket: string;
  path: string;
  size: number;
  version: string;
  mime: string;
};
export type Manifest = Record<string, string>;

export const fileKey = (f: Pick<StoredFile, "bucket" | "path">) => `${f.bucket}/${f.path}`;
export const fileStamp = (f: Pick<StoredFile, "size" | "version">) => `${f.size}:${f.version}`;

/** Files not yet in the mirror, or changed since their copy; smallest first so a batch makes the most progress. */
export function pendingFiles(files: StoredFile[], manifest: Manifest): StoredFile[] {
  return files
    .filter((f) => manifest[fileKey(f)] !== fileStamp(f))
    .sort((a, b) => a.size - b.size || fileKey(a).localeCompare(fileKey(b)));
}

type ListEntry = {
  name: string;
  id: string | null;
  updated_at?: string | null;
  metadata?: { size?: number; eTag?: string; mimetype?: string } | null;
};

type StorageApi = {
  listBuckets(): Promise<{ data: Array<{ id: string; name: string }> | null; error: unknown }>;
  from(bucket: string): {
    list(
      prefix: string,
      opts: { limit: number; offset: number; sortBy: { column: string; order: string } },
    ): Promise<{ data: ListEntry[] | null; error: unknown }>;
  };
};

/** Lovable Cloud's database export buckets, e.g. `database_export_10_12_26`. */
export const isDatabaseExportBucket = (id: string) => /^database_export_[0-9_]+$/.test(id);

/** Every file in every bucket but database exports (folders walked recursively, 1,000 entries a page). */
export async function listAllFiles(storage: StorageApi): Promise<StoredFile[]> {
  const { data: buckets, error } = await storage.listBuckets();
  if (error) throw new Error(`listBuckets: ${String((error as Error).message ?? error)}`);
  const out: StoredFile[] = [];
  for (const b of buckets ?? []) {
    // Database exports are copied once to exports/ by the backend-move workflow
    // (src/lib/backend-move/export-access.server.ts), never into the nightly mirror.
    if (isDatabaseExportBucket(b.id)) continue;
    const folders = [""];
    while (folders.length) {
      const prefix = folders.pop()!;
      for (let offset = 0; ; offset += 1000) {
        const { data, error: e } = await storage
          .from(b.id)
          .list(prefix, { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
        if (e) throw new Error(`list ${b.id}: ${String((e as Error).message ?? e)}`);
        for (const it of data ?? []) {
          const path = prefix ? `${prefix}/${it.name}` : it.name;
          if (it.id === null) folders.push(path);
          else if (it.name !== ".emptyFolderPlaceholder")
            out.push({
              bucket: b.id,
              path,
              size: Number(it.metadata?.size ?? 0),
              version: String(it.metadata?.eTag ?? it.updated_at ?? ""),
              mime: it.metadata?.mimetype || "application/octet-stream",
            });
        }
        if (!data || data.length < 1000) break;
      }
    }
  }
  return out;
}

export type MirrorResult = {
  files: number;
  bytes: number;
  copied: number;
  copiedBytes: number;
  failed: number;
  remaining: number;
  errors: string[];
};

/**
 * One batch: lists everything, copies pending files until `budgetMs` or `maxBytes`
 * is used, saves the manifest after every copy (a cut-off batch loses nothing).
 */
export async function mirrorBatch(deps: {
  cfg: R2Config;
  storage: StorageApi;
  supabaseUrl: string;
  serviceKey: string;
  budgetMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<MirrorResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const budgetMs = deps.budgetMs ?? 60_000;
  const maxBytes = deps.maxBytes ?? 1_500_000_000;
  const f = deps.fetchImpl ?? fetch;

  const files = await listAllFiles(deps.storage);
  const raw = await r2GetText(deps.cfg, MANIFEST_KEY, f);
  const manifest: Manifest = raw ? JSON.parse(raw) : {};
  const pending = pendingFiles(files, manifest);
  const result: MirrorResult = {
    files: files.length,
    bytes: files.reduce((s, x) => s + x.size, 0),
    copied: 0,
    copiedBytes: 0,
    failed: 0,
    remaining: pending.length,
    errors: [],
  };

  for (const file of pending) {
    if (now() - started > budgetMs) break;
    if (result.copiedBytes > 0 && result.copiedBytes + file.size > maxBytes) break;
    try {
      const src = await f(
        `${deps.supabaseUrl.replace(/\/$/, "")}/storage/v1/object/authenticated/${encodeURIComponent(file.bucket)}/${file.path
          .split("/")
          .map(encodeURIComponent)
          .join("/")}`,
        { headers: { Authorization: `Bearer ${deps.serviceKey}`, apikey: deps.serviceKey } },
      );
      if (!src.ok || !src.body) throw new Error(`read ${src.status}`);
      const length = Number(src.headers.get("content-length") ?? file.size);
      await r2Put(deps.cfg, `storage/${file.bucket}/${file.path}`, src.body, {
        contentType: src.headers.get("content-type") || file.mime,
        contentLength: length,
        fetchImpl: f,
      });
      manifest[fileKey(file)] = fileStamp(file);
      await r2Put(deps.cfg, MANIFEST_KEY, JSON.stringify(manifest), {
        contentType: "application/json",
        fetchImpl: f,
      });
      result.copied++;
      result.copiedBytes += length;
      result.remaining--;
    } catch (err) {
      result.failed++;
      // Bucket and error only: paths can carry client ids, and the workflow log is public.
      if (result.errors.length < 5)
        result.errors.push(
          `${file.bucket}: ${String((err as Error)?.message ?? err).slice(0, 160)}`,
        );
    }
  }
  return result;
}

/** The only caller: this repository's storage-backup workflow on main (GitHub OIDC, worker-oidc.ts). */
export const STORAGE_BACKUP_WORKFLOW = {
  audience: "jfeffect-storage-backup",
  workflow: ".github/workflows/storage-backup.yml",
  events: ["schedule", "workflow_dispatch"],
} as const;
