import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { assertAdminView, readClientFor } from "@/lib/permissions.server";
import { legalDocApplies, type LegalViewer } from "@/lib/legal-applies";
import { IN_APP_SIGNING_FROM_VERSION } from "@/lib/membership-agreement.functions";
import { MEMBERSHIP_AGREEMENT_SLUG, CLICK_ACCEPTANCE_VERSION_ID, isMemberAppAcceptance } from "@/lib/membership-agreement/acks";
import { SIGNUP_LEGAL_SLUGS } from "@/lib/legal-signup";
import { acceptanceWords, CONSENT_KEY_RE } from "@/lib/legal-acceptance-words";

// ============================================================================
// Legal & Safety — server functions
//
// All mutations are admin-gated server-side. Acceptance writes are
// authenticated as the signed-in user; RLS guarantees they can only insert
// their own row.
// ============================================================================

const DocSchema = z.object({
  id: z.string().uuid().optional(),
  doc_type: z.enum([
    "terms","privacy","coaching_disclaimer","medical_disclaimer","nutrition_disclaimer",
    "ai_disclosure","waiver","par_q","upload_consent","media_release",
    "communication_consent","cancellation_policy","custom",
  ]),
  slug: z.string().min(1).max(120),
  title: z.string().min(1).max(200),
  audience: z.enum(["everyone","all_clients","new_clients","selected_users","selected_products","selected_forms","staff"]).default("all_clients"),
  is_required: z.boolean().default(false),
  is_optional_consent: z.boolean().default(false),
  archived: z.boolean().optional(),
});

const VersionSchema = z.object({
  id: z.string().uuid().optional(),
  document_id: z.string().uuid(),
  title: z.string().min(1),
  summary: z.string().optional().nullable(),
  body: z.string().min(1),
  signature_method: z.enum(["checkbox","typed_name","signature","link_only"]).default("checkbox"),
  requires_reacceptance: z.boolean().default(true),
  reacceptance_audience: z.enum(["everyone","all_clients","new_clients","selected_users","selected_products","selected_forms","staff"]).default("all_clients"),
  effective_date: z.string().nullable().optional(),
  needs_legal_review: z.boolean().default(true),
  legal_review_note: z.string().nullable().optional(),
});

async function assertAdmin(context: { supabase: typeof import("@/integrations/supabase/client.server").supabaseAdmin; userId: string }) {
  const { data, error } = await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "admin",
  });
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Forbidden");
}

// ----------------------------------------------------------------------------
// Read
// ----------------------------------------------------------------------------
export const listLegalDocuments = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { db } = await readClientFor(context as any);
    const { data, error } = await db
      .from("legal_documents")
      .select("*, current_version:legal_document_versions!fk_legal_documents_current_version(*)")
      .order("doc_type", { ascending: true });
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const listVersions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { documentId: string }) => d)
  .handler(async ({ data, context }) => {
    const { db } = await readClientFor(context as any);
    const { data: rows, error } = await db
      .from("legal_document_versions")
      .select("*")
      .eq("document_id", data.documentId)
      .order("version_number", { ascending: false });
    if (error) throw new Error(error.message);
    return rows ?? [];
  });

/**
 * Resolves the set of currently-published documents (and their pending
 * acceptance status) for the calling user. Used by the client Legal & Safety
 * panel and by the onboarding gate.
 *
 * Which documents apply: a document a requirement rule asks for (Forms →
 * Agreements) follows that rule (src/lib/requirements); the documents the
 * app's own gates ask for (Terms, Privacy, the Membership Agreement) and
 * documents no rule names keep their rule here (legal-applies.ts). Team
 * documents are never an athlete's. If the requirements can't be read, the
 * older rule applies to everything, so the portal never locks for it.
 *
 * An earlier acceptance counts for a version published without asking again
 * only at or above the newest version that did ask (reacceptFloorOf).
 */
export const listMyLegalStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => readLegalStatus(context));

