import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { CommunityAuthor } from "./community";
import type { DirectThread } from "./direct-chats";
import type { ChatGroupMember, GroupAttachment, GroupMessage, GroupReaction } from "./group-chats";
import { linkedMessengerPeer } from "./linked-inbox.server";
import { GROUP_REACTION_EMOJIS } from "./group-chats";

const id = z.string().uuid();

async function directFor(
  db: typeof import("@/integrations/supabase/client.server").supabaseAdmin,
  groupId: string, actor: string, viewer: string,
) {
  const [group, members, actorAccess] = await Promise.all([
    db.from("chat_groups").select("created_at,updated_at").eq("id", groupId)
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

async function directSummary(
  db: Parameters<typeof directFor>[0], groupId: string, actor: string, viewer: string,
) {
  const access = await directFor(db, groupId, actor, viewer);
  if (!access) return null;
  const { group, author, other, membership } = access;
  const [latest, profile] = await Promise.all([
    db.from("group_messages").select("body,created_at,sender_id,attachments").eq("group_id", groupId)
      .is("deleted_at", null).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle(),
    db.rpc("community_author", { _user_id: other }),
  ]);
  if (latest.error || profile.error) throw new Error("Could not load the conversation");
  const row = latest.data;
  const authorProfile = profile.data as CommunityAuthor | null;
  const thread: DirectThread = {
    group_id: groupId, status: "active", incoming: false, outgoing: false, left: null,
    other: {
      ...authorProfile, user_id: other, name: authorProfile?.name || "Member",
      avatar_url: authorProfile?.avatar_url ?? null, is_coach: !!authorProfile?.is_coach,
    },
    last_at: row?.created_at ?? group.created_at, read_at: author.last_read_at, linkedStaffId: actor,
    last: row ? {
      body: row.body, created_at: row.created_at, sender_id: row.sender_id,
      media: Array.isArray(row.attachments) && row.attachments.length > 0,
      card: Array.isArray(row.attachments) && row.attachments.some((a) => a && typeof a === "object" && "kind" in a && a.kind === "community_post"),
    } : null,
  };
  return { thread, membership };
}

export const listLinkedDirect = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<DirectThread[]> => {
    setResponseHeader("Cache-Control", "private, no-store");
    const actor = await linkedMessengerPeer(context);
    const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
    const memberships = await db.from("chat_group_members").select("group_id,chat_groups!inner(kind,direct_status,archived)")
      .eq("user_id", actor).eq("status", "joined")
      .eq("chat_groups.kind", "direct").eq("chat_groups.direct_status", "active").eq("chat_groups.archived", false);
    if (memberships.error) throw new Error("Could not load linked conversations");
    const threads: DirectThread[] = [];
    for (let i = 0; i < memberships.data.length; i += 10) {
      const batch = memberships.data.slice(i, i + 10);
      const rows = await Promise.all(batch.map(({ group_id }) => directSummary(db, group_id, actor, context.userId)));
      for (const row of rows) if (row) threads.push(row.thread);
    }
    return threads;
  });

export const getLinkedDirect = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ groupId: id }))
  .handler(async ({ data, context }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    const actor = await linkedMessengerPeer(context);
    const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
    const groupId = data.groupId;
    const result = await directSummary(db, groupId, actor, context.userId);
    if (!result) throw new Error("Chat unavailable");
    const { thread, membership } = result;
    const messages: GroupMessage[] = [];
    let reactions: GroupReaction[] = [];
    {
      const pageSize = 250;
      for (let from = 0; ; from += pageSize) {
        const { data: rows, error } = await db.from("group_messages").select("*").eq("group_id", groupId)
          .order("created_at", { ascending: true }).order("id", { ascending: true }).range(from, from + pageSize - 1);
        if (error) throw new Error("Could not load messages");
        messages.push(...rows.map((row) => ({
          ...row,
          attachments: (Array.isArray(row.attachments) ? row.attachments.filter(Boolean) : []) as GroupAttachment[],
        })));
        const visibleIds = rows.filter((row) => !row.deleted_at).map((row) => row.id);
        if (visibleIds.length) {
          const { data: found, error: reactionError } = await db.from("group_message_reactions")
            .select("id,message_id,user_id,emoji,created_at").in("message_id", visibleIds);
          if (reactionError) throw new Error("Could not load reactions");
          reactions = reactions.concat(found);
        }
        if (rows.length < pageSize) break;
      }
      // Use the ordinary attachment renderer with short-lived URLs scoped to
      // records already read above. Never accept a storage path from a caller.
      const paths = messages.flatMap((message) => message.deleted_at ? [] : message.attachments.flatMap((attachment) => {
        const path = attachment.storage_path;
        return path?.startsWith(`group/${groupId}/`) && !/[\\%]/.test(path)
          && !path.split("/").some((part) => part === "." || part === "..") ? [path] : [];
      }));
      const signed = new Map<string, string>();
      if (paths.length) {
        const { data: urls, error } = await db.storage.from("message-attachments").createSignedUrls([...new Set(paths)], 900);
        if (error) throw new Error("Could not load attachments");
        for (const item of urls ?? []) if (item.path && item.signedUrl) signed.set(item.path, item.signedUrl);
      }
      for (const message of messages) {
        if (message.deleted_at) {
          message.body = "";
          message.attachments = [];
          continue;
        }
        message.attachments = message.attachments.map(({ storage_path, thumb_path, ...attachment }) => ({
          ...attachment,
          url: storage_path ? (signed.get(storage_path) ?? "") : attachment.url,
        }));
      }
    }
    return { thread, messages, reactions, members: membership as ChatGroupMember[] };
  });


