// Messaging-only delegation for the owner's two verified logins.
// The personal login reads and answers the staff login's coaching chats
// through these helpers, never through a peer session or broader RLS.
import { OWNER_STAFF, OWNER_PERSONAL } from "./linked-owner";
export { OWNER_STAFF, OWNER_PERSONAL } from "./linked-owner";

type LinkedContext = { supabase: any; userId: string };

/** Use a peer only inside the messenger capability, never as the caller's role. */
export async function linkedMessengerPeer(context: LinkedContext): Promise<string> {
  const peer = context.userId === OWNER_PERSONAL ? OWNER_STAFF :
    context.userId === OWNER_STAFF ? OWNER_PERSONAL : null;
  if (!peer) throw new Error("Not allowed");
  const { data, error } = await context.supabase.rpc("linked_messaging_preference_peer");
  if (error || data !== peer) throw new Error("Not allowed");
  return peer;
}

/** Work delegation is only from the verified personal account to staff. */
export async function linkedStaffFor(context: LinkedContext): Promise<string> {
  if (context.userId !== OWNER_PERSONAL) throw new Error("Not allowed");
  return linkedMessengerPeer(context);
}

/** A coaching chat the staff login may answer: a real client, not the personal login's own chat. */
export async function assertWorkChat(db: any, clientId: string) {
  const { data, error } = await db.from("clients").select("id, user_id, archived").eq("id", clientId).maybeSingle();
  if (error || !data || data.archived || data.user_id === OWNER_PERSONAL || data.user_id === OWNER_STAFF) throw new Error("Not allowed");
  let deletion = db.from("account_deletions").select("id").eq("status", "pending");
  deletion = data.user_id ? deletion.or(`client_id.eq.${clientId},user_id.eq.${data.user_id}`) : deletion.eq("client_id", clientId);
  const { data: del, error: deletionError } = await deletion.limit(1);
  if (deletionError) throw new Error("Could not verify chat access");
  if (del?.length) throw new Error("This account is pending deletion");
  return data;
}

export function isLinkedWorkUpload(path: string, clientId: string, actor: string): boolean {
  const prefix = `${clientId}/linked-${actor}-`;
  return path.startsWith(prefix) && /^[0-9a-z-]+\.[0-9a-z]{1,12}$/i.test(path.slice(prefix.length));
}

/** The verified link is also the boundary for push delivery outside a web session. */
export async function linkedPushPeer(db: any, recipient: string, sender: string | null): Promise<string | null> {
  const peer = recipient === OWNER_STAFF ? OWNER_PERSONAL : recipient === OWNER_PERSONAL ? OWNER_STAFF : null;
  if (!peer || peer === sender) return null;
  const [link, role, deletion, recipientAccount, peerAccount] = await Promise.all([
    db.from("community_profiles").select("same_person_as").eq("user_id", OWNER_STAFF).maybeSingle(),
    db.from("user_roles").select("user_id").eq("user_id", OWNER_STAFF).eq("role", "admin").maybeSingle(),
    db.from("account_deletions").select("id").in("user_id", [recipient, peer]).eq("status", "pending").limit(1),
    db.auth.admin.getUserById(recipient),
    db.auth.admin.getUserById(peer),
  ]);
  if (link.error || role.error || deletion.error || recipientAccount.error || peerAccount.error ||
      link.data?.same_person_as !== OWNER_PERSONAL || !role.data || deletion.data?.length) return null;
  const active = (account: any) =>
    !!account?.confirmed_at && !account.is_anonymous && !account.deleted_at &&
    (!account.banned_until || Date.parse(account.banned_until) <= Date.now());
  if (!active(recipientAccount.data?.user) || !active(peerAccount.data?.user)) return null;
  const status = await db.rpc("user_is_active", { _user_id: OWNER_PERSONAL });
  return !status.error && status.data === true ? peer : null;
}
