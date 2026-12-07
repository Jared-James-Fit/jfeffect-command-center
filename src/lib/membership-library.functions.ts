import { countPayloadWorkouts, listingDaysPerWeek } from "@/lib/programs/core-days";
import { createServerFn } from "@tanstack/react-start";
import { povTargetInput } from "@/lib/pov/pov-target";
import { requirePovTarget } from "@/lib/pov/require-pov-target.server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertMemberCanReadProtected } from "@/lib/jf-access.server";
import { isMemberAccessActive } from "@/lib/memberAccess";
import { assertAdminView } from "@/lib/permissions.server";

// Membership program-library access keys. A plan tagged with any of these
// is reachable by a member that holds any other key in the set — they all
// represent "this member can browse and start library programs".
const PROGRAM_LIBRARY_KEYS = new Set([
  "app_membership",
  "program_library",
  "jf_membership",
]);

// True when the member should be allowed to see/start a library plan with
// the given required access level. Combines the canonical access helper
// (which respects manual override, grace, subscription, expiry) with the
// explicit `member_access` rows, and treats the program-library keys as
// interchangeable so a `program_only` or jf_member without an explicit
// `app_membership` row can still reach membership-tagged programs.
function canAccessPlan(
  member: any,
  accessKeys: Set<string>,
  requiredKey: string,
  audienceMode: string,
): boolean {
  if (audienceMode === "all_active") return isMemberAccessActive(member);
  if (accessKeys.has(requiredKey)) return true;
  if (PROGRAM_LIBRARY_KEYS.has(requiredKey)) {
    for (const k of accessKeys) if (PROGRAM_LIBRARY_KEYS.has(k)) return true;
    // Fall back to canonical access (active subscription / manual override)
    // so newly-signed-up members aren't blocked by missing access rows.
    if (isMemberAccessActive(member)) return true;
  }
  return false;
}

async function assertAdmin(ctx: any) {
  const { supabase, userId } = ctx;
  const { data } = await supabase
    .from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle();
  if (!data) throw new Error("Admin required");
}

// every workout across the program's blocks (a multi-block program read 0 before)
const countWorkouts = (payload: any): number => countPayloadWorkouts(payload);

/**
 * Auto-create a Published Membership-Library listing (member_plans row) for
 * every template that has been shared to membership via pl_template_shares
 * but doesn't yet have a corresponding member_plans entry. Members browse
 * member_plans, so without this bridge any template shared directly via
 * pl_template_shares stays invisible on /m/plans.
 */
async function syncSharedTemplatesToLibrary(supabaseAdmin: any) {
  const { data: shares } = await supabaseAdmin
    .from("pl_template_shares")
    .select("template_id, shared_version")
    .eq("destination", "membership")
    .eq("status", "shared");
  if (!shares || shares.length === 0) return;
  const templateIds = shares.map((s: any) => s.template_id);
  const { data: existing } = await supabaseAdmin
    .from("member_plans")
    .select("source_template_id")
    .in("source_template_id", templateIds);
  const have = new Set((existing ?? []).map((r: any) => r.source_template_id));
  const missing = templateIds.filter((id: string) => !have.has(id));
  if (missing.length === 0) return;
  const { data: templates } = await supabaseAdmin
    .from("pl_templates")
    .select("id, name, description, training_style, training_focus, weeks, days_per_week, est_duration_min, goal, tags, payload, payload_revision")
    .in("id", missing);
  if (!templates || templates.length === 0) return;
  const nowIso = new Date().toISOString();
  const rows = templates.map((t: any) => {
    const payload = t.payload ?? { weeks_data: [] };
    const weeks = t.weeks ?? (payload?.weeks_data?.length ?? 4);
    // the core workouts a week: an optional day sits on a free day around them
    const days = listingDaysPerWeek(t);
    return {
      name: t.name,
      public_title: t.name,
      description: t.description ?? null,
      training_style: t.training_style ?? "custom",
      goal: t.goal ?? t.training_focus ?? null,
      difficulty: "All Levels",
      weeks,
      days_per_week: days,
      est_minutes_per_workout: t.est_duration_min ?? null,
      tags: t.tags ?? [],
      required_access_level: "app_membership",
      audience_mode: "access_level",
      source_template_id: t.id,
      published_payload: payload,
      workouts_total: countWorkouts(payload),
      status: "Published",
      membership_status: "live",
      published_version: 1,
      last_published_version: t.payload_revision ?? null,
      published_at: nowIso,
    };
  });
  await supabaseAdmin.from("member_plans").insert(rows as any);
}

