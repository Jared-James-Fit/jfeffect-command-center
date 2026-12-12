import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * May this login accept this coach invite? Only a pending, unarchived invite,
 * and only one sent to this login (or to nobody yet). Everything else is the
 * admin's call: setting the coach Active again, or sending a new invite.
 */
export function coachInviteAcceptable(
  coach: { status?: string | null; archived?: boolean | null; user_id?: string | null },
  userId: string,
): boolean {
  if (coach.archived) return false;
  if (coach.status !== "Pending Invite") return false;
  return !coach.user_id || coach.user_id === userId;
}

async function assertAdmin(supabase: any, userId: string) {
  const { data, error } = await supabase
    .from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Forbidden: admin only");
}

export const inviteCoach = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      coachId: z.string().uuid(),
      redirectTo: z.string().url(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await assertAdmin(supabase, userId);

    const { data: coach, error } = await supabase
      .from("coaches").select("id, email, full_name, user_id, onboarding").eq("id", data.coachId).eq("archived", false).not("status", "in", "(Archived,Deleted)").single();
    if (error) throw new Error(error.message);
    if (coach?.onboarding) throw new Error("Use access setup to manage this invitation.");
    if (!coach?.email) throw new Error("Coach has no email");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { assertTeamAdmin, guardTeamTarget } = await import("./team-lifecycle.server");
    await assertTeamAdmin(context);
    await guardTeamTarget(context, coach.user_id);
    if (!coach.user_id) {
      const { assertEmailFreeForStaffInvite } = await import("./setup-link-guard.server");
      await assertEmailFreeForStaffInvite(supabaseAdmin, coach.email);
    }

    const { data: invited, error: inviteErr } =
      await supabaseAdmin.auth.admin.inviteUserByEmail(coach.email, {
        redirectTo: data.redirectTo,
        data: { full_name: coach.full_name, coach_id: coach.id, invite_role: "coach" },
      });

    let userIdAssigned: string | null = coach.user_id ?? null;
    if (inviteErr) {
      // Only the already-linked coach can receive recovery. A conflicting email needs an admin decision.
      if (!coach.user_id) throw new Error(inviteErr.message);
      const { data: target } = await supabaseAdmin.auth.admin.getUserById(coach.user_id);
      if (target?.user?.email?.toLowerCase() !== coach.email.toLowerCase()) throw new Error("This login no longer matches the coach email.");
      const { error: resetErr } = await supabaseAdmin.auth.resetPasswordForEmail(
        coach.email, { redirectTo: data.redirectTo },
      );
      if (resetErr) throw new Error(resetErr.message);
    } else if (invited.user) {
      userIdAssigned = invited.user.id;
    }

    const patch: any = { status: "Pending Invite" };
    if (userIdAssigned) patch.user_id = userIdAssigned;
    const { error: updateError } = await supabaseAdmin.from("coaches").update(patch)
      .eq("id", coach.id).eq("archived", false).not("status", "in", "(Archived,Deleted)").select("id").single();
    if (updateError) throw new Error("Coach access changed. Refresh the team roster.");

    return { ok: true };
  });

// Generate a copy-able setup link (no email) — useful before email domain is configured.
export const getCoachSetupLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ coachId: z.string().uuid(), redirectTo: z.string().url() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await assertAdmin(supabase, userId);
    const { data: coach, error } = await supabase
      .from("coaches").select("id, email, user_id, onboarding").eq("id", data.coachId).eq("archived", false).not("status", "in", "(Archived,Deleted)").single();
    if (error) throw new Error(error.message);
    if (coach?.onboarding) throw new Error("Use access setup to manage this invitation.");
    if (!coach?.email) throw new Error("Coach has no email");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { assertTeamAdmin, guardTeamTarget } = await import("./team-lifecycle.server");
    await assertTeamAdmin(context);
    await guardTeamTarget(context, coach.user_id);
    if (!coach.user_id) {
      const { assertEmailFreeForStaffInvite } = await import("./setup-link-guard.server");
      await assertEmailFreeForStaffInvite(supabaseAdmin, coach.email);
    }
    if (coach.user_id) {
      const { data: target } = await supabaseAdmin.auth.admin.getUserById(coach.user_id);
      if (target?.user?.email?.toLowerCase() !== coach.email.toLowerCase()) throw new Error("This login no longer matches the coach email.");
    }
    const linkType = coach.user_id ? "magiclink" : "invite";
    const { data: link, error: lErr } = await supabaseAdmin.auth.admin.generateLink({
      type: linkType as any,
      email: coach.email,
      options: {
        redirectTo: data.redirectTo,
        data: { coach_id: coach.id, invite_role: "coach" },
      } as any,
    });
    if (lErr) throw new Error(lErr.message);
    return { url: (link as any)?.properties?.action_link as string };
  });

