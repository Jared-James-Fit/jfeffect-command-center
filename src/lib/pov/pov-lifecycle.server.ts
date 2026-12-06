import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

/** Mirrors account_lifecycle_status() for the login already authorized by requirePovTarget. */
export async function readTargetLifecycleStatus(db: SupabaseClient<Database>, userId: string) {
  const [deletion, account] = await Promise.all([
    db.from("account_deletions").select("id, requested_at, purge_after, source")
      .eq("user_id", userId).eq("status", "pending").limit(1).maybeSingle(),
    db.from("clients").select("id, status, deactivation_source, deactivated_at, deactivate_at, service_tier, assigned_coach_id")
      .eq("user_id", userId).or("status.eq.Deactivated,deactivate_at.not.is.null")
      .order("created_at").limit(1).maybeSingle(),
  ]);
  if (deletion.error) throw new Error(deletion.error.message);
  if (account.error) throw new Error(account.error.message);
  const client = account.data;
  const coach = client?.assigned_coach_id
    ? await db.from("coaches").select("full_name").eq("id", client.assigned_coach_id).maybeSingle()
    : null;
  if (coach?.error) throw new Error(coach.error.message);
  return {
    deletion: deletion.data,
    deactivation: client ? {
      client_id: client.id,
      state: client.status === "Deactivated" ? "deactivated" : "scheduled",
      source: client.deactivation_source ?? "staff",
      since: client.deactivated_at,
      at: client.deactivate_at,
      tier: client.service_tier,
      coach: coach?.data?.full_name?.split(" ")[0] ?? null,
    } : null,
  };
}
