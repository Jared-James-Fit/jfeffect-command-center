import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { COACH_POV_HEADER, COACH_POV_UUID } from "./coach-pov-transport";
import { coachReadClient } from "./coach-pov-transport.server";

type ActorContext = {supabase:SupabaseClient<Database>;userId:string};
export type CoachReadGrant = {id:string;coachId:string;coachUserId:string;expiresAt:string};

/**
 * Opt-in for audited read-only handlers only, NOT an auth middleware or a
 * credential. The actual actor's claims are never changed. The returned db
 * requires the target scope proof on every fetch; do not use a service-role
 * client or the original claims to bypass it.
 */
export async function scopeCoachPovRead<T extends ActorContext>(
  actor:T, grantId:string|null, authorization:string|null,
  makeClient:typeof coachReadClient=coachReadClient,
):Promise<{context:T;grant:CoachReadGrant|null}> {
  if(grantId===null)return {context:actor,grant:null};
  const denied=()=>Error("Coach POV unavailable. Exit and reopen the coach account.");
  if(!COACH_POV_UUID.test(grantId)||!authorization?.startsWith("Bearer "))throw denied();
  const checked=await (actor.supabase as any).rpc("coach_pov_check",{_session:grantId});
  const grant=checked.data as CoachReadGrant|null;
  if(checked.error||!grant||grant.id!==grantId||
     !COACH_POV_UUID.test(grant.coachId)||!COACH_POV_UUID.test(grant.coachUserId)||
     grant.coachUserId===actor.userId||!Number.isFinite(Date.parse(grant.expiresAt))||Date.parse(grant.expiresAt)<=Date.now())throw denied();
  return {context:{...actor,supabase:makeClient(authorization,grantId),userId:grant.coachUserId},grant};
}

export async function coachPovReadContext<T extends ActorContext>(actor:T) {
  const {getRequest}=await import("@tanstack/react-start/server");
  const headers=getRequest()?.headers;
  return scopeCoachPovRead(actor,headers?.get(COACH_POV_HEADER)??null,headers?.get("authorization")??null);
}
