import type { User } from "@supabase/supabase-js";
import type { CoachPovGrant } from "./coach-pov-session.functions";
import { COACH_POV_HEADER, COACH_POV_UUID } from "./coach-pov-transport";

const KEY = "jfeffect.coachPov";
export type StoredCoachPov = CoachPovGrant & { actorId: string };
export type CoachPovBoot = StoredCoachPov | { invalid: true };
let captured: CoachPovBoot | null | undefined;

/** Fixed for this document lifetime: exit/enter reload the app so late queries
 * can never switch to the administrator's connection or query cache. */
export function getCoachPovBoot(): CoachPovBoot | null {
  if (typeof window === "undefined") return null;
  if (captured !== undefined) return captured;
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw === null) return captured = null;
    let p: any;
    try { p = JSON.parse(raw); } catch { return captured = {invalid:true}; }
    if (p && ["id","coachId","coachUserId","actorId"].every(k=>typeof p[k]==="string" && COACH_POV_UUID.test(p[k]))
        && p.mode==="view" && (p.targetRole===undefined||p.targetRole==="coach"||p.targetRole==="finance") && typeof p.name==="string" && Number.isFinite(Date.parse(p.expiresAt))) {
      return captured = {...p,targetRole:p.targetRole??"coach"} as StoredCoachPov;
    }
    return captured = {invalid:true};
  } catch {
    return captured = null;
  }
}

export function isCoachPovGrant(boot: CoachPovBoot | null): boot is StoredCoachPov {
  return !!boot && !("invalid" in boot);
}

export function coachPovHeaders(): Record<string,string> {
  const boot=getCoachPovBoot();
  return boot ? {[COACH_POV_HEADER]:isCoachPovGrant(boot)?boot.id:"invalid"} : {};
}

/** UI capability only; the server revalidates the grant and edit expiry on every write. */
export function canEditCoachPov(grant: CoachPovGrant | null | undefined, now = Date.now()): boolean {
  return !!grant && grant.targetRole === "coach" && grant.mode === "edit"
    && Date.parse(grant.expiresAt) > now && Date.parse(grant.editUntil ?? "") > now;
}

/** Display identity only. This object is not an Auth user/session/token. */
export function coachPovUser(p: Pick<CoachPovGrant,"coachUserId"|"name"|"email">): User {
  return {id:p.coachUserId,aud:"authenticated",app_metadata:{},user_metadata:{full_name:p.name},created_at:"",...(p.email?{email:p.email}:{})};
}

export function enterCoachPov(grant: CoachPovGrant, actorId:string) {
  if (!COACH_POV_UUID.test(actorId) || getCoachPovBoot()) throw new Error("Exit the current account view first.");
  // Don't nest another POV. It must be explicitly closed first.
  if (sessionStorage.getItem("jfeffect.teamPreview") || sessionStorage.getItem("jfeffect.clientPov") ||
      localStorage.getItem("jfeffect.clientPov")) throw new Error("Exit the current account view first.");
  sessionStorage.setItem(KEY,JSON.stringify({...grant,actorId}));
  window.location.replace(grant.targetRole==="finance"?"/admin/finance":"/admin/community");
}

export async function exitCoachPov(next?: unknown) {
  const boot=getCoachPovBoot();
  // Close on the server when possible. The grant also expires and is tied to
  // the administrator's verified login. Even if offline, the local view ends.
  try {
    if(isCoachPovGrant(boot)) {
      const {endCoachPovFn}=await import("./coach-pov-session.functions");
      await Promise.race([
        endCoachPovFn({data:{sessionId:boot.id}}),
        new Promise(resolve=>setTimeout(resolve,1800)),
      ]);
    }
  } catch { /* expiry is the fallback */ }
  try { sessionStorage.removeItem(KEY); } finally {
    // Only an in-app admin path; anything else (a click event from signOut) goes to the Team list.
    window.location.replace(typeof next === "string" && /^\/admin\/[^/]/.test(next) ? next : "/admin/clients?kind=team");
  }
}
