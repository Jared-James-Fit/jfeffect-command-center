import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { accessForShell } from "@/lib/native-purchases";
import { povTargetInput } from "./pov-target";

export const getPovAccess = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => povTargetInput.parse(input))
  .handler(async ({ context, data }) => {
    const { requirePovTarget } = await import("./require-pov-target.server");
    const tier = await requirePovTarget(context, data);
    const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
    const { digitalPaidAllowedFor } = await import("@/lib/native-purchases.server");
    const { readTargetLifecycleStatus } = await import("./pov-lifecycle.server");
    const [{ data: member, error }, paidAllowed, lifecycle] = await Promise.all([
      db.from("app_members").select("id,account_type,status,subscription_status,stripe_subscription_id,manual_access_override,manual_access_disabled,access_end_date,in_grace,cancel_at,current_period_end,is_admin_sandbox")
        .eq("user_id", tier.userId).maybeSingle(),
      digitalPaidAllowedFor(tier.userId),
      readTargetLifecycleStatus(db, tier.userId),
    ]);
    if (error) throw new Error(error.message);
    const grants = member
      ? await db.from("member_access").select("access_level_key,active,expires_at").eq("member_id", member.id).eq("active", true)
      : { data: [], error: null };
    if (grants.error) throw new Error(grants.error.message);
    return { tier, member, paidAllowed, lifecycle, access: accessForShell(grants.data ?? [], paidAllowed) };
  });

export const getPovProgramHistory = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => povTargetInput.parse(input))
  .handler(async ({ context, data }) => {
    const { requirePovTarget } = await import("./require-pov-target.server");
    const target = await requirePovTarget(context, data);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { readPovProgramHistory } = await import("./program-history.server");
    return readPovProgramHistory(supabaseAdmin, target.clientId, target.userId);
  });
