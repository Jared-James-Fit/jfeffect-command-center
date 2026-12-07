import { supabaseAdmin } from "@/integrations/supabase/client.server";

const keyFor = (inviteId: string) => `team-invite-photo:${inviteId}`;

/** A staff draft has no profile yet. Only the storage path is kept here. */
export async function readDraftTeamPhotos(ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { data, error } = await supabaseAdmin
    .from("app_settings")
    .select("key,value")
    .in("key", ids.map(keyFor));
  if (error) throw error;
  return new Map(
    (data ?? []).flatMap((row) =>
      row.value ? [[row.key.slice(keyFor("").length), row.value] as const] : [],
    ),
  );
}

export async function saveDraftTeamPhoto(inviteId: string, path: string | null) {
  const key = keyFor(inviteId);
  const settings = supabaseAdmin.from("app_settings");
  const { error } = path
    ? await settings.upsert({ key, value: path }, { onConflict: "key" })
    : await settings.delete().eq("key", key);
  if (error) throw error;
}

/** Apply a prepared photo to its newly claimed login, keeping any photo already chosen by the person. */
export async function applyPreparedTeamPhoto(
  kind: "coach" | "staff",
  recordId: string,
  userId: string,
) {
  let path: string | null | undefined;
  if (kind === "coach") {
    const result = await supabaseAdmin
      .from("coaches")
      .select("profile_picture_url")
      .eq("id", recordId)
      .eq("user_id", userId)
      .maybeSingle();
    if (result.error) throw result.error;
    path = result.data?.profile_picture_url;
  } else {
    const claim = await supabaseAdmin
      .from("staff_invites")
      .select("id")
      .eq("id", recordId)
      .eq("redeemed_user_id", userId)
      .maybeSingle();
    if (claim.error) throw claim.error;
    if (!claim.data) return;
    path = (await readDraftTeamPhotos([recordId])).get(recordId);
  }
  if (path) {
    const { error } = await supabaseAdmin
      .from("profiles")
      .update({ avatar_url: path })
      .eq("id", userId)
      .is("avatar_url", null);
    if (error) throw error;
  }
}
