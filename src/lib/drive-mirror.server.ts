/**
 * Copies the media that exists only in Google Drive (media_items rows: client
 * submission clips uploaded straight to Drive, never to Storage) into the R2
 * backup bucket, so they survive the Lovable connector gateway going away
 * (docs/migration/phase-2-plan.md). Every other Drive-linked file also has a
 * Storage copy, which storage-mirror.server.ts already backs up.
 *
 * Layout: `drive/media_items/<row id>`; `_manifest/drive.json` records what was
 * copied (`<row id>` → `<drive file id>:<size>:<md5>`). A copy only counts once
 * R2's ETag (the MD5 of a single-part upload) equals the MD5 Drive reports for
 * the file, so every manifest entry is a checksum match. Files are streamed,
 * never held in memory. Nothing is deleted from the mirror. Answers counts only.
 * Called in batches by .github/workflows/storage-backup.yml through
 * /api/public/hooks/drive-mirror.
 */

import { r2GetText, r2List, r2Put, type R2Config } from "./r2.server";

export const DRIVE_MANIFEST_KEY = "_manifest/drive.json";
export const driveCopyKey = (rowId: string) => `drive/media_items/${rowId}`;

export type DriveItem = { id: string; driveFileId: string };
export type DriveMeta = { size: number; md5: string | null; mimeType: string };
export type DriveManifest = Record<string, string>;

export type DriveMirrorResult = {
  items: number;
  copied: number;
  copiedBytes: number;
  failed: number;
  remaining: number;
  /** Items whose copy is recorded with a matching MD5. */
  verified: number;
  errors: string[];
};

export type DriveDeps = {
  cfg: R2Config;
  items: DriveItem[];
  /** Size, MD5 and type of a Drive file (files.get). */
  meta(driveFileId: string): Promise<DriveMeta>;
  /** The file's bytes (files.get alt=media). */
  download(driveFileId: string): Promise<Response>;
  budgetMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
};

const isMd5 = (s: string | null | undefined) => !!s && /^[0-9a-f]{32}$/.test(s);

/** Items with no checksum-matched copy for their current Drive file. */
export function pendingDriveItems(items: DriveItem[], manifest: DriveManifest): DriveItem[] {
  return items.filter((it) => manifest[it.id]?.split(":")[0] !== it.driveFileId);
}

export async function driveMirrorBatch(deps: DriveDeps): Promise<DriveMirrorResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const budgetMs = deps.budgetMs ?? 60_000;
  const maxBytes = deps.maxBytes ?? 1_500_000_000;
  const f = deps.fetchImpl ?? fetch;

  const raw = await r2GetText(deps.cfg, DRIVE_MANIFEST_KEY, f);
  const manifest: DriveManifest = raw ? JSON.parse(raw) : {};
  const pending = pendingDriveItems(deps.items, manifest);
  const result: DriveMirrorResult = {
    items: deps.items.length,
    copied: 0,
    copiedBytes: 0,
    failed: 0,
    remaining: pending.length,
    verified: deps.items.length - pending.length,
    errors: [],
  };

  for (const item of pending) {
    if (now() - started > budgetMs) break;
    try {
      const meta = await deps.meta(item.driveFileId);
      if (!isMd5(meta.md5)) throw new Error("Drive reports no MD5 for this file");
      if (result.copiedBytes > 0 && result.copiedBytes + meta.size > maxBytes) break;
      const src = await deps.download(item.driveFileId);
      if (!src.ok || !src.body) throw new Error(`Drive read ${src.status}`);
      const key = driveCopyKey(item.id);
      await r2Put(deps.cfg, key, src.body, {
        contentType: meta.mimeType || "application/octet-stream",
        contentLength: meta.size,
        fetchImpl: f,
      });
      const [stored] = (await r2List(deps.cfg, key, f)).filter((o) => o.key === key);
      if (!stored || stored.size !== meta.size || stored.etag.toLowerCase() !== meta.md5)
        throw new Error("copy does not match Drive (size or MD5)");
      manifest[item.id] = `${item.driveFileId}:${meta.size}:${meta.md5}`;
      await r2Put(deps.cfg, DRIVE_MANIFEST_KEY, JSON.stringify(manifest), {
        contentType: "application/json",
        fetchImpl: f,
      });
      result.copied++;
      result.copiedBytes += meta.size;
      result.remaining--;
      result.verified++;
    } catch (err) {
      result.failed++;
      // Error text only: ids can identify a client, and the workflow log is public.
      if (result.errors.length < 5)
        result.errors.push(String((err as Error)?.message ?? err).slice(0, 160));
    }
  }
  return result;
}
