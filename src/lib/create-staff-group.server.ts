import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChatGroup, GroupPermissionMode } from "./group-chats";

type GroupDraft = {
  request_id?: string;
  name: string;
  description?: string | null;
  permission_mode: GroupPermissionMode;
  member_user_ids: string[];
};

function creationError(code: string) {
  if (code === "42501") return new Error("Only a coach or admin can create a group in this inbox.");
  if (code === "23503") return new Error("One of the selected accounts is no longer available. Update the members and try again.");
  return new Error("Couldn’t finish creating the group. Your selections are saved here. Try again.");
}

// Use the caller's authenticated client throughout. An INSERT with RETURNING would
// apply chat_can_see before its lookup can see the new row in that statement.
export async function createStaffGroup(db: SupabaseClient, userId: string, draft: GroupDraft) {
  const id = draft.request_id ?? randomUUID();
  const users = [...new Set(draft.member_user_ids)].filter((uid) => uid !== userId).sort();
  const details = { name: draft.name, description: draft.description ?? null, permission_mode: draft.permission_mode };
  const signature = createHash("sha256").update(JSON.stringify([details, users])).digest("hex");
  const groups = () => db.from("chat_groups");
  const owned = () => groups().select("*").eq("id", id).eq("created_by", userId).eq("kind", "group").maybeSingle<ChatGroup>();

  // The form requires a name. Only an unnamed, archived row is an unfinished
  // creation. A replay can never reopen an archived chat or restore removed members.
  const { error: startError } = await groups().insert({
    id, kind: "group", name: "", archived: true, description: signature, created_by: userId,
  });
  if (startError) {
    if (startError.code !== "23505") throw creationError(startError.code);
    const { data: existing, error } = await owned();
    if (error || !existing) throw creationError(error?.code ?? "");
    if (existing.name) return { group_id: id, group: existing };
    if (!existing.archived || existing.description !== signature) throw new Error("This draft changed. Reopen Create group and try again.");
  }

  // A single INSERT gives all selected members access together. On a repeated
  // request the creator's primary key conflicts, leaving the entire batch untouched.
  const { error: memberError } = await db.from("chat_group_members").insert([
    { group_id: id, user_id: userId, role: "admin", added_by: userId },
    ...users.map((uid) => ({ group_id: id, user_id: uid, role: "member", added_by: userId })),
  ]);
  if (memberError && memberError.code !== "23505") throw creationError(memberError.code);
  if (memberError) {
    const { data: creator, error } = await db.from("chat_group_members").select("role")
      .eq("group_id", id).eq("user_id", userId).maybeSingle();
    if (error || creator?.role !== "admin") throw creationError(error?.code ?? "");
  }
  const { data: group, error } = await groups().update({ ...details, archived: false })
    .eq("id", id).eq("kind", "group").eq("created_by", userId).eq("archived", true)
    .eq("name", "").eq("description", signature).select("*").maybeSingle<ChatGroup>();
  if (error) throw creationError(error.code);
  if (group) return { group_id: id, group };
  // A simultaneous submission may already have completed the same draft.
  const { data: existing, error: readError } = await owned();
  if (readError || !existing?.name) throw creationError(readError?.code ?? "");
  return { group_id: id, group: existing };
}
