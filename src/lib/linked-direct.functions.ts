import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { CommunityAuthor } from "./community";
import type { DirectThread } from "./direct-chats";
import type { ChatGroupMember, GroupAttachment, GroupMessage, GroupReaction } from "./group-chats";
import { assertWorkChat, linkedStaffFor } from "./linked-inbox.server";

// Recovery of this original DM only. The linked login does not need group
// membership or access to any other private conversation.
const GROUP_ID = "2e65bd19-0294-48d0-a087-b9debdffa4a4";
const CLIENT_ID = "280366ce-af2b-4f64-a638-ea6deee13705";

export const getLinkedDirect = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ history: z.boolean() }))
  .handler(async ({ data, context }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    const staff = await linkedStaffFor(context);
    const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
    const client = await assertWorkChat(db, CLIENT_ID);
    const recipient: string | null = client.user_id;
    if (!recipient) throw new Error("Chat unavailable");

    const [group, members, staffAccess, recipientAccess, blocks, author, profile] = await Promise.all([
      db.from("chat_groups").select("created_at").eq("id", GROUP_ID).eq("created_by", staff)
        .eq("kind", "direct").eq("direct_status", "active").eq("archived", false).maybeSingle(),
      db.from("chat_group_members").select("group_id,user_id,role,last_read_at,added_at,added_by,status").eq("group_id", GROUP_ID),
      db.rpc("chat_can_see", { _group_id: GROUP_ID, _uid: staff }),
      db.rpc("chat_can_see", { _group_id: GROUP_ID, _uid: recipient }),
      db.from("chat_user_blocks").select("user_id").in("user_id", [staff, recipient, context.userId])
        .in("blocked_user_id", [staff, recipient, context.userId]).limit(1),
      db.rpc("community_author", { _user_id: recipient }),
      db.from("clients").select("full_name").eq("id", CLIENT_ID).single(),
    ]);
    const membership = members.data ?? [];
    const staffMember = membership.find((member) => member.user_id === staff && member.status === "joined");
    const recipientMember = membership.find((member) => member.user_id === recipient && member.status === "joined");
    if ([group, members, staffAccess, recipientAccess, blocks, author, profile].some((result) => result.error)
      || !group.data || membership.length !== 2 || !staffMember || !recipientMember
      || staffAccess.data !== true || recipientAccess.data !== true || blocks.data?.length) {
      throw new Error("Chat unavailable");
    }

    const { data: latest, error: latestError } = await db.from("group_messages")
      .select("body,created_at,sender_id,attachments").eq("group_id", GROUP_ID).is("deleted_at", null)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
    if (latestError || !latest) throw new Error("Chat unavailable");

    const other = {
      ...(author.data as CommunityAuthor | null),
      user_id: recipient,
      name: profile.data?.full_name || (author.data as CommunityAuthor | null)?.name || "Member",
      avatar_url: (author.data as CommunityAuthor | null)?.avatar_url ?? null,
      is_coach: false,
    };
    const thread: DirectThread = {
      group_id: GROUP_ID, status: "active", incoming: false, outgoing: false, left: null,
      other, last_at: latest.created_at, read_at: staffMember.last_read_at, linkedStaffId: staff,
      last: {
        body: latest.body, created_at: latest.created_at, sender_id: latest.sender_id,
        media: Array.isArray(latest.attachments) && latest.attachments.length > 0,
        card: Array.isArray(latest.attachments) && latest.attachments.some((a) => a && typeof a === "object" && "kind" in a && a.kind === "community_post"),
      },
    };
    const messages: GroupMessage[] = [];
    let reactions: GroupReaction[] = [];
    if (data.history) {
      const pageSize = 250;
      for (let from = 0; ; from += pageSize) {
        const { data: rows, error } = await db.from("group_messages").select("*").eq("group_id", GROUP_ID)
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
        return path?.startsWith(`group/${GROUP_ID}/`) && !/[\\%]/.test(path)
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
    return { thread, messages, reactions, members: data.history ? membership as ChatGroupMember[] : [] };
  });
