import { isLinkedWorkUpload, linkedMessengerPeer } from "./linked-inbox.server";

export async function directFor(
  db: typeof import("@/integrations/supabase/client.server").supabaseAdmin,
  groupId: string, actor: string, viewer: string,
) {
  const [group, members, actorAccess] = await Promise.all([
    db.from("chat_groups").select("created_at").eq("id", groupId)
      .eq("kind", "direct").eq("direct_status", "active").eq("archived", false).maybeSingle(),
    db.from("chat_group_members").select("group_id,user_id,role,last_read_at,added_at,added_by,status").eq("group_id", groupId),
    db.rpc("chat_can_see", { _group_id: groupId, _uid: actor }),
  ]);
  const membership = members.data ?? [];
  const author = membership.find((member) => member.user_id === actor && member.status === "joined");
  const recipient = membership.find((member) => member.user_id !== actor && member.status === "joined");
  if (group.error || members.error || actorAccess.error || actorAccess.data !== true ||
      !group.data || membership.length !== 2 || !author || !recipient || recipient.user_id === viewer)
    return null;
  const other = recipient.user_id;
  const [access, blocks, deletes] = await Promise.all([
    db.rpc("chat_can_see", { _group_id: groupId, _uid: other }),
    db.from("chat_user_blocks").select("user_id")
      .or(`and(user_id.eq.${other},blocked_user_id.in.(${actor},${viewer})),and(blocked_user_id.eq.${other},user_id.in.(${actor},${viewer}))`).limit(1),
    db.from("account_deletions").select("id").eq("user_id", other).eq("status", "pending").limit(1),
  ]);
  if (access.error || access.data !== true || blocks.error || blocks.data?.length ||
      deletes.error || deletes.data?.length) return null;
  return { group: group.data, membership, author, other };
}

export async function assertLinkedDirectUpload(context: Parameters<typeof linkedMessengerPeer>[0], groupId: string, path: string) {
  const actor = await linkedMessengerPeer(context);
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const access = await directFor(db, groupId, actor, context.userId);
  if (!access || !isLinkedWorkUpload(path, `group/${groupId}`, context.userId)) throw new Error("Invalid attachment path");
  const { data, error } = await db.rpc("chat_can_post", { _group_id: groupId, _uid: actor, _attachments: [{}] });
  if (error || data !== true) throw new Error("You can’t post attachments in this conversation");
  return db;
}