/* ---------- Admin: linked listing for a program template ---------- */

export const getLinkedLibraryPlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ templateId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdminView(context as any);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: plan } = await supabaseAdmin
      .from("member_plans").select("*")
      .eq("source_template_id", data.templateId)
      .order("created_at", { ascending: false })
      .limit(1).maybeSingle();
    if (!plan) return { plan: null, template_revision: null };
    const { data: t } = await supabaseAdmin
      .from("pl_templates").select("payload_revision").eq("id", data.templateId).maybeSingle();
    return { plan, template_revision: (t as any)?.payload_revision ?? null };
  });

const ListingMetadata = z.object({
  name: z.string().min(1).max(200),
  public_title: z.string().max(200).optional().nullable(),
  description: z.string().max(4000).optional().nullable(),
  cover_image_url: z.string().url().nullable().optional(),
  difficulty: z.enum(["Beginner","Intermediate","Advanced","All Levels"]).default("All Levels"),
  goal: z.string().nullable().optional(),
  training_style: z.string().default("custom"),
  tags: z.array(z.string()).default([]),
  equipment_needed: z.array(z.string()).default([]),
  est_minutes_per_workout: z.number().int().nullable().optional(),
  required_access_level: z.string().default("app_membership"),
  audience_mode: z.enum(["all_active","access_level","plans"]).default("access_level"),
  eligible_plan_ids: z.array(z.string().uuid()).default([]),
  allow_full_program: z.boolean().default(true),
  allow_partial_imports: z.boolean().default(false),
  allow_pdf_download: z.boolean().default(true),
  notify_on_publish: z.boolean().default(false),
  change_notes: z.string().max(2000).nullable().optional(),
  /** pinned to the top of members' library */
  featured: z.boolean().optional(),
});

export const upsertLibraryListing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({
    templateId: z.string().uuid(),
    planId: z.string().uuid().nullable().optional(),
    metadata: ListingMetadata,
  }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: t, error: te } = await supabaseAdmin
      .from("pl_templates").select("*").eq("id", data.templateId).maybeSingle();
    if (te || !t) throw new Error("Template not found");
    const payload: any = (t as any).payload ?? { weeks_data: [] };
    const weeks = (t as any).weeks ?? (payload?.weeks_data?.length ?? 4);
    const days  = listingDaysPerWeek(t as any);
    const workouts_total = countWorkouts(payload);
    const base = {
      ...data.metadata,
      // the program's own tags (its level, At Home, Running) when the listing has none:
      // the members' library shelves a program by them
      tags: data.metadata.tags.length ? data.metadata.tags : ((t as any).tags ?? []),
      weeks, days_per_week: days, workouts_total,
      source_template_id: t.id,
      published_payload: payload,
    };
    let planId = data.planId ?? null;
    if (planId) {
      const { error } = await supabaseAdmin
        .from("member_plans").update(base as any).eq("id", planId);
      if (error) throw new Error(error.message);
    } else {
      const { data: row, error } = await supabaseAdmin
        .from("member_plans").insert({ ...base, status: "Draft", membership_status: "private" } as any)
        .select("id").single();
      if (error) throw new Error(error.message);
      planId = row.id as string;
      await supabaseAdmin.from("member_plan_audit").insert({
        plan_id: planId, action: "create", actor_user_id: context.userId,
      } as any);
    }
    await supabaseAdmin.from("member_plan_audit").insert({
      plan_id: planId, action: "metadata_edit", actor_user_id: context.userId,
    } as any);
    return { planId };
  });

