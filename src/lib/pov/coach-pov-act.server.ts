import { createClient } from "@supabase/supabase-js";
import { allowedCoachPovWrite, coachPovWriteHeaders, COACH_POV_UUID, type CoachPovWriteMethod } from "./coach-pov-transport";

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