async function readLegalStatus(context: { supabase: typeof import("@/integrations/supabase/client.server").supabaseAdmin; userId: string }) {
    const { data: docs, error: e1 } = await context.supabase
      .from("legal_documents")
      .select("id, doc_type, slug, title, audience, is_required, is_optional_consent, enforcement_mode, enforcement_enabled, emergency_disabled, effective_at, grace_period_days, current_version_id, current_version:legal_document_versions!fk_legal_documents_current_version(id, version_number, title, summary, body, signature_method, requires_reacceptance, effective_date, status, needs_legal_review)")
      .eq("archived", false);
    if (e1) throw new Error(e1.message);
    // who's asking decides which member documents apply (legal-applies.ts)
    const [{ data: me, error: clientError }, { data: membership, error: membershipError }] = await Promise.all([
      context.supabase.from("clients").select("service_tier").eq("user_id", context.userId).maybeSingle(),
      context.supabase.from("app_members").select("stripe_subscription_id").eq("user_id", context.userId).maybeSingle(),
    ]);
    if (clientError || membershipError) throw new Error(clientError?.message ?? membershipError?.message ?? "Could not verify account.");
    const viewer: LegalViewer = {
      tier: (me as any)?.service_tier === "self_serve" ? "self_serve" : (me as any)?.service_tier ? "coaching" : null,
      paidMembership: !!(membership as any)?.stripe_subscription_id,
    };

    // The requirements decide documents a rule of their own asks for.
    type RuleView = { applies: boolean; blocking: boolean; carry: boolean; managed: boolean; team: boolean };
    let byDoc: Map<string, RuleView> | null = new Map();
    try {
      const { resolveMine } = await import("@/lib/requirements/requirements.server");
      const { ruleKind } = await import("@/lib/requirements/model");
      const { items, catalog } = await resolveMine(context.userId);
      for (const r of catalog.rules) {
        if (!r.active || !r.legalDocumentId) continue;
        byDoc.set(r.legalDocumentId, { applies: false, blocking: false, carry: !!r.options.carryForward, managed: !!r.managedBy, team: ruleKind(r) === "team" });
      }
      for (const it of items) {
        if (it.source !== "legal_document" || !it.sourceId) continue;
        const e = byDoc.get(it.sourceId);
        if (!e) continue;
        e.applies = it.kind === "client";
        e.blocking = it.kind === "client" && !it.managed && it.blocking;
      }
    } catch (err) {
      console.warn("[legal] requirements unavailable, using the document rules", err);
      byDoc = null;
    }

    const published = (docs ?? []).filter((d: any) => {
      if (!d.current_version || d.current_version.status !== "published" || d.current_version.needs_legal_review) return false;
      // Team documents are the team's (asked in admin), never an athlete's.
      if (d.audience === "staff") return false;
      const rule = byDoc?.get(d.id);
      if (rule && rule.team) return false;
      if (rule && !rule.managed) return rule.applies;
      return legalDocApplies({ slug: d.slug, version_number: d.current_version.version_number }, viewer, IN_APP_SIGNING_FROM_VERSION);
    });

    const versionIds = published.map((d: any) => d.current_version.id);
    let acceptances: any[] = [];
    if (versionIds.length) {
      const { data: acc, error: e2 } = await context.supabase
        .from("legal_acceptances")
        .select("id, version_id, document_id, accepted_at, signature_method, revoked_at, context_ref, checkbox_checked, acknowledgement_text")
        .eq("user_id", context.userId)
        .in("version_id", versionIds);
      if (e2) throw new Error(e2.message);
      acceptances = acc ?? [];
    }

    // Respect the owner's non-reacceptance updates without inventing a signature
    // on the new version: prior valid evidence is kept separate, and only at or
    // above the newest version that asked everyone to accept again.
    const carries = published.filter((d: any) =>
      d.current_version.requires_reacceptance === false &&
      d.slug !== MEMBERSHIP_AGREEMENT_SLUG &&
      ((SIGNUP_LEGAL_SLUGS as readonly string[]).includes(d.slug) || !!byDoc?.get(d.id)?.carry),
    );
    const priorOk = new Set<string>();
    if (carries.length) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const [{ data: versions, error: versionsError }, { data: prior, error: priorError }] = await Promise.all([
        (supabaseAdmin as any).from("legal_document_versions")
          .select("document_id, version_number, published_at, requires_reacceptance")
          .in("document_id", carries.map((d: any) => d.id)),
        context.supabase.from("legal_acceptances")
          .select("document_id, revoked_at, version:legal_document_versions(version_number)")
          .eq("user_id", context.userId).in("document_id", carries.map((d: any) => d.id))
          .is("revoked_at", null),
      ]);
      if (versionsError || priorError) throw new Error(versionsError?.message ?? priorError?.message ?? "Could not read earlier acceptances.");
      const { reacceptFloorOf } = await import("@/lib/requirements/engine");
      for (const d of carries as any[]) {
        const mine = ((versions ?? []) as any[]).filter((v) => v.document_id === d.id)
          .map((v) => ({ versionNumber: Number(v.version_number), publishedAt: v.published_at ?? null, requiresReacceptance: !!v.requires_reacceptance }));
        const floor = reacceptFloorOf(mine, d.current_version.version_number) ?? 1;
        const ok = ((prior ?? []) as any[]).some((a) => {
          const n = Array.isArray(a.version) ? a.version[0]?.version_number : a.version?.version_number;
          return a.document_id === d.id && typeof n === "number" && n >= floor && n < d.current_version.version_number;
        });
        if (ok) priorOk.add(d.id);
      }
    }

    // The method-only membership revision keeps the actual prior v6 evidence,
    // not a new acceptance row, and does not count checkout-only acknowledgements.
    const clickVersion = published.find((d: any) => d.slug === MEMBERSHIP_AGREEMENT_SLUG &&
      d.current_version.id === CLICK_ACCEPTANCE_VERSION_ID && !d.current_version.requires_reacceptance);
    let priorMembershipAccepted = false;
    if (clickVersion) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: priorVersion, error: versionError } = await supabaseAdmin.from("legal_document_versions")
        .select("id").eq("document_id", clickVersion.id).eq("version_number", 6).maybeSingle();
      if (versionError) throw new Error(versionError.message);
      if (priorVersion) {
        const { data: prior, error: priorError } = await context.supabase.from("legal_acceptances")
          .select("signature_method, context_ref, checkbox_checked, acknowledgement_text")
          .eq("user_id", context.userId).eq("version_id", priorVersion.id).is("revoked_at", null);
        if (priorError) throw new Error(priorError.message);
        priorMembershipAccepted = (prior ?? []).some(isMemberAppAcceptance);
      }
    }

    // Resolve effective enforcement per doc for THIS user (kill switch,
    // emergency disable, audience, effective date, grace period).
    const effective = await Promise.all(published.map(async (d: any) => {
      const { data: eff } = await context.supabase.rpc("legal_effective_enforcement", {
        _doc_id: d.id, _user_id: context.userId,
      });
      return { id: d.id, effective: (eff as string) ?? "inactive" };
    }));

    return published.map((d: any) => {
      const accepted = acceptances.find((a) => a.version_id === d.current_version.id && !a.revoked_at && (d.slug !== MEMBERSHIP_AGREEMENT_SLUG || isMemberAppAcceptance(a)));
      const eff = effective.find((e) => e.id === d.id)?.effective ?? "inactive";
      const rule = byDoc?.get(d.id);
      return {
        document_id: d.id,
        doc_type: d.doc_type,
        slug: d.slug,
        title: d.title,
        audience: d.audience,
        is_required: d.is_required,
        is_optional_consent: d.is_optional_consent,
        enforcement_mode: d.enforcement_mode,
        enforcement_enabled: d.enforcement_enabled,
        emergency_disabled: d.emergency_disabled,
        effective_enforcement: eff, // 'inactive'|'notice_only'|'workflow_gate'|'onboarding_gate'|'full_portal_gate'
        version: d.current_version,
        accepted_at: accepted?.accepted_at ?? null,
        acceptance_id: accepted?.id ?? null,
        satisfied_by_prior_version: !accepted && (priorOk.has(d.id) || (d.id === clickVersion?.id && priorMembershipAccepted)),
        /** A requirement asks for it before the app opens, and it's due now (Forms → Agreements). */
        requirement_blocking: !accepted && !priorOk.has(d.id) && !!rule?.blocking,
        /** A requirement asks for it (true), or it's only here to read (false). */
        requirement_asks: rule ? rule.applies : null,
      };
    });
}

