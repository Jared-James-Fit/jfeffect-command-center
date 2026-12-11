import type { SupabaseClient } from "@supabase/supabase-js";
import type { CrewThread } from "./crew-chats";
import { OWNER_PERSONAL } from "./linked-owner";

type Context = { userId: string; supabase: SupabaseClient };
export type CrewStartInput = { requestId: string; name: string | null; userIds: string[] };
type CreatedThread = Omit<CrewThread, "last"> & { last: Omit<NonNullable<CrewThread["last"]>, "attachments"> | null };
export type CrewStartResult = { group_id: string; invited: string[]; repeated?: boolean; thread?: CreatedThread | null };

export async function startMemberCrew(context: Context, input: CrewStartInput): Promise<CrewStartResult> {
  const users = [...new Set(input.userIds)].filter(id => id !== context.userId);
  if (!users.length) throw new Error("Pick at least one other person to invite.");
  const args = { _name: input.name || null, _invite: users };
  const db = context.supabase;
  let call = await db.rpc("crew_create_once", { ...args, _request_id: input.requestId });
  if (call.error?.code === "PGRST202" && call.error.message.includes("crew_create_once")) {
    if (context.userId === OWNER_PERSONAL) {
      const { readLinkedCrewReceipt } = await import("./crew-start-compat.server");
      const receipt = await readLinkedCrewReceipt(context, { ...input, userIds: users });
      if (receipt) return withVisibleThread(db, receipt);
    }
    call = await db.rpc("crew_create", args);
    if (call.error?.code === "42501" && call.error.message === "Group chats here are for members" && context.userId === OWNER_PERSONAL) {
      // The legacy function mistakes the linked athlete's public coach badge for
      // a staff role. Only this exact denial enters the verified member path.
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { createLinkedCrew } = await import("./crew-start-compat.server");
      const result = await createLinkedCrew(context, supabaseAdmin, { ...input, userIds: users });
      return withVisibleThread(db, result);
    }
  }
  if (call.error) throw new Error(call.error.message);
  if (!call.data?.group_id || !Array.isArray(call.data.invited)) throw new Error("Couldn’t verify the new chat. Try again.");
  return withVisibleThread(db, call.data);
}

async function withVisibleThread(db: SupabaseClient, result: CrewStartResult): Promise<CrewStartResult> {
  // Use the member's own inbox to return the saved name and membership counts.
  // The client can also open a newly confirmed group while the inbox refreshes.
  const { data } = await db.rpc("chat_crew_threads");
  const thread = Array.isArray(data) ? data.find((row: CrewThread) => row.group_id === result.group_id) : null;
  if (result.repeated && (!thread || thread.status !== "joined")) throw new Error("This chat is no longer in your inbox.");
  if (!thread) return { ...result, thread: null };
  if (thread.last) {
    const { attachments: _attachments, ...preview } = thread.last;
    return { ...result, thread: { ...thread, last: preview } };
  }
  return { ...result, thread };
}
