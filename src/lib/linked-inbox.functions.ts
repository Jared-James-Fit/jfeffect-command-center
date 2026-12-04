import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertWorkChat, linkedStaffFor } from "./linked-inbox.server";
import type { MessageAttachment, MessageReplyPreview } from "./messages";

export type LinkedWorkChat = {
  client_id: string; name: string; last_at: string | null; preview: string; unread: boolean;
};
export type LinkedMessage = {
  id: string; body: string; sender_role: string; created_at: string;
  is_internal_note: boolean; attachments: number; attachmentDetails: MessageAttachment[]; read_by_client_at: string | null;
  replyTo: string | null; replyPreview: string | null; reactions: { emoji: string; count: number; mine: boolean }[];
};

async function admin() {
  return (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;
}

export const listLinkedWorkChats = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<LinkedWorkChat[]> => {
    const staff = await linkedStaffFor(context as any);
    const db = await admin();
    const { data: states, error } = await db.from("conversation_state")
      .select("client_id, last_message_at, admin_last_read_at")
      .not("last_message_at", "is", null).order("last_message_at", { ascending: false }).limit(200);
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
      const unread = !!r?.manual_unread || (last.sender_role === "client" && (!r?.last_read_at || r.last_read_at < last.created_at));
      const preview = last.body?.trim() || (Array.isArray(last.attachments) && last.attachments.length ? "Attachment" : "");
      return {
        client_id: c.id, name: c.full_name || [c.first_name, c.last_name].filter(Boolean).join(" ") || "Client",
        last_at: last.created_at, preview: `${last.sender_role === "client" ? "" : "You: "}${preview}`, unread,
      };
      }));
      out.push(...batch.filter((chat): chat is LinkedWorkChat => chat !== null));
    }
    return out;
  });

export const readLinkedWorkChat = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ clientId: z.string().uuid(), before: z.string().datetime().optional() }).parse(d))
  .handler(async ({ data, context }): Promise<{ name: string; messages: LinkedMessage[] }> => {
    const staff = await linkedStaffFor(context as any);
    const db = await admin();
    const c = await assertWorkChat(db, data.clientId);
    const { data: who } = await db.from("clients").select("full_name").eq("id", c.id).maybeSingle();
    let q = db.from("messages").select("id, body, sender_role, created_at, is_internal_note, attachments, read_by_client_at, reply_to_message_id, reply_preview")
      .eq("client_id", c.id).in("delivery_status", ["sent", "sending"]).is("deleted_at", null)
      .order("created_at", { ascending: false }).limit(50);
    if (data.before) q = q.lt("created_at", data.before);
    const { data: rows, error } = await q;
    if (error) throw new Error("Could not load messages");
    const ids = (rows ?? []).map((m: any) => m.id);
    const reactions = new Map<string, Map<string, { emoji: string; count: number; mine: boolean }>>();
    if (ids.length) {
      const { data: found, error: reactionError } = await db.from("message_reactions").select("message_id,user_id,emoji").in("message_id", ids);
      if (reactionError) throw new Error("Could not load reactions");
      for (const r of found ?? []) {
        const byEmoji = reactions.get(r.message_id) ?? new Map<string, { emoji: string; count: number; mine: boolean }>();
        const entry = byEmoji.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false };
        entry.count++; entry.mine ||= r.user_id === staff;
        byEmoji.set(r.emoji, entry); reactions.set(r.message_id, byEmoji);
      }
    }
    // Only sign files belonging to this already-authorized coaching conversation.
    // Never accept a storage path directly from the caller or sign another chat’s files.
    const paths = new Set<string>();
    const inChat = (path: unknown): path is string => typeof path === "string" && path.startsWith(`${c.id}/`) && !/[\\%]/.test(path) && !path.split("/").some((part) => part === ".." || part === ".");
    for (const row of rows ?? []) {
      for (const a of Array.isArray(row.attachments) ? row.attachments : []) {
        if (inChat(a?.storage_path)) paths.add(a.storage_path);
        if (inChat(a?.thumbnail_storage_path)) paths.add(a.thumbnail_storage_path);
      }
    }
    const signed = new Map<string, string>();
    if (paths.size) {
      const { data: urls } = await db.storage.from("message-attachments").createSignedUrls([...paths], 900);
      for (const item of urls ?? []) if (item.path && item.signedUrl) signed.set(item.path, item.signedUrl);
    }
    const safeUrl = (value: unknown) => typeof value === "string" && /^https:\/\//i.test(value) ? value : "";
    return {
      name: who?.full_name ?? "Client",
      messages: (rows ?? []).reverse().map((m: any) => ({
        id: m.id, body: m.body ?? "", sender_role: m.sender_role, created_at: m.created_at,
        is_internal_note: !!m.is_internal_note, attachments: Array.isArray(m.attachments) ? m.attachments.length : 0,
        attachmentDetails: (Array.isArray(m.attachments) ? m.attachments : []).filter((a: any) => a && typeof a === "object").map((a: any) => ({
          ...a,
          url: a.storage_path ? (signed.get(a.storage_path) ?? "") : safeUrl(a.url),
          storage_path: undefined,
          thumbnail_storage_path: undefined,
        })),
        read_by_client_at: m.read_by_client_at,
        replyTo: m.reply_to_message_id ?? null,
        replyPreview: m.reply_to_message_id ? (m.reply_preview?.body || m.reply_preview?.attachment_name || m.reply_preview?.attachment_type || "Original message") : null,
        reactions: Array.from(reactions.get(m.id)?.values() ?? []),
      })),
    };
  });

