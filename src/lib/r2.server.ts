/**
 * Cloudflare R2 through its S3-compatible API (AWS Signature V4, WebCrypto only,
 * so it runs on Workers and in Node). Used for the backup bucket
 * (docs/migration/phase-2-plan.md): a mirror of every Storage file, kept outside
 * the database project. Server only.
 *
 * Secrets: R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY (an R2 API token limited to
 * the bucket). Bucket: R2_BACKUP_BUCKET, default `jfeffect-backups`.
 */

export const R2_ACCOUNT_ID = "e10958b17e19c8651d2257cab987c666";
export const R2_DEFAULT_BUCKET = "jfeffect-backups";
export const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export type R2Config = {
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  endpoint: string;
  region: string;
};

export function r2Config(env: Record<string, string | undefined> = process.env): R2Config | null {
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
  if (!accessKeyId || !secretAccessKey) return null;
  return {
    accessKeyId,
    secretAccessKey,
    bucket: env.R2_BACKUP_BUCKET?.trim() || R2_DEFAULT_BUCKET,
    endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    region: "auto",
  };
}

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) =>
  Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

async function sha256Hex(s: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

async function hmac(key: ArrayBuffer | Uint8Array<ArrayBuffer>, msg: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return crypto.subtle.sign("HMAC", k, enc.encode(msg));
}

/** RFC 3986 encoding as S3 wants it; `/` kept in object keys. */
export function s3Encode(s: string, keepSlash = false): string {
  return Array.from(enc.encode(s), (b) => {
    const c = String.fromCharCode(b);
    if (/[A-Za-z0-9\-._~]/.test(c) || (keepSlash && c === "/")) return c;
    return "%" + b.toString(16).toUpperCase().padStart(2, "0");
  }).join("");
}

/**
 * Signs one request (header auth). `path` is already encoded; `query` is the raw
 * key/values. Returns the headers to send, `host` excluded (fetch sets it).
 */
export async function signV4(req: {
  method: string;
  host: string;
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  payloadHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service?: string;
  amzDate: string; // YYYYMMDDTHHMMSSZ
}): Promise<Record<string, string>> {
  const service = req.service ?? "s3";
  const date = req.amzDate.slice(0, 8);
  const all: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(req.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()]),
    ),
    host: req.host,
    "x-amz-content-sha256": req.payloadHash,
    "x-amz-date": req.amzDate,
  };
  const names = Object.keys(all).sort();
  const canonicalHeaders = names.map((n) => `${n}:${all[n]}\n`).join("");
  const signedHeaders = names.join(";");
  const canonicalQuery = Object.entries(req.query ?? {})
    .map(([k, v]) => [s3Encode(k), s3Encode(v)])
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const canonical = [
    req.method,
    req.path,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    req.payloadHash,
  ].join("\n");
  const scope = `${date}/${req.region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", req.amzDate, scope, await sha256Hex(canonical)].join("\n");
  let key = await hmac(enc.encode(`AWS4${req.secretAccessKey}`), date);
  key = await hmac(key, req.region);
  key = await hmac(key, service);
  key = await hmac(key, "aws4_request");
  const signature = hex(await hmac(key, toSign));
  const out: Record<string, string> = { ...all };
  delete out.host;
  out.authorization = `AWS4-HMAC-SHA256 Credential=${req.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return out;
}

const amzNow = () =>
  new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

