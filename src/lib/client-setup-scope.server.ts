import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
type Context = { supabase: SupabaseClient<Database>; userId: string };
export type ClientSetupScope = { admin: true; coachId: null } | { admin: false; coachId: string };
const denied = () => new Error("Only the assigned coach or administrator can manage this account.");
export async function clientSetupScope(ctx: Context): Promise<ClientSetupScope> {
  const { data: roles, error } = await ctx.supabase.from("user_roles").select("role").eq("user_id", ctx.userId);
  if (error) throw denied();
  const admin = roles?.some(r => r.role === "admin");
  if (admin) {
    const verified = await ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: "admin" });
    if (!verified.error && verified.data) return { admin: true, coachId: null };
    throw denied();
  }
  if (!roles?.some(r => r.role === "coach")) throw denied();
  const [verified, coach] = await Promise.all([
    ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: "coach" }),
    ctx.supabase.from("coaches").select("id").eq("user_id", ctx.userId).eq("archived", false).eq("status", "Active").maybeSingle(),
  ]);
  if (verified.error || !verified.data || coach.error || !coach.data?.id) throw denied();
  return { admin: false, coachId: coach.data.id };
}
export async function requireOwnClientSetup(ctx: Context, clientId: string, expectedCoachId: string) {
  const scope = await clientSetupScope(ctx);
  if (scope.admin || scope.coachId !== expectedCoachId) throw denied();
  const { data, error } = await ctx.supabase.from("clients").select("id,assigned_coach_id,archived,status,service_tier,prepared_member_id")
    .eq("id", clientId).eq("assigned_coach_id", expectedCoachId).eq("archived", false).eq("service_tier", "coaching").maybeSingle();
  if (error || !data || data.prepared_member_id || ["Archived","Deleted","Deactivated","Inactive","Suspended","Cancelled","Lead","Member","Paused"].includes(data.status ?? "")) throw denied();
  return data;
}