export const previewLegalStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ clientId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { agreementReadContext } = await import("@/lib/agreement-preview.server");
    return readLegalStatus(await agreementReadContext(context, data.clientId));
  });

export const listMyAcceptanceHistory = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => readAcceptanceHistory(context));

async function readAcceptanceHistory(context: { supabase: typeof import("@/integrations/supabase/client.server").supabaseAdmin; userId: string }) {
    const { data, error } = await context.supabase
      .from("legal_acceptances")
      .select("id, document_id, version_id, context, signature_method, context_ref, accepted_at, revoked_at, acknowledgement_text, document:legal_documents(title, doc_type), version:legal_document_versions(version_number, title)")
      .eq("user_id", context.userId)
      .order("accepted_at", { ascending: false });
    if (error) throw new Error(error.message);
    return data ?? [];
}

export const previewAcceptanceHistory = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ clientId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { agreementReadContext } = await import("@/lib/agreement-preview.server");
    return readAcceptanceHistory(await agreementReadContext(context, data.clientId));
  });

export const listAcceptancesForVersion = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { versionId: string }) => d)
  .handler(async ({ data, context }) => {
    const { db, viewOnly } = await assertAdminView(context as any);
    if (viewOnly) {
      // A team document's acceptances are the admin's to see, not the view-only login's.
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: v } = await (supabaseAdmin as any).from("legal_document_versions").select("document:legal_documents(audience)").eq("id", data.versionId).maybeSingle();
      const doc = Array.isArray(v?.document) ? v?.document[0] : v?.document;
      if (doc?.audience === "staff") throw new Error("Forbidden: admin only");
    }
    const { data: rows, error } = await db
      .from("legal_acceptances")
      .select("id, user_id, client_id, context, signature_method, typed_name, accepted_at, ip_address, user_agent, revoked_at, client:clients(full_name, email)")
      .eq("version_id", data.versionId)
      .order("accepted_at", { ascending: false })
      .limit(1000);
    if (error) throw new Error(error.message);
    // Cast `inet` to string for serializability across the RPC boundary.
    return ((rows ?? []) as any[]).map((r) => ({ ...r, ip_address: r.ip_address ? String(r.ip_address) : null })) as Array<Record<string, any>>;
  });

