/**
 * Checks the Storage → R2 mirror (storage-mirror.server.ts) file by file: every
 * Storage file has a copy at `storage/<bucket>/<path>` with the same size and
 * the same MD5. R2's ETag of a single-part upload is the MD5 of its bytes. A
 * Storage file uploaded in one part carries its MD5 as its eTag, so those are
 * compared directly; one uploaded in parts carries `<md5 of part md5s>-<n>`,
 * which says nothing about the bytes, so its source is read and hashed once
 * (streamed, never held in memory) and the result kept in `_manifest/verify.json`
 * (`<bucket>/<path>` → `<size>:<version>|<md5>`), so a later check only hashes
 * new or changed files. Answers counts per bucket only: paths can carry client
 * ids and the workflow log is public.
 */
import { r2GetText, r2List, r2Put, type R2Config } from "@/lib/r2.server";
import { fileKey, fileStamp, listAllFiles, type StoredFile } from "@/lib/storage-mirror.server";

export const VERIFY_KEY = "_manifest/verify.json";

/** A Storage eTag that is a plain MD5 (single-part upload), else null. */
export function plainMd5(version: string): string | null {
  const e = version.replace(/"/g, "").trim().toLowerCase();
  return /^[0-9a-f]{32}$/.test(e) ? e : null;
}

export type BucketCheck = {
  bucket: string;
  files: number;
  bytes: number;
  copies: number;
  copyBytes: number;
  missing: number;
  sizeMismatch: number;
  checksumMatched: number;
  checksumMismatched: number;
  toHash: number;
  /** copies whose source file is gone (the mirror never deletes); not a failure */
  extra: number;
};

export type VerifyResult = {
  ok: boolean;
  buckets: BucketCheck[];
  hashed: number;
  hashedBytes: number;
  remainingToHash: number;
  errors: string[];
};

type StorageApi = Parameters<typeof listAllFiles>[0];

export async function verifyBatch(deps: {
  cfg: R2Config;
  storage: StorageApi;
  supabaseUrl: string;
  serviceKey: string;
  md5Stream: (body: ReadableStream<Uint8Array>) => Promise<string>;
  budgetMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<VerifyResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const budgetMs = deps.budgetMs ?? 60_000;
  const f = deps.fetchImpl ?? fetch;

  const files = await listAllFiles(deps.storage);
  const copies = new Map((await r2List(deps.cfg, "storage/", f)).map((o) => [o.key, o]));
  const raw = await r2GetText(deps.cfg, VERIFY_KEY, f);
  const verified: Record<string, string> = raw ? JSON.parse(raw) : {};

  const byBucket = new Map<string, BucketCheck>();
  const bucket = (b: string) => {
    let c = byBucket.get(b);
    if (!c) {
      c = { bucket: b, files: 0, bytes: 0, copies: 0, copyBytes: 0, missing: 0, sizeMismatch: 0, checksumMatched: 0, checksumMismatched: 0, toHash: 0, extra: 0 };
      byBucket.set(b, c);
    }
    return c;
  };
  const compare = (c: BucketCheck, a: string, b: string) => {
    if (a.toLowerCase() === b.toLowerCase()) c.checksumMatched++;
    else c.checksumMismatched++;
  };

  const sourceKeys = new Set<string>();
  const toHash: Array<{ file: StoredFile; etag: string }> = [];
  for (const file of files) {
    const c = bucket(file.bucket);
    const key = `storage/${file.bucket}/${file.path}`;
    sourceKeys.add(key);
    c.files++;
    c.bytes += file.size;
    const copy = copies.get(key);
    if (!copy) {
      c.missing++;
      continue;
    }
    c.copies++;
    c.copyBytes += copy.size;
    if (copy.size !== file.size) {
      c.sizeMismatch++;
      continue;
    }
    const md5 = plainMd5(file.version);
    if (md5) {
      compare(c, md5, copy.etag);
      continue;
    }
    const seen = verified[fileKey(file)];
    const stamp = fileStamp(file) + "|";
    if (seen?.startsWith(stamp)) compare(c, seen.slice(stamp.length), copy.etag);
    else {
      c.toHash++;
      toHash.push({ file, etag: copy.etag });
    }
  }
  for (const [key, copy] of copies) {
    if (sourceKeys.has(key)) continue;
    const b = key.split("/")[1];
    if (b) bucket(b).extra++;
    void copy;
  }

  const result: VerifyResult = { ok: false, buckets: [], hashed: 0, hashedBytes: 0, remainingToHash: toHash.length, errors: [] };
  toHash.sort((a, b) => a.file.size - b.file.size);
  for (const { file, etag } of toHash) {
    if (now() - started > budgetMs) break;
    const c = bucket(file.bucket);
    try {
      const src = await f(
        `${deps.supabaseUrl.replace(/\/$/, "")}/storage/v1/object/authenticated/${encodeURIComponent(file.bucket)}/${file.path
          .split("/")
          .map(encodeURIComponent)
          .join("/")}`,
        { headers: { Authorization: `Bearer ${deps.serviceKey}`, apikey: deps.serviceKey } },
      );
      if (!src.ok || !src.body) throw new Error(`read ${src.status}`);
      const md5 = await deps.md5Stream(src.body);
      verified[fileKey(file)] = `${fileStamp(file)}|${md5}`;
      await r2Put(deps.cfg, VERIFY_KEY, JSON.stringify(verified), { contentType: "application/json", fetchImpl: f });
      c.toHash--;
      compare(c, md5, etag);
      result.hashed++;
      result.hashedBytes += file.size;
      result.remainingToHash--;
    } catch (err) {
      if (result.errors.length < 5)
        result.errors.push(`${file.bucket}: ${String((err as Error)?.message ?? err).slice(0, 160)}`);
    }
  }

  result.buckets = [...byBucket.values()].sort((a, b) => b.bytes - a.bytes);
  result.ok = result.buckets.every(
    (c) => c.missing === 0 && c.sizeMismatch === 0 && c.checksumMismatched === 0 && c.toHash === 0,
  );
  return result;
}

/** MD5 of a stream on Workers (`crypto.DigestStream`), without holding it in memory. */
export async function workerMd5(body: ReadableStream<Uint8Array>): Promise<string> {
  const DigestStream = (crypto as unknown as { DigestStream?: new (alg: string) => WritableStream<Uint8Array> & { digest: Promise<ArrayBuffer> } }).DigestStream;
  if (!DigestStream) throw new Error("no DigestStream (Workers only)");
  const ds = new DigestStream("MD5");
  await body.pipeTo(ds);
  return Array.from(new Uint8Array(await ds.digest), (x) => x.toString(16).padStart(2, "0")).join("");
}
