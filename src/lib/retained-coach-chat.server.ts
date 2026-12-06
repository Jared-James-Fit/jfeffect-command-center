import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { insertChatMessage } from "./chat-delivery";
import { loadHandlingSetup } from "./competition/handling-setup.server";
import { isMemberAccessActive, type MemberAccessInput } from "./memberAccess";
import { isFreeAccount, type SetupMember } from "./member-setup-steps";
import { makeReplyPreview, MESSAGE_TYPES, type Message } from "./messages";
import type { MemberChatReply } from "./retained-coach-chat.functions";

type Caller = { supabase: any; userId: string };

type Member = MemberAccessInput & Pick<SetupMember, "stripe_subscription_id"> & { id: string; messaging_permission: string | null };

async function canUseInbox(member: Member | null, clientId: string, caller: Caller) {
  if (member?.manual_access_disabled || ["none", "upgrade_only"].includes(member?.messaging_permission ?? "") ||
      /^(deactivated|inactive|archived|deleted|pending deletion|suspended|paused|hold plan)$/i.test(member?.status ?? "") ||
      /^(hold plan|paused)$/i.test(member?.subscription_status ?? "")) return false;
  if (member && isMemberAccessActive(member)) {
    if (isFreeAccount(member) || member.manual_access_override) return true;
    const grant = await caller.supabase.rpc("member_has_access", { _member_id: member.id, _key: "app_membership" });
    if (grant.error) throw new Error("Could not verify membership");
    if (grant.data === true) return true;
  }
  return (await loadHandlingSetup(supabaseAdmin, clientId)).some((meet) => meet.accessActive);
}

export async function saveMemberChatReply(caller: Caller, input: MemberChatReply): Promise<Message> {
  const { clientId, replyTo } = input;
  const { supabase, userId } = caller;
  const visible = supabase.from("messages").select(replyTo ? "*" : "id")
    .eq("client_id", clientId).eq("is_internal_note", false).is("deleted_at", null).in("delivery_status", ["sent", "sending"]);
  const [client, member, history, deletion] = await Promise.all([
    supabase.from("clients").select("id, archived, archived_at, deactivated_at, portal_access_disabled, status")
      .eq("id", clientId).eq("user_id", userId).eq("service_tier", "self_serve").maybeSingle(),
    supabase.from("app_members")
      .select("id,status,subscription_status,stripe_subscription_id,access_end_date,in_grace,cancel_at,current_period_end,manual_access_disabled,manual_access_override,messaging_permission")
      .eq("user_id", userId).maybeSingle(),
    (replyTo ? visible.eq("id", replyTo) : visible).limit(1).maybeSingle(),
    supabase.from("account_deletions").select("id").eq("user_id", userId).eq("status", "pending").limit(1).maybeSingle(),
  ]);
  if (client.error || member.error || history.error || deletion.error) throw new Error("Could not verify chat access");
  const account = client.data;
  if (deletion.data || !account || account.archived || account.archived_at || account.deactivated_at || account.portal_access_disabled ||
      /^(archived|inactive|deactivated|deleted|pending deletion|suspended|revoked|paused|cancelled)$/i.test(account.status ?? "") ||
      !history.data || !(await canUseInbox(member.data, clientId, caller))) throw new Error("Not allowed to send here");

  // Only accept files uploaded by this login to this conversation. Never store
  // user-supplied staff cards, private file paths, quotes or sender metadata.
  const paths = input.attachments.flatMap((a) => [a.storage_path, a.thumbnail_storage_path])
    .filter((path): path is string => !!path);
  for (const path of paths) {
    const [folder, name, ...extra] = path.split("/");
    if (folder !== clientId || !name || extra.length || name === "." || name === ".." || name.includes("\\")) {
      throw new Error("Invalid attachment path");
    }
  }
  const db = supabaseAdmin as any;
  const files = await Promise.all([...new Set(paths)].map((_path) =>
    db.rpc("media_video_object", { _bucket: "message-attachments", _path })));
  if (files.some((file) => file.error || !file.data?.id || file.data.owner !== userId)) throw new Error("Invalid attachment");
  const preview = replyTo ? makeReplyPreview(history.data, input.attachmentIndex) : null;
  const row = {
    id: input.id, client_id: clientId, sender_id: userId, sender_role: "client",
    body: input.body, attachments: input.attachments, is_internal_note: false, priority: null,
    message_type: MESSAGE_TYPES.find((type) => type === input.messageType) ?? "General",
    read_by_client_at: new Date().toISOString(), reply_to_message_id: replyTo ?? null, reply_preview: preview,
  };
  const { row: saved, inserted } = await insertChatMessage<Message>(input.id,
    () => db.from("messages").insert(row).select().single(),
    () => supabase.from("messages").select("*").eq("id", input.id).eq("client_id", clientId)
      .eq("sender_id", userId).eq("sender_role", "client").eq("is_internal_note", false).is("deleted_at", null).single(),
  );
  if (inserted && preview?.attachment_index != null && saved.reply_preview?.attachment_index == null) {
    const patched = await db.from("messages").update({ reply_preview: preview }).eq("id", saved.id)
      .eq("client_id", clientId).eq("sender_id", userId).select().maybeSingle();
    if (patched.data) return patched.data;
  }
  return saved;
}
