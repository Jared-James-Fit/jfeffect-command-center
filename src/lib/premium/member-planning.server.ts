import type { SupabaseClient } from "@supabase/supabase-js";
import { digitalPaidAllowedFor } from "@/lib/native-purchases.server";

export const DRAFT_UNAVAILABLE = "Meal plan drafting is unavailable here. You can use your calorie and macro targets in Nutrition.";

/** Check self-serve planning access against the current account, grant, and request platform. */
export async function eligiblePlanningMember(db: SupabaseClient<any, any, any>, userId: string) {
  if (!(await digitalPaidAllowedFor(userId))) return null;
  const [client, premium, access] = await Promise.all([
    db.from("clients").select("id, service_tier, archived, date_of_birth").eq("user_id", userId).maybeSingle(),
    db.rpc("premium_active", { _user_id: userId }),
    db.rpc("member_can_consume", { _user_id: userId }),
  ]);
  const error = client.error ?? premium.error ?? access.error;
  if (error) throw new Error("Couldn't check your planning access. Please try again.");
  const athlete = client.data;
  if (!athlete || athlete.service_tier !== "self_serve" || athlete.archived || premium.data !== true || access.data !== true) return null;
  return { id: athlete.id as string, date_of_birth: (athlete.date_of_birth ?? null) as string | null };
}

/** A coach may manage a coached athlete's roadmap. A self-serve athlete needs their own planning grant. */
export async function canUseAthleteRoadmap(db: SupabaseClient<any, any, any>, client: { id: string; user_id: string | null; service_tier: string | null }) {
  if (client.service_tier === "coaching") return true;
  if (client.service_tier !== "self_serve" || !client.user_id) return false;
  return (await eligiblePlanningMember(db, client.user_id))?.id === client.id;
}

export async function readRoadmapClient(sb: any, clientId: string) {
  const { data: client, error } = await sb.from("clients").select("id, user_id, service_tier, archived, status").eq("id", clientId).maybeSingle();
  if (error) throw new Error("Couldn't check roadmap access.");
  if (!client || !(await canUseAthleteRoadmap(sb, client))) return null;
  return client;
}
