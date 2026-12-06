import type { SupabaseClient } from "@supabase/supabase-js";
import { digitalPaidAllowedFor } from "@/lib/native-purchases.server";

export const DRAFT_UNAVAILABLE = "Meal plan drafting is unavailable here. You can use your calorie and macro targets in Nutrition.";

/** Check self-serve nutrition automation against the current account, grant, and request platform. */
export async function eligiblePlanningMember(db: SupabaseClient<any, any, any>, userId: string) {
  if (!(await digitalPaidAllowedFor(userId))) return null;
  const [client, premium, access] = await Promise.all([
    db.from("clients").select("id, service_tier, archived, date_of_birth").eq("user_id", userId).maybeSingle(),
    db.rpc("premium_active", { _user_id: userId }),
    db.rpc("member_can_consume", { _user_id: userId }),
  ]);
  const error = client.error ?? premium.error ?? access.error;
  if (error) throw new Error("Couldn't check your nutrition access. Please try again.");
  const athlete = client.data;
  if (!athlete || athlete.service_tier !== "self_serve" || athlete.archived || premium.data !== true || access.data !== true) return null;
  return { id: athlete.id as string, date_of_birth: (athlete.date_of_birth ?? null) as string | null };
}