async function r2Fetch(
  cfg: R2Config,
  method: string,
  key: string,
  opts: {
    body?: BodyInit | null;
    headers?: Record<string, string>;
    query?: Record<string, string>;
    payloadHash?: string;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<Response> {
  const url = new URL(cfg.endpoint);
  // an empty key is the bucket itself (a listing)
  const path = key ? `/${s3Encode(cfg.bucket)}/${s3Encode(key, true)}` : `/${s3Encode(cfg.bucket)}`;
  const headers = await signV4({
    method,
    host: url.host,
    path,
    query: opts.query,
    headers: opts.headers,
    payloadHash: opts.payloadHash ?? (opts.body == null ? EMPTY_SHA256 : UNSIGNED_PAYLOAD),
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    region: cfg.region,
    amzDate: amzNow(),
  });
  const qs = opts.query ? "?" + new URLSearchParams(opts.query).toString() : "";
  const init: RequestInit & { duplex?: "half" } = { method, headers, body: opts.body ?? undefined };
  if (opts.body instanceof ReadableStream) init.duplex = "half";
  return (opts.fetchImpl ?? fetch)(`${cfg.endpoint}${path}${qs}`, init);
}

/** Stores one object. A stream needs its exact length. */
export async function r2Put(
  cfg: R2Config,
  key: string,
  body: ReadableStream | ArrayBuffer | Uint8Array | string,
  opts: { contentType?: string; contentLength?: number; fetchImpl?: typeof fetch } = {},
): Promise<void> {
  const headers: Record<string, string> = {
    "content-type": opts.contentType || "application/octet-stream",
  };
  if (opts.contentLength != null) headers["content-length"] = String(opts.contentLength);
  const res = await r2Fetch(cfg, "PUT", key, {
    body: body as BodyInit,
    headers,
    fetchImpl: opts.fetchImpl,
  });
  if (!res.ok)
    throw new Error(`R2 PUT ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
}

/** Reads one object as text, or null when it doesn't exist. */
export async function r2GetText(
  cfg: R2Config,
  key: string,
  fetchImpl?: typeof fetch,
): Promise<string | null> {
  const res = await r2Fetch(cfg, "GET", key, { fetchImpl });
  if (res.status === 404) return null;
  if (!res.ok)
    throw new Error(`R2 GET ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
  return res.text();
}

export type R2Object = { key: string; size: number; etag: string };

const xmlText = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");

/** One ListObjectsV2 page's objects and continuation (S3 XML; no DOMParser on Workers). */
export function parseListPage(xml: string): { objects: R2Object[]; next: string | null } {
  const objects: R2Object[] = [];
  for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const tag = (t: string) => m[1].match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`))?.[1] ?? "";
    objects.push({
      key: xmlText(tag("Key")),
      size: Number(tag("Size")),
      etag: xmlText(tag("ETag")).replace(/"/g, ""),
    });
  }
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const next = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1];
  return { objects, next: truncated && next ? xmlText(next) : null };
}

/** Every object under a prefix, with its size and ETag (the MD5 of a single-part upload). */
export async function r2List(
  cfg: R2Config,
  prefix: string,
  fetchImpl?: typeof fetch,
): Promise<R2Object[]> {
  const out: R2Object[] = [];
  let token: string | null = null;
  do {
    const query: Record<string, string> = { "list-type": "2", prefix, "max-keys": "1000" };
    if (token) query["continuation-token"] = token;
    const res = await r2Fetch(cfg, "GET", "", { query, fetchImpl });
    if (!res.ok)
      throw new Error(`R2 LIST ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
    const page = parseListPage(await res.text());
    out.push(...page.objects);
    token = page.next;
  } while (token);
  return out;
}

/**
 * A query-string-signed URL (SigV4 presign): lets a caller fetch one object for
 * `expiresSeconds` without holding the R2 keys. `path` is already encoded.
 */
export async function presignV4(req: {
  method: string;
  host: string;
  path: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  amzDate: string; // YYYYMMDDTHHMMSSZ
  expiresSeconds: number;
  service?: string;
}): Promise<string> {
  const service = req.service ?? "s3";
  const date = req.amzDate.slice(0, 8);
  const scope = `${date}/${req.region}/${service}/aws4_request`;
  const params: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${req.accessKeyId}/${scope}`,
    "X-Amz-Date": req.amzDate,
    "X-Amz-Expires": String(req.expiresSeconds),
    "X-Amz-SignedHeaders": "host",
  };
  const canonicalQuery = Object.entries(params)
    .map(([k, v]) => [s3Encode(k), s3Encode(v)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const canonical = [
    req.method,
    req.path,
    canonicalQuery,
    `host:${req.host}\n`,
    "host",
    UNSIGNED_PAYLOAD,
  ].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", req.amzDate, scope, await sha256Hex(canonical)].join("\n");
  let key = await hmac(enc.encode(`AWS4${req.secretAccessKey}`), date);
  key = await hmac(key, req.region);
  key = await hmac(key, service);
  key = await hmac(key, "aws4_request");
  const signature = hex(await hmac(key, toSign));
  return `https://${req.host}${req.path}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/** A short-lived GET URL for one object in the backup bucket. */
export function r2PresignGet(
  cfg: R2Config,
  key: string,
  expiresSeconds: number,
  amzDate = amzNow(),
): Promise<string> {
  const url = new URL(cfg.endpoint);
  return presignV4({
    method: "GET",
    host: url.host,
    path: `/${s3Encode(cfg.bucket)}/${s3Encode(key, true)}`,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    region: cfg.region,
    amzDate,
    expiresSeconds,
  });
}

/** A short-lived PUT URL for one object in the backup bucket (body unsigned, so any size the client streams). */
export function r2PresignPut(
  cfg: R2Config,
  key: string,
  expiresSeconds: number,
  amzDate = amzNow(),
): Promise<string> {
  const url = new URL(cfg.endpoint);
  return presignV4({
    method: "PUT",
    host: url.host,
    path: `/${s3Encode(cfg.bucket)}/${s3Encode(key, true)}`,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    region: cfg.region,
    amzDate,
    expiresSeconds,
  });
}
