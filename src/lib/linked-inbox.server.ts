// Messaging-only delegation for the owner's two verified logins.
// The personal login reads and answers the staff login's coaching chats
// through these helpers, never through a peer session or broader RLS.
export const OWNER_STAFF = "0076110b-cd9c-4459-9ac4-42df8bee5ca5";
export const OWNER_PERSONAL = "3d502a48-303a-48cd-97d6-fad7ca5cc7e3";

/** The staff login this caller may act for, or a thrown refusal. Fails closed. */
export async function linkedStaffFor(context: { supabase: any; userId: string }): Promise<string> {
  if (context.userId !== OWNER_PERSONAL) throw new Error("Not allowed");
  // Verifies the admin-managed link, MFA on this session, both logins active,
  // confirmed, not banned or pending deletion (linked_messaging_preference_peer).
  const { data, error } = await context.supabase.rpc("linked_messaging_preference_peer");
  if (error || data !== OWNER_STAFF) throw new Error("Not allowed");
  return OWNER_STAFF;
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
