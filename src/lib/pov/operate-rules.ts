/**
 * Operate as (docs/COACHING_PLATFORM_BUILD.md): the platform admin uses any
 * account through a session minted for it. Pure rules shared by the server
 * guard, the bar and the tests.
 */
export type OperateKind = "client" | "member" | "coach" | "team_owner" | "finance";
export type OperateMode = "view" | "edit";

/** The server functions Operate as itself uses (allowed in view mode). */
export const OPERATE_OWN_FNS = new Set(["startOperateAsFn", "getOperateStateFn", "setOperateModeFn", "touchOperateFn", "endOperateAsFn"]);

/**
 * What a real account's owner decides alone: never done while the admin
 * operates as them, even with edits on (legal and agreements, consent,
 * deletion or deactivation, two-step and devices, money, sign-in details).
 * Test accounts: allowed (they're the admin's own).
 */
const OWNER_ONLY = /(legal|agreement|sign(ed)?Coaching|consent|delet|deactivat|twoStep|two_step|passkey|trust(ed)?Device|mfa|checkout|planChange|switchPlan|startPlan|billingPortal|payment|autoPay|password|changeEmail|updateEmail|recordPayment|purchase)/i;

export function ownerOnlyFn(name: string | null | undefined): boolean {
  return !!name && OWNER_ONLY.test(name);
}

/**
 * Why a server call is refused under Operate as (null = it may go). `read` is
 * a GET or a read by name. View mode allows reads and Operate as's own calls;
 * edit mode allows writes except, on a real account, the owner's own decisions.
 */
export function operateRefusal(name: string | null | undefined, s: { mode: OperateMode; synthetic: boolean; read: boolean }): string | null {
  if (name && OPERATE_OWN_FNS.has(name)) return null;
  if (!s.synthetic && ownerOnlyFn(name)) return "That's the account owner's own decision; it can't be made while operating as them.";
  if (s.read) return null;
  if (s.mode !== "edit") return "View only. Switch on edits in the bar at the top to change anything in this account.";
  return null;
}

/** Where the operated account starts: a coach's workspace, or the client app. */
export function operateHome(kind: OperateKind | null | undefined): string {
  return kind === "coach" || kind === "team_owner" || kind === "finance" ? "/admin" : "/portal";
}

/** What's kept on the device while operating: the admin's own session (to return to) and the visit. */
export type OperateStash = { adminUserId: string; access_token: string; refresh_token: string };
export type OperateMarker = { povId: string; targetUserId: string; targetName: string | null; kind: OperateKind; synthetic: boolean; returnTo: string; startedAt: string };

export const OPERATE_STASH_KEY = "jf.operate.admin";
export const OPERATE_MARKER_KEY = "jf.operate";

export function readJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** Is a stored stash usable (all fields, never the target's own id)? */
export function stashUsable(stash: OperateStash | null, marker: OperateMarker | null): stash is OperateStash {
  return !!stash && !!stash.adminUserId && !!stash.access_token && !!stash.refresh_token && (!marker || marker.targetUserId !== stash.adminUserId);
}

/** The bar's words for a session. */
export function operateBarWords(m: Pick<OperateMarker, "targetName" | "kind">, mode: OperateMode): string {
  const who = m.targetName?.trim() || "this account";
  return `Operating as ${who} · ${mode === "edit" ? "Editing" : "View only"}`;
}
