import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { sessionConfirmedLive } from "@/lib/mfa-guard.server";
import { TWO_STEP_ENABLED } from "@/lib/mfa-rules";

type Context = {
  supabase: SupabaseClient<Database>;
  userId: string;
  claims: { sub?: unknown; session_id?: unknown; aal?: unknown };
};

/** Actor and target are deliberately separate. This is not an auth session or a token. */
export type CoachPovTarget = {
  actorUserId: string;
  actorSessionId: string;
  coachId: string;
  coachUserId: string;
  name: string;
};

const denied = () => new Error("Coach POV is unavailable for this account.");
const coachLoginRoles = new Set(["coach", "client"]);

/**
 * Resolve the exact live coach login from the team record. Call only with
 * verified requireSupabaseAuth context. Revalidate on entry and each scoped
 * request; never substitute the admin, look up an email, or create a login.
 *
 * This helper authorizes the target only. It does not grant a delegated
 * session, change RLS, or make unscoped admin queries safe in coach POV.
 */
export async function requireCoachPovTarget(
  ctx: Context,
  coachId: string,
): Promise<CoachPovTarget> {
  const { supabase, userId, claims } = ctx;
  if (!userId || claims?.sub !== userId ||
      typeof claims.session_id !== "string" || !claims.session_id || !coachId) throw denied();

  const [actorRole, verifiedRole, verifiedSession] = await Promise.all([
    supabase.from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle(),
    supabase.rpc("has_role", { _user_id: userId, _role: "admin" }),
    !TWO_STEP_ENABLED || claims.aal === "aal2" ? Promise.resolve(true) : sessionConfirmedLive(userId, claims.session_id),
  ]);
  if (actorRole.error || !actorRole.data || verifiedRole.error || verifiedRole.data !== true ||
      verifiedSession !== true) throw denied();

  const coach = await supabase.from("coaches")
    .select("id,user_id,full_name,status,archived")
    .eq("id", coachId).eq("status", "Active").eq("archived", false).maybeSingle();
  const target = coach.data;
  if (coach.error || !target?.user_id || target.user_id === userId) throw denied();

  const [roles, owner, activeMapping] = await Promise.all([
    supabase.from("user_roles").select("role").eq("user_id", target.user_id),
    supabase.rpc("is_business_owner", { _uid: target.user_id }),
    supabase.from("coaches").select("id").eq("user_id", target.user_id)
      .eq("status", "Active").eq("archived", false),
  ]);
  if (roles.error || owner.error || owner.data !== false || activeMapping.error ||
      activeMapping.data?.length !== 1 || activeMapping.data[0].id !== target.id) throw denied();
  const words = (roles.data ?? []).map((row) => String(row.role));
  if (!words.includes("coach") || words.some((word) => !coachLoginRoles.has(word))) throw denied();

  return {
    actorUserId: userId,
    actorSessionId: claims.session_id,
    coachId: target.id,
    coachUserId: target.user_id,
    name: target.full_name || "Coach",
  };
}