export const publishLibraryListing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({
    planId: z.string().uuid(), isUpdate: z.boolean().default(false),
  }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: plan } = await supabaseAdmin
      .from("member_plans").select("*").eq("id", data.planId).maybeSingle();
    if (!plan) throw new Error("Listing not found");
    let nextPayload = (plan as any).published_payload;
    let templateRevision: number | null = (plan as any).last_published_version ?? null;
    if ((plan as any).source_template_id) {
      const { data: t } = await supabaseAdmin
        .from("pl_templates").select("payload,payload_revision,weeks,days_per_week")
        .eq("id", (plan as any).source_template_id).maybeSingle();
      if (t) {
        nextPayload = (t as any).payload ?? nextPayload;
        templateRevision = (t as any).payload_revision ?? templateRevision;
      }
    }
    const nextVersion = ((plan as any).published_version ?? 0) + 1;
    const { error } = await supabaseAdmin.from("member_plans").update({
      // the program as it is now: its core workouts a week can change with it
      days_per_week: listingDaysPerWeek({ payload: nextPayload, days_per_week: (plan as any).days_per_week }),
      status: "Published",
      membership_status: "live",
      published_payload: nextPayload,
      published_version: nextVersion,
      last_published_version: templateRevision,
      published_by: context.userId,
      published_at: new Date().toISOString(),
      unpublished_at: null,
      unpublish_reason: null,
      workouts_total: countWorkouts(nextPayload),
    } as any).eq("id", data.planId);
    if (error) throw new Error(error.message);
    await supabaseAdmin.from("member_plan_audit").insert({
      plan_id: data.planId, action: data.isUpdate ? "update_publish" : "publish",
      version: nextVersion, actor_user_id: context.userId,
    } as any);
    await supabaseAdmin.from("member_plan_events").insert({
      plan_id: data.planId, actor_user_id: context.userId,
      event_type: data.isUpdate ? "update_publish" : "publish",
    } as any);

    // Admin-owned programs go straight to the Membership Library — no review
    // queue. Record this as a `membership` share with status="shared" so
    // destination badges show "Shared" instead of the misleading
    // "Pending Approval — Membership" pill. Also auto-resolve any legacy
    // `membership_submission` row so it no longer lingers in the inbox.
    if ((plan as any).source_template_id) {
      const templateId = (plan as any).source_template_id as string;
      const nowIso = new Date().toISOString();
      await supabaseAdmin
        .from("pl_template_shares")
        .upsert(
          {
            template_id: templateId,
            destination: "membership",
            target_coach_id: null,
            permission: "read",
            status: "shared",
            shared_version: templateRevision,
            reviewed_by: context.userId,
            reviewed_at: nowIso,
            removed_at: null,
            review_notes: "Admin-owned program — published directly",
          } as any,
          { onConflict: "template_id,destination,target_coach_id" } as any,
        );
      // Auto-resolve any lingering legacy submission row for the same template.
      await supabaseAdmin
        .from("pl_template_shares")
        .update({
          status: "approved",
          reviewed_by: context.userId,
          reviewed_at: nowIso,
          review_notes: "Auto-approved: admin-owned program",
        })
        .eq("template_id", templateId)
        .eq("destination", "membership_submission")
        .in("status", ["pending", "changes_requested"]);
    }

    return { ok: true, version: nextVersion };
  });