// ----------------------------------------------------------------------------
// Write (admin)
// ----------------------------------------------------------------------------
export const upsertLegalDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => DocSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const payload: any = { ...data };
    if (!payload.id) delete payload.id;
    let before: { archived: boolean; slug: string } | null = null;
    if (payload.id) {
      const { data: prev } = await context.supabase.from("legal_documents").select("archived, slug").eq("id", payload.id).maybeSingle();
      before = prev ?? null;
      // The documents the app's own gates ask for can't be archived (or renamed) from here.
      const gated = [...(SIGNUP_LEGAL_SLUGS as readonly string[]), MEMBERSHIP_AGREEMENT_SLUG];
      if (prev && gated.includes(prev.slug)) {
        if (payload.archived === true) throw new Error("This document is asked for before the app opens, so it can't be archived. Publish a new version instead.");
        if (payload.slug && payload.slug !== prev.slug) throw new Error("This document's link can't change.");
      }
    }
    const { data: row, error } = await context.supabase
      .from("legal_documents")
      .upsert({ ...payload, created_by: context.userId })
      .select()
      .single();
    if (error) throw new Error(error.message);
    if (before && typeof payload.archived === "boolean" && payload.archived !== before.archived) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await (supabaseAdmin as any).from("requirement_events").insert({
        actor_user_id: context.userId,
        kind: payload.archived ? "document_archived" : "document_restored",
        details: { document_id: row.id, slug: row.slug },
      });
    }
    return row;
  });

