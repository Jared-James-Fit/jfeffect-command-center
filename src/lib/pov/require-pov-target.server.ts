import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import type { PovTarget } from "./pov-target";
import { POV_UNAVAILABLE } from "./pov-rules";

type Context = { supabase: SupabaseClient<Database>; userId: string; claims: { session_id?: unknown } };

/** Fixed target reads only. Match the active account view to the caller's actual login and current staff permissions. */
export async function requirePovTarget({ supabase, userId, claims }: Context, pov: PovTarget) {
  const denied = () => new Error(`${POV_UNAVAILABLE} Reopen it from the client profile.`);
  if (!claims || typeof claims.session_id !== "string" || !claims.session_id) throw denied();
  // The session ledger is admin-readable only. Staff authorization below always runs as the caller.
  const { supabaseAdmin: ledger } = await import("@/integrations/supabase/client.server");
  const now = new Date().toISOString();
  const [session, client, admin] = await Promise.all([
    ledger.from("admin_pov_sessions").select("id")
      .eq("id", pov.sessionId).eq("auth_session_id", claims.session_id).eq("staff_user_id", userId)
      .eq("client_id", pov.clientId).eq("target_user_id", pov.userId).is("ended_at", null)
      .gt("expires_at", now).gt("max_until", now).maybeSingle(),
    supabase.from("clients").select("id, user_id, service_tier, status")
      .eq("id", pov.clientId).eq("user_id", pov.userId).maybeSingle(),
    supabase.rpc("has_role", { _user_id: userId, _role: "admin" }),
  ]);
  if (session.error || client.error || admin.error || !session.data || !client.data?.user_id) throw denied();
  if (!admin.data) {
    const [coach, assigned] = await Promise.all([
      supabase.rpc("has_role", { _user_id: userId, _role: "coach" }),
      supabase.rpc("coached_client_ids", {}),
    ]);
    if (coach.error || assigned.error || !coach.data || !assigned.data?.includes(client.data.id)) throw denied();
  }
  const tier = client.data.service_tier;
  if (tier !== "coaching" && tier !== "self_serve") throw denied();
  return { clientId: client.data.id, userId: client.data.user_id, tier: tier as "coaching" | "self_serve", status: client.data.status };
}
