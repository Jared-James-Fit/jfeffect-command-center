import { linkedChatAttachment } from "./linked-chat-attachment";
import { insertChatMessage } from "./chat-delivery";
import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertScopedWorkChat, isLinkedWorkUpload, linkedWorkClientIds, linkedWorkStaffFor } from "./linked-inbox.server";
import {
  makeReplyPreview, MESSAGE_TYPES, PRIORITIES, REACTION_EMOJIS,
  type Message, type MessageReaction,
} from "./messages";
import { messagePreviewText } from "./message-preview";

export type LinkedWorkChat = {
  client_id: string; staff_id: string; name: string; last_at: string | null; preview: string; unread: boolean; archived: boolean;
};
async function admin() {
  return (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;
}

export const listLinkedWorkChats = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<LinkedWorkChat[]> => {
    setResponseHeader("Cache-Control", "private, no-store");
    const staff = await linkedWorkStaffFor(context as any);
    const db = await admin();
    const roster = await linkedWorkClientIds(db, staff, context.userId);
    if (roster !== null && !roster.length) return [];
    let query = db.from("conversation_state")
      .select("client_id, last_message_at, last_inbound_at, admin_last_read_at, status")
      .not("last_message_at", "is", null).order("last_message_at", { ascending: false });
    if (roster !== null) query = query.in("client_id", roster);
    const { data: states, error } = await query;
    if (error) throw new Error("Could not load chats");
    const ids = (states ?? []).map((s: any) => s.client_id);
    if (!ids.length) return [];
    const [{ data: clients, error: clientError }, { data: reads, error: readError }, { data: dels, error: deletionError }] = await Promise.all([
      db.from("clients").select("id, full_name, first_name, last_name, user_id, archived").in("id", ids),
      db.from("conversation_staff_reads").select("client_id, last_read_at, manual_unread").eq("user_id", staff).in("client_id", ids),
      db.from("account_deletions").select("client_id, user_id").eq("status", "pending"),
    ]);
    if (clientError || readError || deletionError) throw new Error("Could not verify chat access");
    const deletingUsers = new Set((dels ?? []).map((d: any) => d.user_id).filter(Boolean));
    const byId = new Map((clients ?? []).map((c: any) => [c.id, c]));
    const readBy = new Map((reads ?? []).map((r: any) => [r.client_id, r]));
    const deleting = new Set((dels ?? []).map((d: any) => d.client_id));
    const out: LinkedWorkChat[] = [];
    const eligibleStates = (states ?? []).filter((s: any) => {
      const c: any = byId.get(s.client_id);
      return c && !c.archived && !deleting.has(c.id) && !deletingUsers.has(c.user_id) && c.user_id !== staff && c.user_id !== (context as any).userId;
    });
    // Bounded parallel reads avoid a slow serial request for every client.
    for (let i = 0; i < eligibleStates.length; i += 12) {
      const batch = await Promise.all(eligibleStates.slice(i, i + 12).map(async (s: any): Promise<LinkedWorkChat | null> => {
      const c: any = byId.get(s.client_id);
      const { data: last, error: lastError } = await db.from("messages").select("body, sender_role, created_at, attachments")
        .eq("client_id", c.id).in("delivery_status", ["sent", "sending"]).eq("is_internal_note", false).is("deleted_at", null)
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (lastError) throw new Error("Could not load conversation preview");
      if (!last) return null;
      const r: any = readBy.get(c.id);
      const readAt = r?.last_read_at ?? s.admin_last_read_at;
      const incomingAt = s.last_inbound_at ?? (last.sender_role === "client" ? last.created_at : null);
      const unread = !!r?.manual_unread || (!!incomingAt && (!readAt || Date.parse(readAt) < Date.parse(incomingAt)));
      const preview = messagePreviewText(last.body, last.attachments);
      return {
        client_id: c.id, staff_id: staff, name: c.full_name || [c.first_name, c.last_name].filter(Boolean).join(" ") || "Client",
        last_at: last.created_at, preview: `${last.sender_role === "client" ? "" : "You: "}${preview}`, unread, archived: s.status === "archived",
      };
      }));
      out.push(...batch.filter((chat): chat is LinkedWorkChat => chat !== null));
    }
    return out;
  });

const uuid = z.string().uuid();
const time = z.string().datetime({ offset: true });
const workChat = z.object({ clientId: uuid });

export const readLinkedWorkChat = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => workChat.extend({
    before: time.optional(),
    beforeId: uuid.optional(),
    from: time.optional(),
    ids: z.array(uuid).max(400).optional(),
    limit: z.number().int().min(1).max(400).default(25),
  }).parse(d))
  .handler(async ({ data, context }): Promise<Message[]> => {
    setResponseHeader("Cache-Control", "private, no-store");
    const staff = await linkedWorkStaffFor(context);
    const db = await admin();
    await assertScopedWorkChat(db, data.clientId, staff, context.userId);
    let query = db.from("messages").select("*").eq("client_id", data.clientId)
      .in("delivery_status", ["sent", "sending"])
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(data.limit);
    if (data.before) query = data.beforeId
      ? query.or(`created_at.lt.${data.before},and(created_at.eq.${data.before},id.lt.${data.beforeId})`)
      : query.lt("created_at", data.before);
    if (data.from) query = query.gte("created_at", data.from);
    if (data.ids) query = query.in("id", data.ids);
    const { data: rows, error } = await query;
    if (error) throw new Error("Could not load messages");
    return (rows as Message[]).reverse();
  });