export const unpublishLibraryListing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({
    planId: z.string().uuid(), reason: z.string().max(500).optional().nullable(),
  }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: plan } = await supabaseAdmin
      .from("member_plans").select("source_template_id").eq("id", data.planId).maybeSingle();
    const { error } = await supabaseAdmin.from("member_plans").update({
      status: "Draft",
      membership_status: "unpublished",
      unpublished_at: new Date().toISOString(),
      unpublish_reason: data.reason ?? null,
    } as any).eq("id", data.planId);
    if (error) throw new Error(error.message);
    await supabaseAdmin.from("member_plan_audit").insert({
      plan_id: data.planId, action: "unpublish", actor_user_id: context.userId, notes: data.reason ?? null,
    } as any);
    await supabaseAdmin.from("member_plan_events").insert({
      plan_id: data.planId, actor_user_id: context.userId, event_type: "unpublish",
    } as any);

    // Mirror the lifecycle on pl_template_shares so destination badges
    // (which read from shares) flip back to "not published".
    if ((plan as any)?.source_template_id) {
      await supabaseAdmin
        .from("pl_template_shares")
        .update({ status: "removed", removed_at: new Date().toISOString() })
        .eq("template_id", (plan as any).source_template_id)
        .in("destination", ["membership", "membership_submission"])
        .not("status", "in", "(removed,rejected)");
    }

    return { ok: true };
  });

export const listAdminLibrary = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdminView(context as any);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: plans } = await supabaseAdmin
      .from("member_plans").select("*").order("updated_at", { ascending: false });
    return { plans: plans ?? [] };
  });

export const getListingAnalytics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ planId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdminView(context as any);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [previews, downloads, imports, audit] = await Promise.all([
      supabaseAdmin.from("member_plan_events").select("id", { count: "exact", head: true }).eq("plan_id", data.planId).eq("event_type","preview"),
      supabaseAdmin.from("member_plan_events").select("id", { count: "exact", head: true }).eq("plan_id", data.planId).eq("event_type","pdf_download"),
      // a start (old enrollment or Start plan) logs an "import" event
      supabaseAdmin.from("member_plan_events").select("id, member_id, created_at", { count: "exact" }).eq("plan_id", data.planId).eq("event_type", "import").order("created_at", { ascending: false }).limit(50),
      supabaseAdmin.from("member_plan_audit").select("*").eq("plan_id", data.planId).order("created_at",{ ascending: false}).limit(20),
    ]);
    return {
      previews_count: previews.count ?? 0,
      pdf_downloads_count: downloads.count ?? 0,
      imports_count: imports.count ?? 0,
      recent_imports: imports.data ?? [],
      audit: audit.data ?? [],
    };
  });

/* ---------- Member: preview, save, pdf ---------- */

/**
 * List programs in the Membership Library that the current member can see.
 * Driven by pl_template_shares rows where destination='membership' and
 * status='shared', joined to the live member_plans listing and filtered by
 * the member's active access levels (or audience_mode='all_active').
 */
export const listMembershipLibrary = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => povTargetInput.nullish().parse(input))
  .handler(async ({ data: pov, context }) => {
    const userId = pov ? (await requirePovTarget(context, pov)).userId : context.userId;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await assertMemberCanReadProtected(pov ? supabaseAdmin : context.supabase, userId);
    // Bridge: surface templates shared via pl_template_shares as member_plans
    // listings if no listing exists yet.
    if (!pov) {
      try { await syncSharedTemplatesToLibrary(supabaseAdmin); } catch { /* best-effort */ }
    }
    const { data: member, error: memberError } = await supabaseAdmin
      .from("app_members")
      .select("id, status, subscription_status, account_type, manual_access_override, manual_access_disabled, access_end_date, in_grace, cancel_at, current_period_end")
      .eq("user_id", userId)
      .maybeSingle();
    if (memberError) throw new Error(memberError.message);
    if (!member) return { plans: [] };
    // member_plans IS the source of truth for the Membership Library listing.
    // status='Published' + membership_status='live' means the admin has
    // published it. (Older listings predate the pl_template_shares mirror,
    // so we no longer require a matching share row to surface a plan.)
    const [{ data: plans, error: plansError }, { data: access, error: accessError }] = await Promise.all([
      supabaseAdmin
        .from("member_plans")
        .select(
          "id, name, public_title, description, cover_image_url, source_template_id, training_style, difficulty, goal, weeks, days_per_week, workouts_total, est_minutes_per_workout, equipment_needed, tags, required_access_level, audience_mode, allow_full_program, allow_pdf_download, featured, status, membership_status",
        )
        .eq("status", "Published")
        .eq("membership_status", "live")
        // a listing whose program was deleted can't be started: never show it
        .not("source_template_id", "is", null),
      supabaseAdmin
        .from("member_access")
        .select("access_level_key,expires_at")
        .eq("member_id", (member as any).id)
        .eq("active", true),
    ]);
    if (plansError || accessError) throw new Error((plansError ?? accessError)!.message);
    const keys = await keysHere(userId, access);
    const visible = (plans ?? []).filter((p: any) =>
      canAccessPlan(member, keys, p.required_access_level, p.audience_mode),
    );
    visible.sort((a: any, b: any) =>
      (b.featured ? 1 : 0) - (a.featured ? 1 : 0)
      || String(a.name).localeCompare(String(b.name)),
    );
    return { plans: visible };
  });

