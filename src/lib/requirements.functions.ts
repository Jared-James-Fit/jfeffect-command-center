import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { RELATIONSHIP_TAGS } from "@/lib/requirements/model";

/**
 * The unified requirements (src/lib/requirements): what each person has to
 * accept or complete, decided by their relationship with JF Effect. Every
 * handler checks the caller first (requirements.server.ts); writes are the
 * admin's alone and never stand in for an acceptance.
 */

const uuid = z.string().uuid();
const tag = z.enum(RELATIONSHIP_TAGS);

/** The signed-in person's own requirements (live ones; never the owner's notes). */
export const getMyRequirements = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { resolveMine } = await import("@/lib/requirements/requirements.server");
    const { items } = await resolveMine(context.userId);
    return items;
  });

/** The signed-in person's own account file: every acceptance, signature, response and consent. */
export const getMyAccountRecords = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => ownAccountRecords(context, false));

/** The personal Agreements sheet only needs acceptance, signature and consent evidence. */
export const getMyAgreementRecords = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => ownAccountRecords(context, true));

async function ownAccountRecords(context: { supabase: typeof import("@/integrations/supabase/client.server").supabaseAdmin; userId: string }, agreementsOnly: boolean) {
  const { accountRecords } = await import("@/lib/requirements/requirements.server");
  const { data: me, error } = await context.supabase.from("clients").select("id").eq("user_id", context.userId).order("created_at", { ascending: false }).order("id").limit(1);
  if (error) throw new Error(error.message);
  return accountRecords(null, { userId: context.userId, clientId: me?.[0]?.id ?? null }, agreementsOnly);
}

/** One of the person's own acceptances, word for word as accepted. */
export const getMyAcceptanceRecord = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: uuid }).parse(d))
  .handler(async ({ context, data }) => {
    const { data: row, error } = await context.supabase
      .from("legal_acceptances")
      .select("id,accepted_at,signature_method,typed_name,acknowledgement_text,rendered_snapshot,revoked_at,document:legal_documents(title),version:legal_document_versions(version_number)")
      .eq("id", data.id)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) throw new Error("That record isn't yours or is gone.");
    return acceptanceView(row);
  });

function acceptanceView(row: any) {
  const one = (v: any) => (Array.isArray(v) ? v[0] : v);
  return {
    id: String(row.id),
    title: String(one(row.document)?.title ?? "Document"),
    version: one(row.version)?.version_number ?? null,
    acceptedAt: String(row.accepted_at),
    method: String(row.signature_method),
    typedName: (row.typed_name as string | null) ?? null,
    acknowledgement: (row.acknowledgement_text as string | null) ?? null,
    text: (row.rendered_snapshot as string | null) ?? null,
    revokedAt: (row.revoked_at as string | null) ?? null,
    subjectName: (row.subject_name as string | null) ?? null,
  };
}

/** Everyone the caller may see (admin: clients and team; coach: their clients; view-only: clients). */
export const listRequirementPeople = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ clientId: uuid.optional(), userId: uuid.optional() }).parse(d ?? {}))
  .handler(async ({ context, data }) => {
    const { whoIsAsking, listPeople, summarize } = await import("@/lib/requirements/requirements.server");
    const caller = await whoIsAsking(context);
    const res = await listPeople(caller, data);
    return { ...res, summary: summarize(res.people), canManage: caller.admin };
  });