export const saveDraftVersion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => VersionSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    if (data.id) {
      // Update existing draft (the DB trigger blocks edits to published versions).
      const { data: row, error } = await context.supabase
        .from("legal_document_versions")
        .update({
          title: data.title,
          summary: data.summary ?? null,
          body: data.body,
          signature_method: data.signature_method,
          requires_reacceptance: data.requires_reacceptance,
          reacceptance_audience: data.reacceptance_audience,
          effective_date: data.effective_date ?? null,
          needs_legal_review: data.needs_legal_review,
          legal_review_note: data.legal_review_note ?? null,
        })
        .eq("id", data.id)
        // Only a draft is edited in place: a version that was published (even
        // one archived since) is what people accepted, so it never changes.
        .eq("status", "draft")
        .select()
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!row) throw new Error("Only a draft can be edited. Create a new version instead.");
      return row;
    }
    // New draft → next version number for this document
    const { data: existing } = await context.supabase
      .from("legal_document_versions")
      .select("version_number")
      .eq("document_id", data.document_id)
      .order("version_number", { ascending: false })
      .limit(1)
      .maybeSingle();
    const next = (existing?.version_number ?? 0) + 1;
    const { data: row, error } = await context.supabase
      .from("legal_document_versions")
      .insert({
        document_id: data.document_id,
        version_number: next,
        status: "draft",
        title: data.title,
        summary: data.summary ?? null,
        body: data.body,
        signature_method: data.signature_method,
        requires_reacceptance: data.requires_reacceptance,
        reacceptance_audience: data.reacceptance_audience,
        effective_date: data.effective_date ?? null,
        needs_legal_review: data.needs_legal_review,
        legal_review_note: data.legal_review_note ?? null,
        created_by: context.userId,
      })
      .select()
      .single();
    if (error) throw new Error(error.message);
    return row;
  });

export const publishVersion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { versionId: string; confirmLegalReview: boolean }) => d)
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    if (!data.confirmLegalReview) {
      throw new Error("Publishing a legal document requires explicit confirmation that the language has been professionally reviewed.");
    }
    const { data: row, error } = await context.supabase
      .from("legal_document_versions")
      .update({ status: "published", needs_legal_review: false })
      .eq("id", data.versionId)
      .eq("status", "draft")
      .select()
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) throw new Error("Only a draft can be published.");
    // Who confirmed the professional review, and when (the version's own row can't say).
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await (supabaseAdmin as any).from("requirement_events").insert({
      actor_user_id: context.userId,
      kind: "document_published",
      details: { document_id: row.document_id, version_id: row.id, version_number: row.version_number, requires_reacceptance: row.requires_reacceptance, review_confirmed: true },
    });
    return row;
  });