/**
 * A member's access keys for this request: in the iPhone app a self-serve
 * member's are the free account's (option B, native-purchases.ts), so a plan
 * that came with something paid is neither listed nor opened there.
 */
async function keysHere(userId: string, access: any[] | null | undefined): Promise<Set<string>> {
  const { accessForShell } = await import("@/lib/native-purchases");
  const { digitalPaidAllowedFor } = await import("@/lib/native-purchases.server");
  const now = Date.now();
  const active = (access ?? []).filter((row) => !row.expires_at || Date.parse(row.expires_at) > now);
  const rows = accessForShell(active as Array<{ access_level_key: string }>, await digitalPaidAllowedFor(userId));
  return new Set<string>(rows.map((a) => a.access_level_key));
}

async function readLibraryPlan(supabase: any, userId: string, planId: string) {
  const [memberResult, planResult] = await Promise.all([
    supabase.from("app_members")
      .select("id, status, subscription_status, account_type, manual_access_override, manual_access_disabled, access_end_date, in_grace, cancel_at, current_period_end")
      .eq("user_id", userId).maybeSingle(),
    supabase.from("member_plans")
      .select("id, name, public_title, description, cover_image_url, source_template_id, training_style, difficulty, goal, weeks, days_per_week, workouts_total, est_minutes_per_workout, equipment_needed, tags, required_access_level, audience_mode, allow_full_program, allow_pdf_download, featured, status, membership_status, published_payload")
      .eq("id", planId).eq("status", "Published").eq("membership_status", "live").maybeSingle(),
  ]);
  if (memberResult.error || planResult.error) throw new Error((memberResult.error ?? planResult.error).message);
  const member = memberResult.data;
  const plan = planResult.data;
  if (!member || !plan) return null;
  const { data: access, error } = await supabase.from("member_access")
    .select("access_level_key,expires_at").eq("member_id", member.id).eq("active", true);
  if (error) throw new Error(error.message);
  const keys = await keysHere(userId, access);
  const unlocked = canAccessPlan(member, keys, plan.required_access_level, plan.audience_mode);
  return { member, unlocked, plan: unlocked ? plan : { ...plan, allow_pdf_download: false, published_payload: null } };
}

async function memberAccessGate(supabase: any, userId: string, planId: string) {
  const result = await readLibraryPlan(supabase, userId, planId);
  if (!result) throw new Error("Plan not available");
  if (!result.unlocked) throw new Error("You don't have access to this plan");
  return result;
}

export const getLibraryPlanDetail = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ planId: z.string().uuid(), pov: povTargetInput.nullish() }).parse(input))
  .handler(async ({ data, context }) => {
    const userId = data.pov ? (await requirePovTarget(context, data.pov)).userId : context.userId;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = data.pov ? supabaseAdmin : context.supabase;
    await assertMemberCanReadProtected(db, userId);
    const result = await readLibraryPlan(db, userId, data.planId);
    return result ? { plan: result.plan, unlocked: result.unlocked } : null;
  });