export const listLinkedWorkReactions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => workChat.extend({ ids: z.array(uuid).max(250) }).parse(d))
  .handler(async ({ data, context }): Promise<MessageReaction[]> => {
    const staff = await linkedWorkStaffFor(context);
    const db = await admin();
    await assertScopedWorkChat(db, data.clientId, staff, context.userId);
    if (!data.ids.length) return [];
    const { data: messages, error } = await db.from("messages").select("id")
      .eq("client_id", data.clientId).is("deleted_at", null)
      .in("delivery_status", ["sent", "sending"]).in("id", data.ids);
    if (error) throw new Error("Could not load reactions");
    if (!messages.length) return [];
    const found = await db.from("message_reactions").select("*").in("message_id", messages.map((m: Message) => m.id));
    if (found.error) throw new Error("Could not load reactions");
    return found.data;
  });

export const signLinkedWorkMedia = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => workChat.extend({ paths: z.array(z.string().max(512)).max(150) }).parse(d))
  .handler(async ({ data, context }): Promise<Record<string, string>> => {
    setResponseHeader("Cache-Control", "private, no-store");
    const staff = await linkedWorkStaffFor(context);
    const db = await admin();
    await assertScopedWorkChat(db, data.clientId, staff, context.userId);
    // The coach attachment bucket partitions conversations by the client UUID.
    const paths = [...new Set(data.paths)].filter((path) =>
      path.startsWith(`${data.clientId}/`) && !/[\\%]/.test(path) &&
      path.split("/").every((part) => part && part !== ".." && part !== "."),
    );
    if (!paths.length) return {};
    const signed = await db.storage.from("message-attachments").createSignedUrls(paths, 900);
    if (signed.error) throw new Error("Could not load media");
    return Object.fromEntries((signed.data ?? []).flatMap((item: { path?: string; signedUrl?: string }) =>
      item.path && item.signedUrl ? [[item.path, item.signedUrl]] : [],
    ));
  });


export const signLinkedWorkUpload = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => workChat.extend({ path: z.string().max(512) }).parse(d))
  .handler(async ({ data, context }) => {
    const staff = await linkedWorkStaffFor(context);
    const db = await admin();
    await assertScopedWorkChat(db, data.clientId, staff, context.userId);
    if (!isLinkedWorkUpload(data.path, data.clientId, context.userId)) throw new Error("Invalid attachment path");
    const signed = await db.storage.from("message-attachments").createSignedUploadUrl(data.path, { upsert: false });
    if (signed.error || !signed.data?.token) throw new Error("Could not start the upload");
    return signed.data.token as string;
  });

export const sendLinkedWorkMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => workChat.extend({
    id: uuid.optional(),
    body: z.string().trim().max(4000),
    attachments: z.array(linkedChatAttachment).max(20).default([]),
    replyTo: uuid.nullish(),
    attachmentIndex: z.number().int().min(0).max(19).nullish(),
    internal: z.boolean().optional(),
    messageType: z.string().max(50).optional(),
    priority: z.string().max(50).nullish(),
  }).refine((input) => !!input.body || !!input.attachments.length).parse(d))
  .handler(async ({ data, context }): Promise<Message> => {
    const staff = await linkedWorkStaffFor(context);
    const db = await admin();
    const c = await assertScopedWorkChat(db, data.clientId, staff, context.userId);
    const paths = data.attachments.flatMap((item) => [item.storage_path, item.thumbnail_storage_path])
      .filter((path): path is string => !!path);
    if (paths.some((path) => !isLinkedWorkUpload(path, c.id, context.userId))) throw new Error("Invalid attachment path");
    if (paths.length) {
      const files = await Promise.all(paths.map((path) =>
        db.rpc("media_video_object", { _bucket: "message-attachments", _path: path })));
      if (files.some((file) => file.error || !file.data?.id)) throw new Error("That attachment has not finished uploading");
    }
    let replyPreview = null;
    if (data.replyTo) {
      const { data: source, error } = await db.from("messages").select("*")
        .eq("id", data.replyTo).eq("client_id", c.id).is("is_internal_note", false).is("deleted_at", null)
        .in("delivery_status", ["sent", "sending"]).maybeSingle();
      if (error || !source) throw new Error("Original message is no longer available");
      replyPreview = makeReplyPreview(source, data.attachmentIndex ?? null);
    }
    const row = {
      ...(data.id ? { id: data.id } : {}),
      client_id: c.id, sender_id: staff, sender_role: "admin", body: data.body, attachments: data.attachments,
      message_type: MESSAGE_TYPES.find((type) => type === data.messageType) ?? "General",
      is_internal_note: data.internal ?? false, read_by_admin_at: new Date().toISOString(),
      priority: PRIORITIES.find((priority) => priority === data.priority) ?? null,
      reply_to_message_id: data.replyTo ?? null, reply_preview: replyPreview,
    };
    const { row: saved, inserted } = await insertChatMessage<any>(data.id,
      () => db.from("messages").insert(row).select("*").single(),
      () => db.from("messages").select("*").eq("id", data.id).eq("client_id", c.id).eq("sender_id", staff).single(),
    );
    if (!inserted) return saved;
    if (!data.internal) {
      // The original send path reopens the conversation on a staff reply.
      await db.from("conversation_state").update({ status: "open" })
        .eq("client_id", c.id).eq("status", "needs_response");
    }
    if (replyPreview?.attachment_index != null && saved.reply_preview?.attachment_index == null) {
      const patched = await db.from("messages").update({ reply_preview: replyPreview })
        .eq("id", saved.id).eq("client_id", c.id).select("*").maybeSingle();
      if (patched.data) return patched.data;
    }
    return saved;
  });