export const archiveVersion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { versionId: string }) => d)
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { error } = await context.supabase
      .from("legal_document_versions")
      .update({ status: "archived" })
      .eq("id", data.versionId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// ----------------------------------------------------------------------------
// Acceptance (client)
// ----------------------------------------------------------------------------
const AcceptSchema = z.object({
  document_id: z.string().uuid(),
  version_id: z.string().uuid(),
  context: z.enum(["onboarding","account_centre","form_submission","agreement","upload","reaccept_prompt","public_form","signup","custom"]),
  context_ref: z.string().max(120).nullable().optional(),
  signature_method: z.enum(["checkbox","typed_name","signature","link_only"]),
  checkbox_checked: z.boolean(),
  typed_name: z.string().max(200).nullable().optional(),
  /** Ignored: the server records the words the screen shows (acceptanceWords). */
  acknowledgement_text: z.string().max(4000).optional(),
  /** Ignored: the request's own header is recorded. */
  user_agent: z.string().max(1000).nullable().optional(),
});

/** The connecting address as Cloudflare saw it, else the first forwarded one. */
async function requestEvidence(): Promise<{ ip: string | null; userAgent: string | null; pov: boolean }> {
  try {
    const { getRequestHeader } = await import("@tanstack/react-start/server");
    const cf = getRequestHeader("cf-connecting-ip")?.trim();
    const xff = getRequestHeader("x-forwarded-for")?.split(",")[0]?.trim();
    const ip = cf || xff || null;
    const ua = getRequestHeader("user-agent")?.slice(0, 1000) ?? null;
    const { POV_SESSION_HEADER } = await import("@/lib/pov/pov-rules");
    return { ip: ip && /^[0-9a-fA-F:.]{3,64}$/.test(ip) ? ip : null, userAgent: ua, pov: !!getRequestHeader(POV_SESSION_HEADER) };
  } catch {
    return { ip: null, userAgent: null, pov: false };
  }
}

export const recordAcceptance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => AcceptSchema.parse(d))
  .handler(async ({ data, context }) => {
    const evidence = await requestEvidence();
    // Viewing someone's account never accepts anything for them, or for yourself from inside it.
    if (evidence.pov) throw new Error("You're viewing someone else's account. Accept documents from your own.");
    // Confirm this is the actual published document, not an arbitrary version or signature method.
    const { data: doc, error: docError } = await context.supabase.from("legal_documents").select("slug, title, audience, current_version_id, archived, emergency_disabled").eq("id", data.document_id).single();
    if (docError || !doc || doc.archived || doc.emergency_disabled || doc.current_version_id !== data.version_id) throw new Error("This document was updated or is unavailable. Review the current version.");
    if (doc.slug === MEMBERSHIP_AGREEMENT_SLUG) throw new Error("Sign the Membership Agreement through its required signing form.");
    // A team document is for the team.
    if (doc.audience === "staff") {
      const { data: roles } = await context.supabase.from("user_roles").select("role").eq("user_id", context.userId);
      const team = (roles ?? []).some((r: any) => ["admin", "coach", "finance", "media_manager", "specialist"].includes(String(r.role)));
      if (!team) throw new Error("This document isn't one of yours to accept.");
    }
    const { data: ver, error: vErr } = await context.supabase
      .from("legal_document_versions")
      .select("status, signature_method, needs_legal_review")
      .eq("id", data.version_id)
      .single();
    if (vErr) throw new Error(vErr.message);
    if (ver.status !== "published" || ver.needs_legal_review) {
      throw new Error("Cannot accept a non-published version.");
    }
    // Accepted the way the version asks (a box, or the person's name), never another way.
    if (data.signature_method !== ver.signature_method) throw new Error("Use the required acceptance method.");
    if (data.signature_method === "checkbox" && !data.checkbox_checked) {
      throw new Error("Acknowledgement checkbox is required.");
    }
    const typedName = data.typed_name?.trim() || null;
    if (data.signature_method === "typed_name" && (!typedName || typedName.length < 2)) {
      throw new Error("Type your full name to accept.");
    }

    // Resolve this user's client_id (if any) so coach/admin scoping works.
    const { data: clientRow } = await context.supabase
      .from("clients").select("id").eq("user_id", context.userId).order("created_at", { ascending: false }).limit(1).maybeSingle();

    // Only the server writes acceptance records (the database stamps the time,
    // the published text and who it was; 20270423090000_security_hardening.sql,
    // 20271206090000_unified_requirements.sql).
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: row, error } = await (supabaseAdmin as any)
      .from("legal_acceptances")
      .insert({
        user_id: context.userId,
        client_id: clientRow?.id ?? null,
        document_id: data.document_id,
        version_id: data.version_id,
        context: data.context,
        context_ref: data.context_ref ?? null,
        signature_method: data.signature_method,
        checkbox_checked: data.signature_method === "checkbox" ? true : data.checkbox_checked,
        typed_name: data.signature_method === "typed_name" ? typedName : null,
        acknowledgement_text: acceptanceWords(doc.title, ver.signature_method),
        ip_address: evidence.ip,
        user_agent: evidence.userAgent,
      })
      .select()
      .single();
    if (error) {
      // Idempotent: duplicate evidence row → return existing.
      if ((error as any).code === "23505") {
        const { data: existing } = await context.supabase
          .from("legal_acceptances")
          .select("*")
          .eq("user_id", context.userId)
          .eq("version_id", data.version_id)
          .eq("context", data.context)
          .is("revoked_at", null)
          .maybeSingle();
        return existing
          ? ({ ...(existing as any), ip_address: (existing as any).ip_address ? String((existing as any).ip_address) : null } as Record<string, any>)
          : null;
      }
      throw new Error(error.message);
    }
    return { ...(row as any), ip_address: (row as any)?.ip_address ? String((row as any).ip_address) : null } as Record<string, any>;
  });

