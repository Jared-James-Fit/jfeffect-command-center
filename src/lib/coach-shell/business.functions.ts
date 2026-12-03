import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** The caller's business, only when they hold this permission in it (the database decides). */
async function businessWith(supabase: any, key: string): Promise<{ org_id: string }> {
  const { data, error } = await supabase.rpc("my_business");
  if (error) throw new Error(error.message);
  const b = data as { org_id: string; kind: string; permissions: Record<string, boolean> } | null;
  if (!b || b.kind === "jf_effect" || !b.permissions?.[key]) throw new Error("Not allowed");
  return b;
}

/** Members and clients of the caller's own business. */
export const listBusinessTeamFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase } = context;
    const b = await businessWith(supabase, "clients.manage").catch(async () => businessWith(supabase, "members.manage"));
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: coaches }, { data: members }, { data: clients }] = await Promise.all([
      supabaseAdmin.from("coaches").select("id, user_id, full_name, email, status, archived").eq("org_id", b.org_id),
      supabaseAdmin.from("organization_members").select("user_id, role, status, permissions").eq("org_id", b.org_id),
      supabaseAdmin.from("clients").select("id, full_name, assigned_coach_id").eq("org_id", b.org_id).eq("archived", false).order("full_name"),
    ]);
    return { orgId: b.org_id, coaches: coaches ?? [], members: members ?? [], clients: clients ?? [] };
  });

/** Add a coach to the caller's business and return their one-time setup link. */
export const addBusinessCoachFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ fullName: z.string().trim().min(2).max(120), email: z.string().trim().email().max(200), redirectTo: z.string().url() }).parse(i))
  .handler(async ({ data, context }) => {
    const b = await businessWith(context.supabase, "members.manage");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const email = data.email.toLowerCase();
    const { data: exists } = await supabaseAdmin.from("coaches").select("id").ilike("email", email).maybeSingle();
    if (exists) throw new Error("That person is already a coach");
    const { data: coach, error } = await supabaseAdmin.from("coaches")
      .insert({ full_name: data.fullName, email, status: "Pending Invite", org_id: b.org_id } as any).select("id").single();
    if (error) throw new Error(error.message);
    const { data: link, error: lErr } = await supabaseAdmin.auth.admin.generateLink({
      type: "invite", email,
      options: { redirectTo: data.redirectTo, data: { coach_id: coach.id, invite_role: "coach", full_name: data.fullName } } as any,
    });
    if (lErr) throw new Error(lErr.message);
    return { url: (link as any)?.properties?.action_link as string };
  });

export const setBusinessMemberFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ orgId: z.string().uuid(), userId: z.string().uuid(), role: z.enum(["admin", "coach"]).optional(), permissions: z.record(z.string(), z.boolean()).optional() }).parse(i))
  .handler(async ({ data, context }) => {
    const { error } = await (context.supabase as any).rpc("org_member_set", { _org: data.orgId, _user: data.userId, _role: data.role ?? null, _permissions: data.permissions ?? null });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const transferClientFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ clientId: z.string().uuid(), toCoach: z.string().uuid(), keepPrevious: z.boolean().default(false) }).parse(i))
  .handler(async ({ data, context }) => {
    const { error } = await (context.supabase as any).rpc("org_transfer_client", { _client: data.clientId, _to_coach: data.toCoach, _keep_previous_as_additional: data.keepPrevious });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const setAdditionalCoachFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ clientId: z.string().uuid(), coachId: z.string().uuid(), on: z.boolean() }).parse(i))
  .handler(async ({ data, context }) => {
    const { error } = await (context.supabase as any).rpc("org_client_coach_set", { _client: data.clientId, _coach: data.coachId, _on: data.on });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/** A coach's own onboarding answers (bio, specialties) and the finished stamp. */
export const saveCoachOnboardingFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ bio: z.string().trim().max(600).default(""), specialties: z.array(z.string().trim().max(40)).max(8).default([]), finish: z.boolean().default(false) }).parse(i))
  .handler(async ({ data, context }) => {
    const { data: biz, error: e1 } = await (context.supabase as any).rpc("my_business");
    if (e1) throw new Error(e1.message);
    if (!biz?.coach_id) throw new Error("Not a coach");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const patch: Record<string, unknown> = { bio: data.bio || null, specialties: data.specialties };
    if (data.finish) patch.onboarded_at = new Date().toISOString();
    const { error } = await supabaseAdmin.from("coaches").update(patch as any).eq("id", biz.coach_id).eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
