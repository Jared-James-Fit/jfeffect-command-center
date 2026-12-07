import { clientSetupScope } from "./client-setup-scope.server";
import { allowedGroup, canManageOwnedGroup } from "./group-workspace-scope";

type Context = Parameters<typeof clientSetupScope>[0];

/** Defense in depth for server operations while the group RLS migration is
 * staged. Raw database access still requires the corresponding RLS fix. */
export async function requireStaffGroup(ctx: Context, id: string, action: "manage" | "post") {
  const scope = await clientSetupScope(ctx);
  const result = await ctx.supabase.from("chat_groups").select("id,created_by,kind,archived,permission_mode").eq("id", id).eq("kind", "group").maybeSingle();
  if (result.error || !result.data) throw new Error("Group unavailable.");
  const group = result.data;
  const memberships = await ctx.supabase.from("chat_group_members").select("group_id,role").eq("group_id", id).eq("user_id", ctx.userId);
  if (memberships.error) throw new Error("Group unavailable.");
  const mine = memberships.data ?? [];
  const manage = canManageOwnedGroup(group, ctx.userId, mine, scope.admin);
  if (action === "manage" && !manage) throw new Error("You cannot manage this group.");
  if (action === "post" && (!allowedGroup(group, ctx.userId, mine, scope.admin) || group.archived || group.permission_mode === "read_only" || (group.permission_mode === "admins_only" && !manage))) throw new Error("You cannot post to this group.");
  return scope;
}

export async function requireOwnGroupRecipients(ctx: Context, users: string[]) {
  const scope = await clientSetupScope(ctx);
  const ids = [...new Set(users)].filter(id => id !== ctx.userId);
  if (scope.admin || !ids.length) return;
  const allowed = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const {data,error} = await ctx.supabase.from("clients").select("user_id").eq("assigned_coach_id", scope.coachId).eq("archived", false).eq("service_tier", "coaching").in("user_id", ids.slice(i,i+100)).not("status", "in", "(Archived,Deleted,Deactivated,Inactive,Suspended,Cancelled,Lead,Member,Paused)");
    if (error) throw new Error("Couldn't verify group recipients.");
    for (const row of data ?? []) if (row.user_id) allowed.add(row.user_id);
  }
  if (ids.some(id => !allowed.has(id))) throw new Error("Only clients on your roster can be added. Ask your team admin to share a team group.");
}
