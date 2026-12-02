/**
 * Operate as: the platform admin uses any account as that person, with their
 * own permissions (docs/COACHING_PLATFORM_BUILD.md, "Operate as"). This module
 * is the one way in from any screen.
 */
import { supabase } from "@/integrations/supabase/client";
import { startOperateAsFn, endOperateAsFn } from "@/lib/pov/operate.functions";
import {
  OPERATE_MARKER_KEY,
  OPERATE_STASH_KEY,
  operateHome,
  readJson,
  stashUsable,
  type OperateKind,
  type OperateMarker,
  type OperateStash,
} from "@/lib/pov/operate-rules";

export type OperateTarget = { userId: string; name?: string | null; kind?: OperateKind | null };

export type OperateStartResult =
  | { status: "started" }
  | { status: "confirm" } // the admin's two-step is needed first
  | { status: "refused"; reason: string };

export function readOperateMarker(): OperateMarker | null {
  if (typeof window === "undefined") return null;
  return readJson<OperateMarker>(window.localStorage.getItem(OPERATE_MARKER_KEY));
}

function readStash(): OperateStash | null {
  if (typeof window === "undefined") return null;
  return readJson<OperateStash>(window.localStorage.getItem(OPERATE_STASH_KEY));
}

function clearOperate() {
  window.localStorage.removeItem(OPERATE_MARKER_KEY);
  window.localStorage.removeItem(OPERATE_STASH_KEY);
}

/** Start operating as this account; on success the app reloads signed in as them. */
export async function startOperateAs(target: OperateTarget, opts?: { reason?: string; returnTo?: string }): Promise<OperateStartResult> {
  const { data } = await supabase.auth.getSession();
  const mine = data.session;
  if (!mine) return { status: "refused", reason: "Sign in again first." };
  // already operating (switching accounts): the admin's own session is the stashed one
  const marker = readOperateMarker();
  const stash = readStash();
  const adminSession = marker && stashUsable(stash, marker) ? stash : { adminUserId: mine.user.id, access_token: mine.access_token, refresh_token: mine.refresh_token };
  if (marker) {
    await endOperateAsFn().catch(() => undefined);
    await supabase.auth.setSession({ access_token: adminSession.access_token, refresh_token: adminSession.refresh_token });
  }
  let r: any;
  try {
    r = await startOperateAsFn({ data: { targetUserId: target.userId, reason: opts?.reason } });
  } catch (e: any) {
    return { status: "refused", reason: e?.message ?? "Couldn't start." };
  }
  if (r.status === "confirm") return { status: "confirm" };
  if (r.status !== "started") return { status: "refused", reason: r.reason ?? "That account can't be operated as." };
  const { data: fresh } = await supabase.auth.getSession();
  const keep: OperateStash = fresh.session
    ? { adminUserId: fresh.session.user.id, access_token: fresh.session.access_token, refresh_token: fresh.session.refresh_token }
    : adminSession;
  window.localStorage.setItem(OPERATE_STASH_KEY, JSON.stringify(keep));
  const next: OperateMarker = {
    povId: r.povId,
    targetUserId: target.userId,
    targetName: target.name ?? null,
    kind: (r.kind ?? target.kind ?? "client") as OperateKind,
    synthetic: !!r.synthetic,
    returnTo: opts?.returnTo ?? `${window.location.pathname}${window.location.search}`,
    startedAt: new Date().toISOString(),
  };
  window.localStorage.setItem(OPERATE_MARKER_KEY, JSON.stringify(next));
  const { error } = await supabase.auth.setSession({ access_token: r.access_token, refresh_token: r.refresh_token });
  if (error) {
    clearOperate();
    await supabase.auth.setSession({ access_token: keep.access_token, refresh_token: keep.refresh_token });
    return { status: "refused", reason: error.message };
  }
  window.location.assign(operateHome(next.kind));
  return { status: "started" };
}

/** Back to the admin's own session (ending the operated one) and where the admin came from. */
export async function returnToAdmin(opts?: { ended?: boolean }) {
  const marker = readOperateMarker();
  const stash = readStash();
  if (!opts?.ended) await endOperateAsFn().catch(() => undefined);
  clearOperate();
  if (stashUsable(stash, marker)) {
    const { error } = await supabase.auth.setSession({ access_token: stash.access_token, refresh_token: stash.refresh_token });
    if (!error) {
      window.location.assign(marker?.returnTo || "/admin");
      return;
    }
  }
  await supabase.auth.signOut().catch(() => undefined);
  window.location.assign("/auth");
}
