import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function assertAdmin(supabase: any, userId: string) {
  const { data } = await supabase.from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle();
  if (!data) throw new Error("Forbidden: admin only");
}

export const listBusinessesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: orgs } = await supabaseAdmin.from("organizations").select("id, name, kind, status, is_test, plan_key, created_at").neq("kind", "jf_effect").order("created_at", { ascending: false });
    const ids = (orgs ?? []).map((o: any) => o.id);
    const [{ data: coaches }, { data: clients }] = await Promise.all([
      ids.length ? supabaseAdmin.from("coaches").select("org_id").in("org_id", ids).eq("archived", false) : Promise.resolve({ data: [] as any[] }),
      ids.length ? supabaseAdmin.from("clients").select("org_id").in("org_id", ids) : Promise.resolve({ data: [] as any[] }),
    ]);
    const count = (rows: any[] | null, id: string) => (rows ?? []).filter((r) => r.org_id === id).length;
    return (orgs ?? []).map((o: any) => ({ ...o, coaches: count(coaches, o.id), clients: count(clients, o.id) }));
  });

/** Create a coaching business with its owner (who gets a one-time setup link) and, optionally, a plan. */
export const createBusinessFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ name: z.string().trim().min(2).max(120), ownerName: z.string().trim().min(2).max(120), ownerEmail: z.string().trim().email().max(200), redirectTo: z.string().url() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const email = data.ownerEmail.toLowerCase();
    const { data: dup } = await supabaseAdmin.from("coaches").select("id").ilike("email", email).maybeSingle();
    if (dup) throw new Error("That person is already a coach");
    const { data: link, error: lErr } = await supabaseAdmin.auth.admin.generateLink({
      type: "invite", email, options: { redirectTo: data.redirectTo, data: { invite_role: "coach", full_name: data.ownerName } } as any,
    });
    if (lErr) throw new Error(lErr.message);
    const ownerId = (link as any)?.user?.id as string | undefined;
    if (!ownerId) throw new Error("Couldn't create the owner's login");
    const { data: orgId, error } = await (context.supabase as any).rpc("admin_business_create", { _name: data.name, _owner: ownerId, _is_test: false });
    if (error) throw new Error(error.message);
    const { data: coach, error: cErr } = await supabaseAdmin.from("coaches")
      .insert({ full_name: data.ownerName, email, status: "Pending Invite", org_id: orgId, user_id: ownerId } as any).select("id").single();
    if (cErr) throw new Error(cErr.message);
    // the invite names the coach row in the login's metadata, so accepting activates it
    await supabaseAdmin.auth.admin.updateUserById(ownerId, { user_metadata: { invite_role: "coach", full_name: data.ownerName, coach_id: coach.id } });
    return { orgId: orgId as string, url: (link as any)?.properties?.action_link as string };
  });
