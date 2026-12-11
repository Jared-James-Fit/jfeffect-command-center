import type { SupabaseClient } from "@supabase/supabase-js";
import { OWNER_PERSONAL, OWNER_STAFF } from "./linked-owner";

function verified<T>(result: { data: T; error: unknown }): T {
  if (result.error) throw new Error("Couldn’t verify this invitation. Please try again.");
  return result.data;
}

export async function blockInviter(
  { supabase: viewer, userId }: { supabase: SupabaseClient; userId: string },
  service: SupabaseClient,
  groupId: string,
) {
  const respond = async () => {
    const { data, error } = await viewer.rpc("crew_respond", { _group_id: groupId, _action: "block", _reason: null });
    if (error || data?.ok !== true) throw new Error(error?.message || "Couldn’t block this invitation.");
    return { ok: true };
  };

  // The signed-in recipient supplies only the conversation. Their own
  // membership is the authority for which person actually invited them.
  const invitation = verified(await viewer.from("chat_group_members").select("invited_by")
    .eq("group_id", groupId).eq("user_id", userId).eq("status", "invited").maybeSingle());
  if (invitation?.invited_by !== OWNER_PERSONAL || userId === OWNER_PERSONAL) return respond();

  const [kind, status] = await Promise.all([
    viewer.rpc("chat_kind", { _group_id: groupId }),
    viewer.rpc("chat_crew_status", { _group_id: groupId, _uid: userId }),
  ]);
  if (verified(kind) !== "crew") return respond();
  if (verified(status) !== "invited") {
    // A response lost after a successful block can be replayed safely.
    const existing = verified(await viewer.from("chat_user_blocks").select("blocked_user_id")
      .eq("user_id", userId).eq("blocked_user_id", invitation.invited_by).maybeSingle());
    return existing ? { ok: true } : respond();
  }

  const inviter = invitation.invited_by;
  const args = { _user_id: inviter };
  const [link, author, staff, coach, member] = await Promise.all([
    service.from("community_profiles").select("same_person_as").eq("user_id", OWNER_STAFF).maybeSingle(),
    service.rpc("community_author", args),
    service.rpc("community_is_staff", args),
    viewer.rpc("is_coach_or_admin", args),
    viewer.rpc("chat_community_ok", { _uid: inviter }),
  ]);
  if (verified(staff) !== false || verified(coach) !== false || verified(member) !== true ||
      verified(link)?.same_person_as !== inviter) return respond();
  const profile = verified(author);
  if (profile?.user_id !== inviter || profile.is_coach !== true) return respond();

  // Legacy crew_respond mistakes this member's public badge for a staff
  // login. The existing atomic helper records the block and silently closes
  // every outstanding invitation from them, including this one.
  const { error } = await service.rpc("chat_set_person_block", { _me: userId, _other: inviter, _on: true });
  if (error) throw new Error("Couldn’t block this invitation. Please try again.");
  return { ok: true };
}