export const changeLinkedWorkMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => workChat.extend({
    messageId: uuid,
    body: z.string().trim().min(1).max(4000).nullable(),
  }).parse(d))
  .handler(async ({ data, context }): Promise<void> => {
    const staff = await linkedWorkStaffFor(context);
    const db = await admin();
    await assertScopedWorkChat(db, data.clientId, staff, context.userId);
    const now = new Date().toISOString();
    const change = data.body == null
      ? { deleted_at: now, body: "", attachments: [] }
      : { body: data.body, edited_at: now };
    const { data: updated, error } = await db.from("messages").update(change)
      .eq("id", data.messageId).eq("client_id", data.clientId).eq("sender_id", staff)
      .is("deleted_at", null).select("id").maybeSingle();
    if (error || !updated) throw new Error("This message could not be updated");
  });

export const markLinkedWorkRead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const staff = await linkedWorkStaffFor(context as any);
    const db = await admin();
    const c = await assertScopedWorkChat(db, data.clientId, staff, context.userId);
    const now = new Date().toISOString();
    const reads = await db.from("conversation_staff_reads").upsert(
      { client_id: c.id, user_id: staff, last_read_at: now, manual_unread: false, updated_at: now },
      { onConflict: "client_id,user_id" });
    if (reads.error) throw new Error("Could not mark chat read");
    const [state, receipts] = await Promise.all([
      db.from("conversation_state").upsert({ client_id: c.id, admin_last_read_at: now }, { onConflict: "client_id" }),
      db.from("messages").update({ read_by_admin_at: now }).eq("client_id", c.id).eq("sender_role", "client").is("read_by_admin_at", null),
    ]);
    if (state.error || receipts.error) throw new Error("Could not update read receipts");
    return { ok: true };
  });

/** Only the verified linked owner can react as the staff account, in this chat. */
export const setLinkedWorkReaction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ clientId: z.string().uuid(), messageId: z.string().uuid(), emoji: z.string().refine((value) => REACTION_EMOJIS.includes(value)).nullable() }).parse(d))
  .handler(async ({ data, context }) => {
    const staff = await linkedWorkStaffFor(context as any);
    const db = await admin();
    const c = await assertScopedWorkChat(db, data.clientId, staff, context.userId);
    const { data: message, error: accessError } = await db.from("messages").select("id")
      .eq("id", data.messageId).eq("client_id", c.id).eq("is_internal_note", false).is("deleted_at", null)
      .in("delivery_status", ["sent", "sending"]).maybeSingle();
    if (accessError || !message) throw new Error("Message is no longer available");
    let remove = db.from("message_reactions").delete().eq("message_id", message.id).eq("user_id", staff);
    if (data.emoji) remove = remove.neq("emoji", data.emoji);
    const { error: removeError } = await remove;
    if (removeError) throw new Error("Could not update reaction");
    if (data.emoji) {
      const { error } = await db.from("message_reactions").insert({ message_id: message.id, user_id: staff, emoji: data.emoji });
      if (error && error.code !== "23505") throw new Error("Could not save reaction");
    }
    return { ok: true };
  });

export const markLinkedWorkUnread = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const staff = await linkedWorkStaffFor(context as any);
    const db = await admin();
    const c = await assertScopedWorkChat(db, data.clientId, staff, context.userId);
    const { error } = await db.from("conversation_staff_reads").upsert(
      { client_id: c.id, user_id: staff, manual_unread: true, updated_at: new Date().toISOString() },
      { onConflict: "client_id,user_id" });
    if (error) throw new Error("Could not mark unread");
    return { ok: true };
  });