export const sendLinkedWorkMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ clientId: z.string().uuid(), body: z.string().trim().min(1).max(4000), replyTo: z.string().uuid().optional() }).parse(d))
  .handler(async ({ data, context }): Promise<{ id: string }> => {
    const staff = await linkedStaffFor(context as any);
    const db = await admin();
    const c = await assertWorkChat(db, data.clientId);
    const now = new Date().toISOString();
    let replyPreview: MessageReplyPreview | null = null;
    if (data.replyTo) {
      const { data: source, error } = await db.from("messages").select("id,body,sender_role,attachments,is_internal_note")
        .eq("id", data.replyTo).eq("client_id", c.id).eq("is_internal_note", false).is("deleted_at", null)
        .in("delivery_status", ["sent", "sending"]).maybeSingle();
      if (error || !source) throw new Error("Original message is no longer available");
      const a = Array.isArray(source.attachments) ? source.attachments[0] : null;
      replyPreview = { sender_role: source.sender_role, body: String(source.body ?? "").trim().slice(0, 260), attachment_type: a?.type ?? null, attachment_name: a?.name ?? null };
    }
    // Sent as the staff login, exactly as from the admin inbox, so pushes,
    // automations and "Needs reply" behave the same.
    const { data: saved, error } = await db.from("messages").insert({
      client_id: c.id, sender_id: staff, sender_role: "admin", body: data.body, attachments: [],
      message_type: "General", is_internal_note: false, read_by_admin_at: now,
      reply_to_message_id: data.replyTo ?? null, reply_preview: replyPreview,
    }).select("id").single();
    if (error || !saved) throw new Error("Message not sent");
    await db.from("conversation_state").update({ status: "open" }).eq("client_id", c.id).eq("status", "needs_response");
    return { id: saved.id };
  });

export const markLinkedWorkRead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const staff = await linkedStaffFor(context as any);
    const db = await admin();
    const c = await assertWorkChat(db, data.clientId);
    const now = new Date().toISOString();
    await db.from("conversation_staff_reads").upsert(
      { client_id: c.id, user_id: staff, last_read_at: now, manual_unread: false, updated_at: now },
      { onConflict: "client_id,user_id" });
    await db.from("conversation_state").upsert({ client_id: c.id, admin_last_read_at: now }, { onConflict: "client_id" });
    await db.from("messages").update({ read_by_admin_at: now }).eq("client_id", c.id).eq("sender_role", "client").is("read_by_admin_at", null);
    return { ok: true };
  });

/** Only the verified linked owner can react as the staff account, in this chat. */
export const setLinkedWorkReaction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ clientId: z.string().uuid(), messageId: z.string().uuid(), emoji: z.enum(["❤️", "🔥", "💪", "👍", "😂", "👀", "✅"]).nullable() }).parse(d))
  .handler(async ({ data, context }) => {
    const staff = await linkedStaffFor(context as any);
    const db = await admin();
    const c = await assertWorkChat(db, data.clientId);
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
    const staff = await linkedStaffFor(context as any);
    const db = await admin();
    const c = await assertWorkChat(db, data.clientId);
    const { error } = await db.from("conversation_staff_reads").upsert(
      { client_id: c.id, user_id: staff, manual_unread: true, updated_at: new Date().toISOString() },
      { onConflict: "client_id,user_id" });
    if (error) throw new Error("Could not mark unread");
    return { ok: true };
  });