export const changeLinkedDirect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ groupId: id, change: z.discriminatedUnion("action", [
    z.object({ action: z.literal("read") }),
    z.object({ action: z.literal("send"), body: z.string().trim().min(1).max(2000), replyTo: id.optional() }),
    z.object({ action: z.literal("edit"), messageId: id, body: z.string().trim().min(1).max(2000) }),
    z.object({ action: z.literal("delete"), messageId: id }),
    z.object({ action: z.literal("react"), messageId: id,
      emoji: z.string().refine((emoji) => GROUP_REACTION_EMOJIS.includes(emoji)).nullable() }),
  ]) }))
  .handler(async ({ data, context }) => {
    const actor = await linkedMessengerPeer(context);
    const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
    const { groupId, change } = data;
    if (!(await directFor(db, groupId, actor, context.userId))) throw new Error("Chat unavailable");
    const now = new Date().toISOString();
    if (change.action === "read") {
      const { error } = await db.from("chat_group_members").update({ last_read_at: now })
        .eq("group_id", groupId).eq("user_id", actor).or(`last_read_at.is.null,last_read_at.lt.${now}`);
      if (error) throw new Error("Could not mark chat read");
    } else if (change.action === "send") {
      const attachments = [];
      if (change.replyTo) {
        const reply = await db.from("group_messages").select("id").eq("group_id", groupId)
          .eq("id", change.replyTo).is("deleted_at", null).maybeSingle();
        if (reply.error || !reply.data) throw new Error("Original message is unavailable");
        attachments.push({ type: "link", kind: "message_reply", url: "", source_message_id: reply.data.id });
      }
      const { error, data: saved } = await db.from("group_messages").insert({
        group_id: groupId, sender_id: actor, sender_role: "member", body: change.body, attachments,
      }).select("id").single();
      if (error) throw new Error("Could not send the message");
      await db.from("chat_groups").update({ updated_at: now }).eq("id", groupId);
      return saved.id;
    } else if (change.action === "react") {
      const target = await db.from("group_messages").select("id").eq("group_id", groupId)
        .eq("id", change.messageId).is("deleted_at", null).maybeSingle();
      if (target.error || !target.data) throw new Error("Message unavailable");
      let remove = db.from("group_message_reactions").delete().eq("message_id", target.data.id).eq("user_id", actor);
      if (change.emoji) remove = remove.neq("emoji", change.emoji);
      const removed = await remove;
      if (removed.error) throw new Error("Could not set reaction");
      if (change.emoji) {
        const added = await db.from("group_message_reactions").insert({
          message_id: target.data.id, user_id: actor, emoji: change.emoji,
        });
        if (added.error && added.error.code !== "23505") throw new Error("Could not set reaction");
      }
    } else {
      const update = change.action === "edit"
        ? { body: change.body, edited_at: now }
        : { deleted_at: now, body: "", attachments: [] };
      const { error, data: saved } = await db.from("group_messages").update(update)
        .eq("group_id", groupId).eq("id", change.messageId).eq("sender_id", actor)
        .is("deleted_at", null).select("id").maybeSingle();
      if (error || !saved) throw new Error("This message could not be updated");
    }
  });