/** One person's account file, for staff who may see them (team documents: the admin only). */
export const listPersonAccountRecords = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ clientId: uuid.optional(), userId: uuid.optional() }).refine((v) => !!v.clientId || !!v.userId).parse(d))
  .handler(async ({ context, data }) => {
    const { whoIsAsking, accountRecords, assertStaffReader } = await import("@/lib/requirements/requirements.server");
    const caller = await whoIsAsking(context);
    assertStaffReader(caller);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = supabaseAdmin as any;
    let userId = data.userId ?? null;
    let clientId = data.clientId ?? null;
    if (clientId) {
      if (!caller.admin && !caller.viewer && !caller.coachedClientIds.has(clientId)) throw new Error("Forbidden");
      const { data: c } = await db.from("clients").select("user_id").eq("id", clientId).maybeSingle();
      userId = c?.user_id ?? null;
    } else if (userId) {
      const { data: cs } = await db.from("clients").select("id").eq("user_id", userId).order("created_at", { ascending: false });
      const allowed = (cs ?? []).find((c: any) => caller.admin || caller.viewer || caller.coachedClientIds.has(String(c.id)));
      if (!caller.admin && !allowed) throw new Error("Forbidden");
      clientId = allowed?.id ?? cs?.[0]?.id ?? null;
    }
    if (!userId) return [];
    return accountRecords(caller, { userId, clientId });
  });

/** One acceptance on someone's file, for staff who may see them. */
export const getPersonAcceptanceRecord = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: uuid }).parse(d))
  .handler(async ({ context, data }) => {
    const { whoIsAsking, assertStaffReader } = await import("@/lib/requirements/requirements.server");
    const caller = await whoIsAsking(context);
    assertStaffReader(caller);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = supabaseAdmin as any;
    const { data: row, error } = await db
      .from("legal_acceptances")
      .select("id,user_id,client_id,accepted_at,signature_method,typed_name,acknowledgement_text,rendered_snapshot,revoked_at,subject_name,document:legal_documents(title,audience),version:legal_document_versions(version_number)")
      .eq("id", data.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) throw new Error("That record is gone.");
    const doc = Array.isArray(row.document) ? row.document[0] : row.document;
    if (doc?.audience === "staff" && !caller.admin) throw new Error("Forbidden");
    if (!caller.admin) {
      let clientIds: string[] = row.client_id ? [String(row.client_id)] : [];
      if (row.user_id) {
        const { data: cs } = await db.from("clients").select("id").eq("user_id", row.user_id);
        clientIds = [...clientIds, ...(cs ?? []).map((c: any) => String(c.id))];
      }
      if (!clientIds.length || (!caller.viewer && !clientIds.some((id) => caller.coachedClientIds.has(id)))) throw new Error("Forbidden");
    }
    return acceptanceView(row);
  });

const OptionsSchema = z.object({
  carryForward: z.boolean().optional(),
  minVersion: z.number().int().min(1).max(10_000).optional(),
  maxAgeDays: z.number().int().min(1).max(3650).optional(),
  flagWhen: z.object({ questionIds: z.array(uuid).max(50), equals: z.string().min(1).max(100) }).optional(),
}).strict();

/** Create a requirement, or change one (a flow's own requirement: only its words). */
export const saveRequirementRule = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({
    id: uuid.optional(),
    title: z.string().min(1).max(160),
    description: z.string().max(1000).nullable().optional(),
    source: z.enum(["legal_document", "native_form"]).optional(),
    legalDocumentId: uuid.nullable().optional(),
    formId: uuid.nullable().optional(),
    audiences: z.array(tag).max(20).optional(),
    excludes: z.array(tag).max(20).optional(),
    stage: z.enum(["account", "before_service", "before_feature", "ongoing"]).optional(),
    enforcement: z.enum(["track", "remind", "gate"]).optional(),
    graceDays: z.number().int().min(0).max(365).optional(),
    options: OptionsSchema.optional(),
    active: z.boolean().optional(),
    sort: z.number().int().min(0).max(100_000).optional(),
  }).parse(d))
  .handler(async ({ context, data }) => {
    const { whoIsAsking, saveRule } = await import("@/lib/requirements/requirements.server");
    return saveRule(await whoIsAsking(context), data);
  });