// ----------------------------------------------------------------------------
// Consent preferences (separate from required acceptances)
// ----------------------------------------------------------------------------
export const setConsentPreference = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ consent_key: z.string().regex(CONSENT_KEY_RE), granted: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: clientRow } = await context.supabase
      .from("clients").select("id").eq("user_id", context.userId).maybeSingle();
    const { data: row, error } = await context.supabase
      .from("legal_consent_preferences")
      .upsert(
        { user_id: context.userId, client_id: clientRow?.id ?? null, consent_key: data.consent_key, granted: data.granted },
        { onConflict: "user_id,consent_key" },
      )
      .select()
      .single();
    if (error) throw new Error(error.message);
    return row;
  });

export const listMyConsents = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("legal_consent_preferences")
      .select("*")
      .eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    return data ?? [];
  });

// ----------------------------------------------------------------------------
// Public (anon) Terms / Privacy reader — only returns docs explicitly marked
// public_read_allowed, not archived, not emergency-disabled, with a published
// current version. RLS on legal_documents / legal_document_versions enforces
// the same constraints server-side.
// ----------------------------------------------------------------------------
export const getPublicLegalDocument = createServerFn({ method: "GET" })
  .inputValidator((d: { slug: string }) => z.object({ slug: z.string().min(1).max(120) }).parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: doc, error } = await supabaseAdmin
      .from("legal_documents")
      .select("id, slug, title, doc_type, public_read_allowed, archived, emergency_disabled, current_version_id")
      .eq("slug", data.slug)
      .eq("public_read_allowed", true)
      .eq("archived", false)
      .eq("emergency_disabled", false)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!doc || !doc.current_version_id) return null;
    const { data: v, error: vErr } = await supabaseAdmin
      .from("legal_document_versions")
      .select("id, version_number, title, summary, body, effective_date, status, needs_legal_review, published_at")
      .eq("id", doc.current_version_id)
      .eq("status", "published")
      .maybeSingle();
    if (vErr) throw new Error(vErr.message);
    if (!v) return null;
    return {
      slug: doc.slug,
      title: doc.title,
      doc_type: doc.doc_type,
      version: {
        version_number: v.version_number,
        title: v.title,
        summary: v.summary,
        body: v.body,
        effective_date: v.effective_date,
        published_at: v.published_at,
        needs_legal_review: v.needs_legal_review,
      },
    };
  });

export const listPublicLegalDocuments = createServerFn({ method: "GET" })
  .handler(async () => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("legal_documents")
      .select("slug, title, doc_type")
      .eq("public_read_allowed", true)
      .eq("archived", false)
      .eq("emergency_disabled", false)
      .order("doc_type");
    if (error) throw new Error(error.message);
    return data ?? [];
  });