export const recordPreviewEvent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ planId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await assertMemberCanReadProtected(supabase, userId);
    const { member } = await memberAccessGate(supabase, userId, data.planId);
    await supabase.from("member_plan_events").insert({
      plan_id: data.planId, member_id: member.id, event_type: "preview",
    });
    return { ok: true };
  });

export const savePlanForLater = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ planId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await assertMemberCanReadProtected(supabase, userId);
    const { member } = await memberAccessGate(supabase, userId, data.planId);
    await supabase.from("member_plan_saved").upsert({
      member_id: member.id, plan_id: data.planId,
    }, { onConflict: "member_id,plan_id" });
    await supabase.from("member_plan_events").insert({
      plan_id: data.planId, member_id: member.id, event_type: "save",
    });
    return { ok: true };
  });

export const unsavePlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ planId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: member } = await supabase.from("app_members").select("id").eq("user_id", userId).maybeSingle();
    if (!member) throw new Error("Not a member");
    await supabase.from("member_plan_saved").delete()
      .eq("member_id", member.id).eq("plan_id", data.planId);
    return { ok: true };
  });

export const listSavedPlans = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => povTargetInput.nullish().parse(input))
  .handler(async ({ data: pov, context }) => {
    const userId = pov ? (await requirePovTarget(context, pov)).userId : context.userId;
    const db = pov ? (await import("@/integrations/supabase/client.server")).supabaseAdmin : context.supabase;
    await assertMemberCanReadProtected(db, userId);
    const { data: member, error: memberError } = await db.from("app_members").select("id").eq("user_id", userId).maybeSingle();
    if (memberError) throw new Error(memberError.message);
    if (!member) return { ids: [] };
    const { data, error } = await db.from("member_plan_saved").select("plan_id").eq("member_id", member.id);
    if (error) throw new Error(error.message);
    return { ids: (data ?? []).map((r: any) => r.plan_id as string) };
  });

// Starting a plan: startLibraryPlan (member-plan-start.functions.ts) copies it
// into the member's own program; member_plan_enrollments is history only.

/* ---------- PDF download ---------- */

/**
 * A member downloaded a plan's PDF: checks they may, then records it. The PDF
 * itself is made on the phone from the plan already on their screen
 * (library-plan-pdf.ts), the same Program PDF every training program uses.
 */
export const downloadLibraryPdf = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ planId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    await assertMemberCanReadProtected(supabase, userId);
    const { member, plan } = await memberAccessGate(supabase, userId, data.planId);
    if (!plan.allow_pdf_download) throw new Error("PDF download is not enabled for this program");
    await supabase.from("member_plan_events").insert({
      plan_id: plan.id, member_id: member.id, event_type: "pdf_download",
    });
    return { ok: true as const };
  });
// A shared read-only catalog for active coaches. No private template rows,
// client usage, publication controls, or member-specific records are returned.
export const listCoachMembershipLibrary = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context: actor }) => {
    const { coachPovReadContext } = await import("@/lib/pov/coach-pov-read-context.server");
    // Validate the grant when in POV; never use the admin's role as a coach identity.
    const { grant } = await coachPovReadContext(actor);
    if (!grant) {
      const { data: active, error } = await actor.supabase.rpc("is_active_coach", { _user_id: actor.userId });
      if (error || active !== true) throw new Error("Active coach access required");
    }
    // This is the same published catalog for every authorized coach, not a
    // target user's private data. Restrict the privileged read to member-visible fields.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.from("member_plans")
      .select("id,name,public_title,description,training_style,goal,weeks,days_per_week,est_minutes_per_workout,tags,updated_at,status,membership_status,published_payload")
      .eq("status", "Published").eq("membership_status", "live")
      .order("updated_at", { ascending: false });
    if (error) throw new Error("Couldn't load membership programs");
    const { coachMembershipTemplate } = await import("@/lib/programs/coach-membership-library");
    return (data ?? []).map(coachMembershipTemplate).filter((t): t is NonNullable<typeof t> => t !== null);
  });