export const assignRequirement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ ruleId: uuid, userId: uuid, dueAt: z.string().max(40).nullable().optional(), note: z.string().max(500).nullable().optional() }).parse(d))
  .handler(async ({ context, data }) => {
    const { whoIsAsking, assign } = await import("@/lib/requirements/requirements.server");
    return assign(await whoIsAsking(context), data);
  });

export const cancelRequirementAssignment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ ruleId: uuid, userId: uuid }).parse(d))
  .handler(async ({ context, data }) => {
    const { whoIsAsking, cancelAssignment } = await import("@/lib/requirements/requirements.server");
    return cancelAssignment(await whoIsAsking(context), data);
  });

export const exemptRequirement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({
    ruleId: uuid,
    userId: uuid,
    kind: z.enum(["signed_elsewhere", "not_applicable"]),
    note: z.string().min(1).max(500),
    documentId: uuid.nullable().optional(),
  }).parse(d))
  .handler(async ({ context, data }) => {
    const { whoIsAsking, exempt } = await import("@/lib/requirements/requirements.server");
    return exempt(await whoIsAsking(context), data);
  });

export const revokeRequirementExemption = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ ruleId: uuid, userId: uuid }).parse(d))
  .handler(async ({ context, data }) => {
    const { whoIsAsking, revokeExemption } = await import("@/lib/requirements/requirements.server");
    return revokeExemption(await whoIsAsking(context), data);
  });

export const sendRequirementReminder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ userId: uuid }).parse(d))
  .handler(async ({ context, data }) => {
    const { whoIsAsking, remind } = await import("@/lib/requirements/requirements.server");
    return remind(await whoIsAsking(context), data);
  });

/** A team member's engagement (employee or contractor): decides which team agreements apply. */
export const setTeamEngagement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ userId: uuid, engagement: z.enum(["employee", "contractor"]).nullable() }).parse(d))
  .handler(async ({ context, data }) => {
    const { whoIsAsking, setEngagement } = await import("@/lib/requirements/requirements.server");
    return setEngagement(await whoIsAsking(context), data);
  });

/**
 * A team document's current, published text for someone on the team to read
 * and accept (the athlete's Legal & safety never lists team documents).
 */
export const getMyTeamDocument = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ documentId: uuid }).parse(d))
  .handler(async ({ context, data }) => {
    const { data: roles, error: rolesError } = await context.supabase.from("user_roles").select("role").eq("user_id", context.userId);
    if (rolesError) throw new Error(rolesError.message);
    const team = (roles ?? []).some((r: any) => ["admin", "coach", "finance", "media_manager", "specialist"].includes(String(r.role)));
    if (!team) throw new Error("Forbidden");
    // Only a document a requirement actually asks of this person.
    const { resolveMine } = await import("@/lib/requirements/requirements.server");
    const mine = await resolveMine(context.userId);
    if (!mine.items.some((i: any) => i.sourceId === data.documentId)) throw new Error("This document isn't available.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const db = supabaseAdmin as any;
    const { data: doc, error } = await db
      .from("legal_documents")
      .select("id,title,audience,archived,emergency_disabled,current_version:legal_document_versions!fk_legal_documents_current_version(id,version_number,title,summary,body,signature_method,status,needs_legal_review)")
      .eq("id", data.documentId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const v = Array.isArray(doc?.current_version) ? doc?.current_version[0] : doc?.current_version;
    if (!doc || doc.audience !== "staff" || doc.archived || doc.emergency_disabled || !v || v.status !== "published" || v.needs_legal_review) {
      throw new Error("This document isn't available.");
    }
    const { acceptanceWords } = await import("@/lib/legal-acceptance-words");
    return {
      documentId: String(doc.id),
      title: String(doc.title),
      version: { id: String(v.id), number: Number(v.version_number), title: String(v.title), summary: (v.summary as string | null) ?? null, body: String(v.body), signatureMethod: String(v.signature_method) },
      words: acceptanceWords(String(doc.title), String(v.signature_method)),
    };
  });
