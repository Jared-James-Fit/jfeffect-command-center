import { isPovRequest, resolvePovClientId, resolvePovUserId, type PovArgs } from "@/lib/client-pov.server";

/**
 * Session identity, or — in coach "View as client" — the viewed client's
 * user id. POV reads/writes go through the service client because some
 * nutrition tables are owner-only under RLS; the target check has
 * confirmed the caller is an admin or that client's coach.
 */
export async function nutritionAccount(context: { supabase: any; userId: string }, pov: PovArgs) {
  const { supabase, userId } = context;
  if (!isPovRequest(userId, pov)) return { supabase, userId };
  let uid: string;
  if (pov.viewAsClientId) {
    const clientId = await resolvePovClientId(supabase, userId, pov);
    const { data: client, error } = await supabase.from("clients").select("user_id").eq("id", clientId).maybeSingle();
    if (error || !client?.user_id || (pov.viewAsUserId && pov.viewAsUserId !== client.user_id)) {
      throw new Error("This athlete's nutrition data is unavailable.");
    }
    uid = client.user_id;
  } else {
    uid = await resolvePovUserId(supabase, userId, pov);
  }
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return { supabase: supabaseAdmin as any, userId: uid };
}
