/**
 * The coach's Leads (coaching-leads.ts): every application with its AI read
 * and texts, the unfinished ones, and the few things the coach does from a
 * lead (copy, mark texted, follow up, call booked, not a fit, write again).
 * Admin only; the AI itself only ever runs in the background
 * (coaching-leads.server.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertAdminView } from "@/lib/permissions.server";
import { chunk, fetchAllPages } from "@/lib/supabase-paginate";
import { LEAD_WAITING_DAYS, LEAD_INSTRUCTIONS_MAX, leadNeeds, type LeadApplication, type LeadDraft, type LeadReplyRow } from "@/lib/coaching-leads";

async function assertAdmin(ctx: any, linkedWork?: boolean) {
  if (linkedWork) {
    const { linkedCoachingWork } = await import("@/lib/coaching-work-access.server");
    await linkedCoachingWork(ctx);
    return;
  }
  const { data } = await ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: "admin" });
  if (!data) throw new Error("Admin required");
}

async function admin(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

async function assertInboxLead(db: any, id: string) {
  const { data, error } = await db.from("coaching_applications")
    .select("status,call_status,created_at,is_test,follow_up_at").eq("id", id).maybeSingle();
  if (error || !data || !leadNeeds(data)) throw new Error("This lead is no longer waiting in Work");
}

export type LeadsList = {
  leads: Array<{ app: LeadApplication; reply: LeadReplyRow | null }>;
  drafts: LeadDraft[];
  bookingUrl: string | null;
};

export const listLeadsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ linkedWork: z.boolean().optional() }).optional().parse(d))
  .handler(async ({ context, data }): Promise<LeadsList> => {
    if (data?.linkedWork) await assertAdmin(context, true);
    else await assertAdminView(context as any);
    const sb = await admin();
    const { LEAD_APP_COLUMNS, leadBookingUrl } = await import("@/lib/coaching-leads.server");
    const recent = new Date(Date.now() - LEAD_WAITING_DAYS * 86_400_000).toISOString();
    const [active, { data: apps, error }, { data: drafts }, bookingUrl] = await Promise.all([
      fetchAllPages<LeadApplication>((from, to) => sb.from("coaching_applications").select(LEAD_APP_COLUMNS)
        .or("is_test.is.null,is_test.eq.false").or(`created_at.gte.${recent},follow_up_at.gte.${recent}`)
        .order("created_at", { ascending: false }).order("id").range(from, to)),
      data?.linkedWork ? Promise.resolve({ data: [], error: null }) : sb
        .from("coaching_applications")
        .select(LEAD_APP_COLUMNS)
        .or("is_test.is.null,is_test.eq.false")
        .order("created_at", { ascending: false })
        .limit(60),
      data?.linkedWork ? Promise.resolve({ data: [] }) : sb
        .from("coaching_application_drafts")
        .select("id, full_name, main_goal, target_outcome, email, phone, instagram, step, updated_at, created_at")
        .is("submitted_at", null)
        .is("dismissed_at", null)
        .gte("updated_at", new Date(Date.now() - 30 * 86_400_000).toISOString())
        .order("updated_at", { ascending: false })
        .limit(20),
      leadBookingUrl(sb, null),
    ]);
    if (error) throw new Error(error.message);
    const list = [...new Map([...active, ...(apps ?? []) as LeadApplication[]].map((app) => [app.id, app])).values()];
    const replies = (await Promise.all(chunk(list.map((a) => a.id)).map(async (ids) => {
      const { data, error } = await sb.from("coaching_lead_replies")
        .select("application_id, status, brief, reply, follow_up, instructions, error, attempts, generated_at, copied_at, updated_at")
        .in("application_id", ids);
      if (error) throw new Error(error.message);
      return data ?? [];
    }))).flat() as LeadReplyRow[];
    const byId = new Map(replies.map((r) => [r.application_id, r]));
    // A draft whose person applied after all isn't unfinished (same email or phone).
    const key = (s: string | null | undefined) => String(s ?? "").trim().toLowerCase().replace(/[^\da-z@.]/g, "");
    const applied = new Set(list.flatMap((a) => [key(a.email), key(a.phone)]).filter(Boolean));
    return {
      leads: list.map((app) => ({ app, reply: byId.get(app.id) ?? null })),
      drafts: ((drafts ?? []) as any[]).filter((d) => !applied.has(key(d.email)) && !applied.has(key(d.phone))) as LeadDraft[],
      bookingUrl,
    };
  });

/** Write (or rewrite, with the coach's note) a lead's read and texts, in the background. */
export const queueLeadReplyFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ applicationId: z.string().uuid(), linkedWork: z.boolean().optional(), instructions: z.string().trim().max(LEAD_INSTRUCTIONS_MAX).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context, data.linkedWork);
    const sb = await admin();
    if (data.linkedWork) await assertInboxLead(sb, data.applicationId);
    const { error } = await sb.from("coaching_lead_replies").upsert(
      {
        application_id: data.applicationId,
        status: "pending",
        attempts: 0,
        error: null,
        instructions: data.instructions || null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "application_id" },
    );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

const ACTIONS = ["copied", "texted", "followed_up", "booked", "not_a_fit", "reopen"] as const;
export type LeadAction = (typeof ACTIONS)[number];
/** Follow up a day after the first text if they haven't booked. */
export const FOLLOW_UP_AFTER_MS = 24 * 60 * 60_000;

export const markLeadFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ applicationId: z.string().uuid(), linkedWork: z.boolean().optional(), action: z.enum(ACTIONS) }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context, data.linkedWork);
    const sb = await admin();
    if (data.linkedWork) await assertInboxLead(sb, data.applicationId);
    const now = new Date();
    if (data.action === "copied") {
      await sb.from("coaching_lead_replies").update({ copied_at: now.toISOString() }).eq("application_id", data.applicationId);
      return { ok: true };
    }
    const patch: Record<string, unknown> =
      data.action === "texted"
        ? { status: "Contacted", follow_up_at: new Date(now.getTime() + FOLLOW_UP_AFTER_MS).toISOString() }
        : data.action === "followed_up"
          ? { status: "Contacted", follow_up_at: null }
          : data.action === "booked"
            ? { call_status: "booked", follow_up_at: null }
            : data.action === "not_a_fit"
              ? { status: "Rejected", follow_up_at: null }
              : { status: "New", call_status: "not_booked", follow_up_at: null };
    const { error } = await sb
      .from("coaching_applications")
      .update({ ...patch, updated_at: now.toISOString() })
      .eq("id", data.applicationId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
