import { povTargetInput } from "@/lib/pov/pov-target";
/**
 * Premium (premium.ts): whether the signed-in person has it, the admin's
 * complimentary grant, and the Cleo inbox. No purchase path in the app. In the
 * iPhone app a self-serve member never has Premium, whatever they hold
 * (option B, native-purchases.ts: nothing digital bought outside the app is
 * unlocked in it); coaching clients and staff keep it, the web is unchanged.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { CLEO_WELCOME, PREMIUM_KEY, type CleoInboxItem } from "./premium";

async function assertAdmin(supabase: any, userId: string) {
  const { data } = await supabase.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (!data) throw new Error("Only the owner can grant Premium.");
}

/** Option B: Premium is off for a self-serve member's requests from the iPhone app. */
async function premiumAllowedHere(userId: string): Promise<boolean> {
  const { digitalPaidAllowedFor } = await import("@/lib/native-purchases.server");
  return digitalPaidAllowedFor(userId);
}

/** The signed-in person's own Premium (my_premium(): never anyone else's). */
export const getMyPremium = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ premium: boolean }> => {
    const { supabase, userId } = context as any;
    if (!(await premiumAllowedHere(userId))) return { premium: false };
    const { data, error } = await supabase.rpc("my_premium");
    if (error) return { premium: false };
    return { premium: data === true };
  });

/** Whether this member may start self-serve nutrition automation on this device. */
export const getMyNutritionPlanningAccess = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ viewAsClientId: z.string().uuid().nullish(), pov: povTargetInput.nullish() }).parse(d ?? {}))
  .handler(async ({ data, context }): Promise<{ premium: boolean }> => {
    const { eligiblePlanningMember, readRoadmapClient } = await import("./member-planning.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    if (data?.pov) {
      const { requirePovTarget } = await import("@/lib/pov/require-pov-target.server");
      const target = await requirePovTarget(context, data.pov);
      return { premium: !!(await eligiblePlanningMember(supabaseAdmin, target.userId)) };
    }
    if (data?.viewAsClientId) {
      const { canViewClient } = await import("@/lib/client-pov.server");
      if (!(await canViewClient(context.supabase, context.userId, data.viewAsClientId))) throw new Error("Forbidden");
      const athlete = await readRoadmapClient(supabaseAdmin, data.viewAsClientId);
      return { premium: athlete?.service_tier === "self_serve" };
    }
    return { premium: !!(await eligiblePlanningMember(supabaseAdmin, context.userId)) };
  });

/** Admin only: Premium on or off for a member, as complimentary (there's nothing to buy yet). */
export const setComplimentaryPremium = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ memberId: z.string().uuid(), on: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;
    await assertAdmin(supabase, userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = supabaseAdmin as any;
    const { data: member } = await db.from("app_members").select("id, user_id").eq("id", data.memberId).maybeSingle();
    if (!member) throw new Error("That member isn't there any more.");
    const { data: existing } = await db
      .from("member_access")
      .select("id")
      .eq("member_id", member.id)
      .eq("access_level_key", PREMIUM_KEY)
      .maybeSingle();
    if (existing) {
      const { error } = await db.from("member_access").update({ active: data.on, expires_at: null, notes: data.on ? "Complimentary Premium" : "Premium removed" }).eq("id", existing.id);
      if (error) throw new Error(error.message);
    } else if (data.on) {
      const { error } = await db.from("member_access").insert({ member_id: member.id, access_level_key: PREMIUM_KEY, source: "admin_grant", active: true, notes: "Complimentary Premium" });
      if (error) throw new Error(error.message);
    }
    if (data.on && member.user_id) {
      // Cleo says hello once (the inbox keeps one welcome per person)
      await db
        .from("cleo_inbox_messages")
        .upsert({ user_id: member.user_id, kind: "welcome", period_key: "", title: CLEO_WELCOME.title, body: CLEO_WELCOME.body, cards: [] }, { onConflict: "user_id,kind,period_key", ignoreDuplicates: true });
    }
    return { ok: true, premium: data.on };
  });

/** The Premium member's own Cleo inbox, newest first (RLS: their own rows). */
export const listMyCleoInbox = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => z.object({ pov: povTargetInput.nullish() }).parse(v ?? {}))
  .handler(async ({ data: input, context }): Promise<{ premium: boolean; items: CleoInboxItem[] }> => {
    const { requirePovTarget } = await import("@/lib/pov/require-pov-target.server");
    const target = input.pov ? await requirePovTarget(context, input.pov) : null;
    const userId = target?.userId ?? context.userId;
    if (!(await premiumAllowedHere(userId))) return { premium: false, items: [] };
    const db = target ? (await import("@/integrations/supabase/client.server")).supabaseAdmin as any : context.supabase;
    const { data: premium } = target
      ? await db.rpc("premium_active", { _user_id: userId })
      : await db.rpc("my_premium");
    if (premium !== true) return { premium: false, items: [] };
    const { data, error } = await db
      .from("cleo_inbox_messages")
      .select("id, kind, title, body, cards, created_at, read_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(30);
    if (error) throw new Error(error.message);
    return { premium: true, items: (data ?? []) as CleoInboxItem[] };
  });

export const markCleoInboxRead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ ids: z.array(z.string().uuid()).max(50) }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;
    if (!data.ids.length) return { ok: true };
    const { error } = await supabase.from("cleo_inbox_messages").update({ read_at: new Date().toISOString() }).in("id", data.ids).eq("user_id", userId).is("read_at", null);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