// Called from the client after a coach signs in (via /setup) to link their
// auth user to the coach row and grant the 'coach' role.
export const acceptCoachInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId, claims } = context;
    const meta = (claims?.user_metadata ?? {}) as Record<string, any>;
    const coachId: string | undefined = meta.coach_id;
    if (!coachId) return { ok: false, reason: "no_coach_metadata" as const };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Verify the coach row matches the user's email.
    const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(userId);
    const email = authUser?.user?.email?.toLowerCase();
    if (!email) throw new Error("Missing email on auth user");

    const { data: coach, error: cErr } = await supabaseAdmin
      .from("coaches").select("id, email, user_id, status, archived, onboarding").eq("id", coachId).single();
    if (cErr) throw new Error(cErr.message);
    if (coach.onboarding) return { ok: false, reason: "not_pending" as const };
    if (!authUser?.user?.email_confirmed_at || coach.email?.toLowerCase() !== email) throw new Error("Coach email mismatch");
    // Only a pending invite is accepted. The invite's coach_id stays in the login's metadata
    // for good, so without this a suspended or archived coach could call this again and put
    // themselves back to Active with the coach role. Access comes back only when the admin
    // sets the coach Active or sends a new invite (coaches_access_follows_status).
    if (!coachInviteAcceptable(coach, userId)) return { ok: false, reason: "not_pending" as const };

    // Compare and activate in one write. The database trigger owns the coach role.
    const activation = await supabaseAdmin.from("coaches").update({
      user_id: userId,
      status: "Active",
      last_login_at: new Date().toISOString(),
    }).eq("id", coachId).eq("archived", false).eq("status", "Pending Invite")
      .is("onboarding", null).or(`user_id.is.null,user_id.eq.${userId}`).select("id").maybeSingle();
    if (activation.error) throw new Error(activation.error.message);
    if (!activation.data) return { ok: false, reason: "not_pending" as const };
    if (authUser?.user?.app_metadata?.account_kind === "staff") {
      const personal = await supabaseAdmin.from("user_roles").delete().eq("user_id", userId).eq("role", "client");
      if (personal.error) throw new Error(personal.error.message);
    }

    return { ok: true };
  });

export const assignClientToCoach = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      clientId: z.string().uuid(),
      coachId: z.string().uuid().nullable(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await assertAdmin(supabase, userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // Same path as Manage account: a member assigned to a coach becomes their coaching
    // client (tier, roster and access together, one transaction, audited), never a
    // coach label on a member's row.
    const { assignCoachThroughManage } = await import("@/lib/accounts/manage-account.server");
    const { linkSigningKey } = await import("@/lib/link-signing-key.server");
    await assignCoachThroughManage({ supabase, userId }, supabaseAdmin, data.clientId, data.coachId, linkSigningKey() ?? "");

    await supabaseAdmin.from("client_activity_log").insert({
      client_id: data.clientId,
      actor_user_id: userId,
      actor_role: "admin",
      action: data.coachId ? "coach_assigned" : "coach_unassigned",
      details: { coach_id: data.coachId } as any,
    });
    return { ok: true };
  });

export const setCoachStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      coachId: z.string().uuid(),
      status: z.enum(["Active", "Inactive", "Pending Invite", "Suspended", "Archived"]),
      archived: z.boolean().optional(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await assertAdmin(supabase, userId);
    if (data.status === "Archived" || data.archived === true) {
      const { changeLifecycle } = await import("./team-lifecycle.server");
      await changeLifecycle(context, {kind:"coach",id:data.coachId}, "archive");
      return { ok: true };
    }
    const { guardTeamTarget, assertTeamAdmin } = await import("./team-lifecycle.server");
    await assertTeamAdmin(context);
    const {data: coach,error:loadError} = await supabase.from("coaches").select("user_id,updated_at")
      .eq("id",data.coachId).eq("archived",false).not("status","in","(Archived,Deleted)").single();
    if (loadError) throw new Error("Open the team directory to manage this coach.");
    await guardTeamTarget(context,coach.user_id);
    const {error} = await supabase.from("coaches").update({status:data.status})
      .eq("id",data.coachId).eq("updated_at",coach.updated_at).eq("archived",false).select("id").single();
    if (error) throw new Error("Coach access changed. Refresh the team directory.");
    return { ok: true };
  });