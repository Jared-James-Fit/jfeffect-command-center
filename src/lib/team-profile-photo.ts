import type { QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/** Account/team photo only. Never write private client headshots or Crew avatars here. */
export async function readOwnTeamProfilePhoto(userId: string) {
  const [profile, coach] = await Promise.all([
    supabase.from("profiles").select("avatar_url").eq("id", userId).single(),
    supabase.from("coaches").select("profile_picture_url").eq("user_id", userId).maybeSingle(),
  ]);
  if (profile.error) throw profile.error;
  if (coach.error) throw coach.error;
  return coach.data?.profile_picture_url ?? profile.data?.avatar_url ?? null;
}

/** Confirm the actual saved rows, including zero-row RLS failures, before showing success. */
export async function saveOwnTeamProfilePhoto(userId: string, path: string | null) {
  const { data: coach, error: lookupError } = await supabase
    .from("coaches").select("id").eq("user_id", userId).maybeSingle();
  if (lookupError) throw lookupError;
  const { data: profile, error: profileError } = await supabase
    .from("profiles").update({ avatar_url: path }).eq("id", userId)
    .select("avatar_url").single();
  if (profileError) throw profileError;
  if (!profile || profile.avatar_url !== path) throw new Error("Profile photo was not saved. Try again.");
  if (coach) {
    const { data, error } = await supabase.from("coaches")
      .update({ profile_picture_url: path }).eq("id", coach.id).eq("user_id", userId)
      .select("profile_picture_url").single();
    if (error) throw error;
    if (!data || data.profile_picture_url !== path) throw new Error("Coach photo was not saved. Try again.");
  }
}

/** Update the visible account photo now, then refresh other surfaces from the server. */
export function refreshOwnTeamPhoto(qc: QueryClient, userId: string, path: string | null) {
  qc.setQueryData(["account-profile-photo", userId], path);
  qc.setQueriesData<{ name: string; pic: string | null }>({ queryKey: ["app-shell-me", userId] },
    (old) => old ? { ...old, pic: path } : old);
  for (const key of ["account-profile-photo", "app-shell-me", "coaches", "coach", "team-access",
    "community-profile", "community-feed", "community-members", "direct-threads", "group-memberships", "group-messages"]) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}
