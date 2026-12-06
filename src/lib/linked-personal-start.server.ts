import { linkedStaffFor, OWNER_PERSONAL } from "./linked-inbox.server";

type Context = Parameters<typeof linkedStaffFor>[0];
type Db = Context["supabase"];
type Status = "active" | "request";
type Group = { id: string; direct_key: string; kind: string; direct_status: Status; requested_by: string; created_by: string };
type Sent = { group_id: string; message_id: string; status: Status; repeated?: boolean };
export type PersonalStartResult = Sent | { existing: true; group_id: string };

function verified<T>(result: { data: T; error: unknown }): T {
  if (result.error) throw new Error("Could not verify this conversation. Try again.");
  return result.data;
}

async function existingMessage(db: Db, group: Group, sender: string, body: string): Promise<PersonalStartResult | null> {
  const messages = verified<{ id: string; sender_id: string; body: string; deleted_at: string | null }[]>(
    await db.from("group_messages").select("id,sender_id,body,deleted_at")
      .eq("group_id", group.id).order("created_at").limit(1),
  );
  const first = messages[0];
  if (!first) return null;
  if (first.id === group.id && first.sender_id === sender && !first.deleted_at && first.body === body) {
    return { group_id: group.id, message_id: first.id, status: group.direct_status, repeated: true };
  }
  return { existing: true, group_id: group.id };
}

/** Only the linked athlete's legacy badge denial can reach the compatibility opener.
 * The message always uses the member's own JWT, including RLS and Crew moderation.
 */
export async function startPersonalRequest(context: Context, service: Db, recipient: string, body: string): Promise<PersonalStartResult> {
  const { userId: sender, supabase: member } = context;
  if (sender !== OWNER_PERSONAL) throw new Error("Not allowed");
  const staff = await linkedStaffFor(context);
  if (recipient === sender || recipient === staff) throw new Error("Pick someone to message");
  const regular = await member.rpc("chat_direct_start", { _user_id: recipient, _body: body });
  if (!regular.error) return regular.data as Sent;
  if (regular.error.code !== "P0001" || regular.error.message !== "Message clients from your inbox") {
    throw new Error(regular.error.message || "That message could not be sent");
  }

  const pair = [sender, recipient].sort().join(":");
  const [canView, eligibleSender, staffSender, eligibleRecipient, recipientProfile, ownBlock, existingGroup] = await Promise.all([
    member.rpc("can_view_community"),
    member.rpc("chat_community_ok", { _uid: sender }),
    service.rpc("community_is_staff", { _user_id: sender }),
    member.rpc("chat_community_ok", { _uid: recipient }),
    service.rpc("community_author", { _user_id: recipient }),
    member.from("chat_user_blocks").select("user_id").eq("user_id", sender).eq("blocked_user_id", recipient).maybeSingle(),
    service.from("chat_groups").select("id,kind,direct_key,direct_status,requested_by,created_by")
      .eq("kind", "direct").eq("direct_key", pair).maybeSingle(),
  ]);
  if (verified(canView) !== true || verified(eligibleSender) !== true || verified(staffSender) !== false) throw new Error("Not allowed");
  const profile = verified<{user_id: string; is_coach: boolean}>(recipientProfile);
  if (!profile?.user_id || profile.user_id === sender || profile.user_id === staff) throw new Error("Pick someone to message");
  if (profile.is_coach !== false) throw new Error("Message your coach in your coach chat");
  if (verified(eligibleRecipient) !== true) throw new Error("They can't get messages right now");
  if (verified(ownBlock)) throw new Error("Unblock this person before sending a message");

  let group = verified<Group | null>(existingGroup);
  if (group) {
    // An existing pair is never reopened on the server. This also protects a previous close.
    const visible = verified(await member.from("chat_groups").select("id").eq("id", group.id).maybeSingle());
    if (!visible) throw new Error("This conversation is unavailable");
    const existing = await existingMessage(member, group, sender, body);
    if (existing) return existing;
    if (group.requested_by !== sender || group.created_by !== sender) return { existing: true, group_id: group.id };
  } else {
    const follows = verified(await service.rpc("community_follows_user", { _follower: recipient, _followee: sender }));
    if (follows !== true) {
      const [allowed, verdict] = await Promise.all([
        service.rpc("crew_assert_can_post", { _uid: sender, _need_rules: false }),
        member.rpc("crew_text_verdict", { _text: body }),
      ]);
      if (allowed.error) throw new Error(allowed.error.message || "You can't send a message request right now");
      const decision = verified<{ verdict: string }>(verdict);
      if (!["ok", "flag"].includes(decision?.verdict)) throw new Error("This can't be posted. It goes against the Crew community rules.");
    }
    const opened = await service.rpc("chat_direct_open", { _me: sender, _other: recipient });
    if (opened.error) throw new Error(opened.error.message || "Could not start this conversation");
    // A composite returned by PostgREST may be wrapped as a one-row result.
    group = Array.isArray(opened.data) ? opened.data.length === 1 ? opened.data[0] : null : opened.data;
    if (!group?.id || group.kind !== "direct" || group.direct_key !== pair) throw new Error("Could not open this conversation");
    const existing = await existingMessage(member, group, sender, body);
    if (existing) return existing;
    if (group.requested_by !== sender || group.created_by !== sender) return { existing: true, group_id: group.id };
  }

  // One first-message ID per conversation, including concurrent starts from another phone.
  // Retrying a failed insert can fill the same empty pair without opening it a second time.
  const insert = await member.from("group_messages").insert({
    id: group.id, group_id: group.id, sender_id: sender, sender_role: "member", body, attachments: [],
  }).select("id").single();
  if (insert.error || !insert.data?.id) {
    // A committed response may have been lost, or another device may have submitted first.
    const existing = await existingMessage(member, group, sender, body);
    if (existing) return existing;
    throw new Error(insert.error?.message || "That message didn't send. Try again.");
  }
  return { group_id: group.id, message_id: insert.data.id, status: group.direct_status };
}
