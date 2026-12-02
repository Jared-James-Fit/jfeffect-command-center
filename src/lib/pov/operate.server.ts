/**
 * Operate as, server side: mint a session for the target login (no
 * credentials: a one-time link the server verifies itself), put a real
 * account's sign-in stamps back, and answer "is this an Operate-as session"
 * for the guard. Server only.
 */
import { createClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

const db = () => supabaseAdmin as any;

/** The JWT's payload (already verified by the auth middleware; read only). */
export function jwtPayload(token: string | null | undefined): Record<string, any> | null {
  const raw = (token ?? "").replace(/^Bearer\s+/i, "");
  const part = raw.split(".")[1];
  if (!part) return null;
  try {
    return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
  } catch {
    return null;
  }
}

export async function mintSessionFor(povId: string, targetUserId: string, synthetic: boolean) {
  const { data: u, error: ue } = await db().auth.admin.getUserById(targetUserId);
  if (ue || !u?.user) throw new Error("That account couldn't be found.");
  const email = u.user.email;
  if (!email) throw new Error("That account has no email to sign in with.");
  // a test account's login may be switched off (the old virtual accounts): it's the admin's own, so switch it on
  if (synthetic && (u.user as any).banned_until && Date.parse((u.user as any).banned_until) > Date.now()) {
    const { error } = await db().auth.admin.updateUserById(targetUserId, { ban_duration: "none" });
    if (error) throw new Error(error.message);
  }
  const { data: stamps } = await db().rpc("_pov_auth_stamps", { _uid: targetUserId });
  const { data: link, error: le } = await db().auth.admin.generateLink({ type: "magiclink", email });
  if (le || !link?.properties?.hashed_token) throw new Error(le?.message ?? "Couldn't start the session.");
  const anon = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, storage: undefined },
  });
  const { data: verified, error: ve } = await anon.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: "magiclink" });
  if (ve || !verified?.session) throw new Error(ve?.message ?? "Couldn't start the session.");
  // a real account's record stays as it was: no "signed in" or "link sent" from the admin's visit
  if (!synthetic && stamps) {
    await db().rpc("_pov_restore_auth_stamps", {
      _uid: targetUserId,
      _recovery_sent_at: (stamps as any).recovery_sent_at ?? null,
      _last_sign_in_at: (stamps as any).last_sign_in_at ?? null,
    });
  }
  const minted = jwtPayload(verified.session.access_token)?.session_id as string | undefined;
  if (!minted) throw new Error("Couldn't start the session.");
  const { error: ae } = await db().rpc("admin_pov_operate_attach", { _pov: povId, _minted: minted });
  if (ae) throw new Error(ae.message);
  // staff with two-step set up: the admin's own two-step stands for this session
  await db().rpc("_pov_mark_two_step", { _session: minted, _uid: targetUserId });
  return { access_token: verified.session.access_token, refresh_token: verified.session.refresh_token };
}

export async function dropSession(minted: string | null | undefined) {
  if (minted) await db().rpc("_pov_drop_session", { _session: minted });
}

type Live = { mode: "view" | "edit"; synthetic: boolean; id: string } | null;
const cache = new Map<string, { at: number; live: Live }>();

/** The live Operate-as session a login session belongs to (cached 60 s; edits' end time read live). */
export async function operateSessionFor(authorization: string | null | undefined): Promise<Live> {
  const p = jwtPayload(authorization);
  const sid = p?.session_id as string | undefined;
  if (!sid || p?.role === "service_role") return null;
  const hit = cache.get(sid);
  if (hit && Date.now() - hit.at < 60_000) return hit.live;
  const { data } = await db()
    .from("admin_pov_sessions")
    .select("id, mode, edit_until, target_synthetic, ended_at, expires_at, max_until")
    .eq("kind", "operate")
    .eq("minted_session_id", sid)
    .is("ended_at", null)
    .maybeSingle();
  const now = Date.now();
  const live: Live = data && Date.parse(data.expires_at) > now && Date.parse(data.max_until) > now
    ? { id: data.id, synthetic: !!data.target_synthetic, mode: data.mode === "edit" && data.edit_until && Date.parse(data.edit_until) > now ? "edit" : "view" }
    : null;
  cache.set(sid, { at: now, live });
  return live;
}

export function forgetOperateCache(authorization: string | null | undefined) {
  const sid = jwtPayload(authorization)?.session_id as string | undefined;
  if (sid) cache.delete(sid);
}

export async function noteOperateRefusal(povId: string, name: string | null) {
  await db().from("admin_pov_events").insert({ session_id: povId, kind: "blocked", detail: { fn: name } });
}
