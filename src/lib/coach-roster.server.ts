import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { contactValues, changeAccountInvitation } from "@/lib/account-onboarding.server";
import type { RosterBoard, RosterDecision } from "./coach-roster";

type Context = { userId: string; supabase: typeof supabaseAdmin };
export async function assertRosterCaller(ctx: Context) {
  // Check actual roles, not the admin-view simulation, and verify MFA through
  // the caller's own authenticated connection. SQL rechecks team membership.
  const { data: roles, error } = await ctx.supabase.from("user_roles").select("role").eq("user_id", ctx.userId);
  if (error) throw new Error("Could not verify coaching access");
  const role = roles?.some(r => r.role === "admin") ? "admin" : roles?.some(r => r.role === "coach") ? "coach" : null;
  if (!role) throw new Error("Coaching access required");
  const verified = await ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: role });
  if (verified.error || !verified.data) throw new Error("Confirm your sign-in before managing the roster");
}
async function rpc<T>(ctx: Context, name: string, args: Record<string, unknown> = {}): Promise<T> {
  await assertRosterCaller(ctx);
  // New RPC types are generated after deployment. The actor comes only from auth.
  const { data, error } = await (supabaseAdmin as any).rpc(name, { _actor: ctx.userId, ...args });
  if (error) {
    if (["PGRST202","42883"].includes(error.code)) throw new Error("Team roster update is not available yet.");
    throw new Error(error.message);
  }
  return data as T;
}
export function readRoster(ctx: Context) {
  return rpc<RosterBoard>(ctx, "jf_roster_board");
}
export async function createRosterClient(ctx: Context, data: { id: string; name: string; email?: string; phone?: string; coachingType: string; invite: boolean }) {
  const { invite, ...fields } = data;
  const result = await rpc<{ id: string; existing: boolean }>(ctx, "jf_roster_create_client", { _fields: { ...fields, ...contactValues(fields) } });
  if (!invite || result.existing) return { ...result, invitation: "not_requested" as const };
  // Recheck the actor and the newly created record immediately before delivery.
  // Duplicate contacts never trigger an invitation or a reassignment.
  try {
    const board = await readRoster(ctx);
    if (!board.clients.some(c => c.id === result.id && c.coachId === board.selfCoachId)) throw new Error("Roster changed");
    const sent = await changeAccountInvitation({ kind: "client", id: result.id }, "send");
    return { ...result, invitation: sent.sent ? "sent" as const : "failed" as const };
  } catch {
    return { ...result, invitation: "failed" as const };
  }
}
export function requestHandoff(ctx: Context, clientId: string, coachId: string) {
  return rpc<RosterDecision>(ctx, "jf_roster_request", { _client: clientId, _to: coachId });
}
export function decideHandoff(ctx: Context, requestId: string, action: "accept" | "decline" | "cancel") {
  return rpc<RosterDecision>(ctx, "jf_roster_decide", { _id: requestId, _action: action });
}
