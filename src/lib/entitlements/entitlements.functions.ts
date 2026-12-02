/**
 * The client's services and access, for the coach's screens (the Services card
 * on Summary and Billing). Reading is the admin's or the client's own coach's
 * (assertStaffReachesClient, then the service role); changing access is the
 * admin's only. Nothing here touches Stripe, a sale or a charge.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { autoFreeDecision, keepWords, type Entitlements } from "./entitlements";

async function admin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

async function isAdmin(supabase: any, userId: string): Promise<boolean> {
  const { data } = await supabase.rpc("has_role", { _user_id: userId, _role: "admin" });
  return !!data;
}

export type ClientServicesView = {
  entitlements: Entitlements;
  canManage: boolean;
  pending: { id: string; effectiveAt: string | null; note: string | null } | null;
  /** Why the automatic move to Free wouldn't happen for them today, in the admin's words (null when it would). */
  autoFree: { wouldSchedule: boolean; why: string | null; graceDays: number; enabled: boolean };
  events: Array<{ kind: string; detail: Record<string, any>; created_at: string }>;
};

export const getClientServicesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<ClientServicesView> => {
    const { supabase, userId } = context as any;
    const { assertStaffReachesClient } = await import("@/lib/staff-client-access.server");
    await assertStaffReachesClient(supabase, userId, data.clientId);
    const db = await admin();
    const { loadEntitlements, loadAutoFreeSettings, pendingAutoFree, winnipegToday } = await import("./entitlements.server");
    const [ent, settings, pending, manage, events] = await Promise.all([
      loadEntitlements(db, data.clientId),
      loadAutoFreeSettings(db),
      pendingAutoFree(db, data.clientId),
      isAdmin(supabase, userId),
      db.from("client_access_events").select("kind, detail, created_at").eq("client_id", data.clientId).order("created_at", { ascending: false }).limit(10),
    ]);
    if (!ent) throw new Error("Client not found");
    const d = autoFreeDecision(ent, settings, winnipegToday());
    return {
      entitlements: ent,
      canManage: manage,
      pending: pending ? { id: pending.id, effectiveAt: pending.effective_at, note: pending.note } : null,
      autoFree: { wouldSchedule: d.action === "schedule", why: d.action === "keep" ? keepWords(d.why) : null, graceDays: settings.graceDays, enabled: settings.enabled },
      events: (events.data ?? []) as ClientServicesView["events"],
    };
  });

export const setClientAccessFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        clientId: z.string().uuid(),
        mode: z.enum(["complimentary", "keep_access", "automatic"]),
        reason: z.string().trim().max(500).nullable().optional(),
        endsOn: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
          .optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;
    if (!(await isAdmin(supabase, userId))) throw new Error("Only the admin changes a client's access.");
    const db = await admin();
    const { setAccessOverride, endAccessOverride, winnipegToday } = await import("./entitlements.server");
    if (data.endsOn && data.endsOn < winnipegToday()) throw new Error("Pick an end date from today on.");
    if (data.mode === "automatic") {
      const res = await endAccessOverride(db, data.clientId, userId);
      // back to automatic: if their paid access already ended, the move to Free is scheduled now (after the grace days)
      const { scheduleAutoFreeIfDue } = await import("./entitlements.server");
      const scheduled = await scheduleAutoFreeIfDue(db, data.clientId, "access back to automatic").catch(() => "none");
      return { ...res, scheduled: scheduled === "scheduled" };
    }
    return setAccessOverride(db, data.clientId, { mode: data.mode, reason: data.reason ?? null, endsOn: data.endsOn ?? null, actor: userId });
  });
