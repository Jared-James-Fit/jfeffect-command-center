import { createClient } from "@supabase/supabase-js";
import { allowedCoachPovStorage, allowedCoachPovWrite, coachPovStorageHeaders, coachPovWriteHeaders, COACH_POV_UPLOAD_MAX, COACH_POV_UUID, type CoachPovWriteMethod } from "./coach-pov-transport";
import { base64ToBytes, bytesToBase64 } from "./base64";

/**
 * Coach POV edit mode, server half (Dec 2026). The admin acts as THEMSELVES inside a coach's
 * workspace: their own sign-in, their own RLS and server rules, never the coach's identity or
 * a service role. What this adds is only the check that it happens inside a live coach view
 * with Edit on, confirmed by the database for this admin's own grant on every call.
 */
export type CoachPovEditGrant = { id: string; coachId: string; coachUserId: string; editUntil: string };

function actorClient(authorization: string) {
  return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** The admin's own coach grant with Edit on right now, or null (finance views never edit). */
export async function coachPovEditGrant(authorization: string | null | undefined, grantId: string | null | undefined, now = Date.now()): Promise<CoachPovEditGrant | null> {
  if (!authorization?.startsWith("Bearer ") || !grantId || !COACH_POV_UUID.test(grantId)) return null;
  try {
    const { data, error } = await actorClient(authorization).rpc("coach_pov_check" as any, { _session: grantId } as any);
    const g = data as any;
    if (error || !g || g.id !== grantId) return null;
    if ((g.targetRole ?? "coach") !== "coach" || g.mode !== "edit") return null;
    if (!(Date.parse(g.expiresAt) > now) || !(Date.parse(g.editUntil ?? "") > now)) return null;
    return { id: g.id, coachId: g.coachId, coachUserId: g.coachUserId, editUntil: g.editUntil };
  } catch {
    return null;
  }
}

export type CoachPovWriteRequest = { path: string; method: CoachPovWriteMethod; headers: Record<string, string>; body?: string };
export type CoachPovWriteResponse = { status: number; headers: Record<string, string>; body: string | null };

/**
 * Sends one change to the database as the admin (their token, no coach scope header), so the
 * database decides it exactly as it would in the admin's own workspace. Never follows a redirect.
 */
export async function forwardCoachPovWrite(authorization: string, request: CoachPovWriteRequest, send: typeof fetch = fetch): Promise<CoachPovWriteResponse> {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!base || !key || !allowedCoachPovWrite(request.path, request.method)) throw new Error("That change can't be made from the coach view.");
  const headers = new Headers(coachPovWriteHeaders(new Headers(request.headers)));
  headers.set("authorization", authorization);
  headers.set("apikey", key);
  headers.set("accept-profile", "public");
  headers.set("content-profile", "public");
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await send(new URL(request.path, base), {
    method: request.method, headers, body: request.body ?? (request.method === "DELETE" ? undefined : "{}"),
    cache: "no-store", redirect: "manual",
  });
  if (response.status >= 300 && response.status < 400) throw new Error("That change can't be made from the coach view.");
  const out: Record<string, string> = { "cache-control": "private, no-store" };
  for (const h of ["content-type", "content-range", "range-unit", "preference-applied", "location"]) {
    const value = response.headers.get(h);
    if (value) out[h] = value;
  }
  return { status: response.status, headers: out, body: response.status === 204 ? null : await response.text() };
}

export type CoachPovStorageRequest = { path: string; method: "GET" | "HEAD" | "POST" | "PUT" | "DELETE"; headers: Record<string, string>; bodyBase64?: string };
export type CoachPovStorageResponse = { status: number; headers: Record<string, string>; bodyBase64: string | null };

/** One file-storage request (an upload, a signed link, a download, a removal), sent as the admin. */
export async function forwardCoachPovStorage(authorization: string, request: CoachPovStorageRequest, send: typeof fetch = fetch): Promise<CoachPovStorageResponse> {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!base || !key || !allowedCoachPovStorage(request.path, request.method)) throw new Error("That file can't be reached from the coach view.");
  const body = request.bodyBase64 !== undefined && request.method !== "GET" && request.method !== "HEAD" ? base64ToBytes(request.bodyBase64) : undefined;
  if (body && body.byteLength > COACH_POV_UPLOAD_MAX) throw new Error("That file is too big to upload from the coach view (25 MB max).");
  const headers = new Headers(coachPovStorageHeaders(new Headers(request.headers)));
  headers.set("authorization", authorization);
  headers.set("apikey", key);
  const response = await send(new URL(request.path, base), { method: request.method, headers, body: body as BodyInit | undefined, cache: "no-store", redirect: "manual" });
  if (response.status >= 300 && response.status < 400 && response.status !== 304) throw new Error("That file can't be reached from the coach view.");
  const out: Record<string, string> = { "cache-control": "private, no-store" };
  for (const h of ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"]) {
    const value = response.headers.get(h);
    if (value) out[h] = value;
  }
  const empty = request.method === "HEAD" || [204, 205, 304].includes(response.status);
  return { status: response.status, headers: out, bodyBase64: empty ? null : bytesToBase64(new Uint8Array(await response.arrayBuffer())) };
}

/**
 * A one-time upload link for exactly one file, made as the admin (so storage applies the admin's
 * own rights and the bucket's size and type rules). Returns the path to PUT the file to.
 */
export async function signCoachPovUpload(authorization: string, target: { bucket: string; object: string; upsert: boolean }, send: typeof fetch = fetch): Promise<{ url: string }> {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  const path = `/storage/v1/object/upload/sign/${target.bucket}/${target.object}`;
  if (!base || !key || !allowedCoachPovStorage(path, "POST") || !/^[A-Za-z0-9._-]+$/.test(target.bucket)) throw new Error("That file can't be uploaded from the coach view.");
  const headers = new Headers({ authorization, apikey: key, "content-type": "application/json" });
  if (target.upsert) headers.set("x-upsert", "true");
  const response = await send(new URL(path, base), { method: "POST", headers, body: "{}", cache: "no-store", redirect: "manual" });
  const text = await response.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  if (!response.ok) throw new Error(String(data?.message ?? data?.error ?? "The upload couldn't be started.").slice(0, 300));
  const url = String(data?.url ?? "");
  if (!url.startsWith(`/object/upload/sign/${target.bucket}/`) || !url.includes("token=")) throw new Error("The upload couldn't be started.");
  return { url: `/storage/v1${url}` };
}
