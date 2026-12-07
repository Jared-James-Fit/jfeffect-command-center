/**
 * Requirements on the server: who may see whose, one person's resolved list,
 * the tracker over everyone the caller may see, and the owner's actions.
 * Authorization always comes first, through the caller's own login (has_role
 * includes two-step sign-in); only then are records read with the service
 * role, scoped to the people already allowed (requirements.functions.ts).
 */
import { MEMBERSHIP_REMINDER_RECEIPT_PREFIX } from "@/lib/membership-reminder-policy";
import { isDone, needsAction, resolveRequirements, type ResolvedRequirement } from "./engine";
import { loadCatalog, loadPeopleIds, loadSubjects, readAll, ruleFromRow, RULE_COLUMNS, type Catalog } from "./load.server";
import {
  audienceWords,
  ENFORCEMENTS,
  ruleKind,
  RELATIONSHIP_TAGS,
  STAGES,
  TEAM_TAGS,
  type RelationshipTag,
  type RequirementRule,
  type RuleOptions,
  type Subject,
} from "./model";
import type { AccountRecord, MyRequirement, PersonRow, RuleRow, StaffRequirement } from "./views";

export type { AccountRecord, MyRequirement, PersonRow, RuleRow, StaffRequirement } from "./views";

type Ctx = { supabase: any; userId: string };

export type Caller = {
  userId: string;
  /** The admin (with two-step sign-in where it's required). */
  admin: boolean;
  /** The view-only login (finance): reads client requirements, writes nothing. */
  viewer: boolean;
  coach: boolean;
  coachedClientIds: Set<string>;
};

export async function whoIsAsking(ctx: Ctx): Promise<Caller> {
  const db = ctx.supabase;
  const [admin, coach, viewer] = await Promise.all([
    db.rpc("has_role", { _user_id: ctx.userId, _role: "admin" }),
    db.rpc("has_role", { _user_id: ctx.userId, _role: "coach" }),
    db.rpc("is_admin_viewer"),
  ]);
  if (admin.error || coach.error || viewer.error) throw new Error("Could not check access.");
  const caller: Caller = { userId: ctx.userId, admin: !!admin.data, viewer: !!viewer.data && !admin.data, coach: !!coach.data, coachedClientIds: new Set() };
  if (caller.coach && !caller.admin) {
    const { data, error } = await db.rpc("coached_client_ids");
    if (error) throw new Error("Could not check access.");
    for (const id of (data ?? []) as any[]) caller.coachedClientIds.add(String(typeof id === "object" && id ? Object.values(id)[0] : id));
  }
  return caller;
}

export function assertOwnerAdmin(c: Caller): void {
  if (!c.admin) throw new Error("Forbidden: admin only");
}

export function assertStaffReader(c: Caller): void {
  if (!c.admin && !c.viewer && !c.coach) throw new Error("Forbidden");
}

async function service(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

/** What the caller may see of everyone: "all" (the admin), else client requirements only. */
export function scopeFor(c: Caller): "all" | "client" {
  return c.admin ? "all" : "client";
}


function forPerson(r: ResolvedRequirement, rule: RequirementRule | undefined): MyRequirement {
  const { exemption, ...rest } = r;
  return { ...rest, description: rule?.description ?? null, exempt: !!exemption };
}

function forStaff(r: ResolvedRequirement, rule: RequirementRule | undefined, subject: Subject): StaffRequirement {
  return {
    ...r,
    description: rule?.description ?? null,
    assignmentNote: subject.assignments.find((a) => a.ruleId === r.ruleId)?.note ?? null,
  };
}

/** One login's own requirements: everything that applies, live ones only. */
export async function resolveMine(userId: string, now = new Date()): Promise<{ items: MyRequirement[]; subject: Subject; catalog: Catalog }> {
  const db = await service();
  const catalog = await loadCatalog(db);
  const [subject] = await loadSubjects(db, [userId], catalog, { now });
  const rules = new Map(catalog.rules.map((r) => [r.id, r]));
  const items = resolveRequirements(catalog.rules, catalog.sources, subject, now, { scope: "all" })
    .filter((r) => r.live)
    .map((r) => forPerson(r, rules.get(r.ruleId)));
  return { items, subject, catalog };
}


/** Rules the caller may see: the admin every rule, anyone else client rules only. */
export function visibleRules(c: Caller, rules: readonly RequirementRule[]): RuleRow[] {
  return rules
    .filter((r) => c.admin || ruleKind(r) === "client")
    .map((r) => ({ ...r, kind: ruleKind(r), audienceText: audienceWords(r) }));
}

function rowFor(subject: Subject, catalog: Catalog, scope: "all" | "client", now: Date): PersonRow {
  const rules = new Map(catalog.rules.map((r) => [r.id, r]));
  const items = resolveRequirements(catalog.rules, catalog.sources, subject, now, { scope }).map((r) => forStaff(r, rules.get(r.ruleId), subject));
  const team = subject.isOwner || subject.roles.some((r) => ["admin", "coach", "finance", "media_manager", "specialist"].includes(r));
  return {
    userId: subject.userId,
    clientId: subject.clientId,
    name: subject.name,
    kind: team && scope === "all" ? "team" : "client",
    roles: subject.roles,
    items,
    open: needsAction(items).length,
  };
}

/** Everyone the caller may see, with their requirements. */
export async function listPeople(c: Caller, opts: { clientId?: string; userId?: string } = {}, now = new Date()): Promise<{ rules: RuleRow[]; people: PersonRow[] }> {
  assertStaffReader(c);
  const db = await service();
  const catalog = await loadCatalog(db);
  const scope = scopeFor(c);
  let ids: string[];
  if (opts.userId) {
    ids = await allowedUserIds(c, db, { userId: opts.userId });
  } else if (opts.clientId) {
    ids = await allowedUserIds(c, db, { clientId: opts.clientId });
  } else if (c.admin) {
    ids = await loadPeopleIds(db, { clients: true, team: true });
  } else if (c.viewer) {
    ids = await loadPeopleIds(db, { clients: true });
  } else {
    ids = await loadPeopleIds(db, { clientIds: [...c.coachedClientIds] });
  }
  const subjects = await loadSubjects(db, ids, catalog, { now });
  const people = subjects
    // A coach or the view-only login never sees a team member's own record,
    // even one who also has an athlete account.
    .filter((s) => c.admin || !(s.isOwner || s.roles.some((r) => ["admin", "coach", "finance", "media_manager", "specialist"].includes(r))) || !!s.clientId)
    .filter((s) => c.admin || !s.clientId || c.viewer || c.coachedClientIds.has(s.clientId))
    .map((s) => rowFor(s, catalog, scope, now))
    .filter((p) => p.items.length > 0)
    .sort((a, b) => b.open - a.open || a.name.localeCompare(b.name));
  return { rules: visibleRules(c, catalog.rules), people };
}

/** The logins the caller may look at for one person (empty: not allowed). */
async function allowedUserIds(c: Caller, db: any, who: { clientId?: string; userId?: string }): Promise<string[]> {
  if (who.clientId) {
    if (!c.admin && !c.viewer && !c.coachedClientIds.has(who.clientId)) throw new Error("Forbidden");
    const { data, error } = await db.from("clients").select("user_id").eq("id", who.clientId).maybeSingle();
    if (error) throw new Error(error.message);
    return data?.user_id ? [String(data.user_id)] : [];
  }
  if (who.userId) {
    if (c.admin) return [who.userId];
    // Anyone else only through the person's client record.
    const { data, error } = await db.from("clients").select("id").eq("user_id", who.userId);
    if (error) throw new Error(error.message);
    const ok = (data ?? []).some((r: any) => c.viewer || c.coachedClientIds.has(String(r.id)));
    if (!ok) throw new Error("Forbidden");
    return [who.userId];
  }
  return [];
}

// ---------------------------------------------------------------------------
// The person's records (their account file): every acceptance, signature,
// form response, consent and filed agreement, read-only.
// ---------------------------------------------------------------------------


export async function accountRecords(c: Caller | null, target: { userId: string; clientId: string | null }, agreementsOnly = false): Promise<AccountRecord[]> {
  const db = await service();
  const teamDocIds = new Set(
    (await readAll((a, b) => db.from("legal_documents").select("id,audience").eq("audience", "staff").order("id").range(a, b))).map((d: any) => String(d.id)),
  );
  const canSeeTeam = !c || c.admin;
  // Only the account holder and an authenticated admin can inspect permission and reminder history.
  const canReadPrivateHistory = !c || c.admin;
  const [acceptances, consents, signatures, submissions, documents, aiConsents, reminders] = await Promise.all([
    readAll((a, b) =>
      db.from("legal_acceptances")
        .select("id,document_id,accepted_at,revoked_at,signature_method,document:legal_documents(title),version:legal_document_versions(version_number)")
        .eq("user_id", target.userId).order("accepted_at", { ascending: false }).order("id").range(a, b)),
    readAll((a, b) => db.from("consent_preference_events").select("id,consent_key,granted,changed_at").eq("user_id", target.userId).order("changed_at", { ascending: false }).order("id").range(a, b)),
    target.clientId
      ? readAll((a, b) =>
          db.from("coaching_agreement_signatures").select("id,signed_at,signature_method,coaching_agreement_versions(version)")
            .eq("client_id", target.clientId).order("signed_at", { ascending: false }).order("id").range(a, b))
      : Promise.resolve([] as any[]),
    !agreementsOnly && target.clientId
      ? readAll((a, b) =>
          db.from("nf_submissions").select("id,submitted_at,reviewed_at,form:nf_forms(title,settings)")
            .eq("client_id", target.clientId).not("submitted_at", "is", null).order("submitted_at", { ascending: false }).range(a, b))
      : Promise.resolve([] as any[]),
    agreementsOnly ? Promise.resolve([] as any[]) : readAll((a, b) => {
      let q = db.from("documents").select("id,title,category,created_at,visibility,owner_user_id,client_id").is("deleted_at", null);
      q = target.clientId ? q.or(`owner_user_id.eq.${target.userId},client_id.eq.${target.clientId}`) : q.eq("owner_user_id", target.userId);
      return q.order("created_at", { ascending: false }).range(a, b);
    }),
    canReadPrivateHistory ? readAll((a, b) =>
      db.from("ai_data_consent_events").select("id,granted,text_version,at").eq("user_id", target.userId)
        .order("at", { ascending: false }).order("id").range(a, b)) : [],
    canReadPrivateHistory ? readAll((a, b) =>
      db.from("feature_announcement_views").select("feature_key,seen_at").eq("user_id", target.userId)
        .like("feature_key", MEMBERSHIP_REMINDER_RECEIPT_PREFIX + "%").order("seen_at", { ascending: false }).order("feature_key").range(a, b)) : [],
  ]);
  const one = (v: any) => (Array.isArray(v) ? v[0] : v);
  const out: AccountRecord[] = [];
  for (const a of acceptances as any[]) {
    const team = teamDocIds.has(String(a.document_id));
    if (team && !canSeeTeam) continue;
    const v = one(a.version)?.version_number;
    out.push({
      id: String(a.id),
      kind: "legal_acceptance",
      title: String(one(a.document)?.title ?? "Document"),
      detail: `${v != null ? `Version ${v} · ` : ""}${a.signature_method === "typed_name" ? "Signed with their name" : "Accepted"}`,
      at: String(a.accepted_at),
      team,
      revoked: !!a.revoked_at,
    });
  }
  for (const s of signatures as any[]) {
    out.push({ id: String(s.id), kind: "coaching_signature", title: "Coaching Agreement", detail: `Version ${one(s.coaching_agreement_versions)?.version ?? "?"} · ${s.signature_method === "drawn" ? "Signed" : "Signed with their name"}`, at: String(s.signed_at), team: false, revoked: false });
  }
  for (const s of submissions as any[]) {
    const form = one(s.form);
    // A sensitive form's answers stay where they are; the file only says it was sent.
    out.push({ id: String(s.id), kind: "form_submission", title: String(form?.title ?? "Form"), detail: s.reviewed_at ? "Sent · reviewed" : "Sent", at: String(s.submitted_at), team: false, revoked: false });
  }
  for (const e of consents as any[]) {
    out.push({ id: String(e.id), kind: "consent", title: consentTitle(String(e.consent_key)), detail: e.granted ? "Allowed" : "Not allowed", at: String(e.changed_at), team: false, revoked: false });
  }
  for (const row of aiConsents) {
    out.push({ id: String(row.id), kind: "ai_consent", title: "AI data processing", detail: `${row.granted ? "Allowed" : "Declined or withdrawn"} · Version ${row.text_version}`, at: row.at, team: false, revoked: false });
  }
  for (const row of reminders) {
    out.push({ id: row.feature_key, kind: "monthly_reminder", title: "Personal-use reminder", detail: "Tapped Got it", at: row.seen_at, team: false, revoked: false });
  }
  for (const d of documents as any[]) {
    // The documents library's own rule: the person sees their own uploads and what staff saved for them
    // (visibility client); staff see coach and client documents, never a private one of someone else's.
    const own = d.owner_user_id === target.userId;
    if (!c) { if (!own && d.visibility !== "client") continue; }
    else if (d.visibility === "private" && d.owner_user_id !== c.userId) continue;
    out.push({ id: String(d.id), kind: "document", title: String(d.title), detail: categoryWords(String(d.category)), at: String(d.created_at), team: false, revoked: false });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

export function consentTitle(key: string): string {
  const known: Record<string, string> = {
    marketing_email: "Marketing emails",
    testimonials: "Testimonials",
    testimonial: "Testimonials",
    social_media: "Social media features",
    media_release: "Photos and videos in JF Effect's marketing",
    staff_review: "Coach review of shared content",
  };
  return known[key] ?? key.replace(/_/g, " ").replace(/^\w/, (m) => m.toUpperCase());
}

function categoryWords(category: string): string {
  const words: Record<string, string> = {
    training_program: "Training program",
    nutrition_plan: "Nutrition plan",
    recipe: "Recipe",
    checkin_report: "Check-in report",
    client_document: "Document",
    template: "Template",
    other: "Document",
  };
  return words[category] ?? "Document";
}

// ---------------------------------------------------------------------------
// The owner's actions
// ---------------------------------------------------------------------------

async function logEvent(db: any, e: { ruleId?: string | null; userId?: string | null; clientId?: string | null; actor: string; kind: string; details?: Record<string, unknown> }) {
  const { error } = await db.from("requirement_events").insert({
    rule_id: e.ruleId ?? null,
    user_id: e.userId ?? null,
    client_id: e.clientId ?? null,
    actor_user_id: e.actor,
    kind: e.kind,
    details: e.details ?? {},
  });
  if (error) throw new Error(error.message);
}

export type RuleInput = {
  id?: string;
  title: string;
  description?: string | null;
  source?: "legal_document" | "native_form";
  legalDocumentId?: string | null;
  formId?: string | null;
  audiences?: string[];
  excludes?: string[];
  stage?: string;
  enforcement?: string;
  graceDays?: number;
  options?: RuleOptions;
  active?: boolean;
  sort?: number;
};

const cleanTags = (v: string[] | undefined): RelationshipTag[] =>
  [...new Set((v ?? []).filter((t) => (RELATIONSHIP_TAGS as readonly string[]).includes(t)))] as RelationshipTag[];

/** Words a rule's audience can never be, in plain language. */
export function audienceProblem(audiences: RelationshipTag[], excludes: RelationshipTag[]): string | null {
  if (!audiences.length) return "Pick who it's for.";
  const named = audiences.filter((t) => t !== "assigned");
  const team = named.filter((t) => TEAM_TAGS.includes(t));
  if (team.length && team.length !== named.length) return "A requirement is for the team or for clients, not both: make two.";
  if (excludes.some((t) => audiences.includes(t))) return "Someone can't be both included and left out.";
  return null;
}

function cleanOptions(source: "legal_document" | "native_form", o: RuleOptions | undefined, questionIds: Set<string>): RuleOptions {
  const out: RuleOptions = {};
  if (!o) return out;
  if (source === "legal_document") {
    if (o.carryForward) out.carryForward = true;
    if (typeof o.minVersion === "number" && o.minVersion >= 1) out.minVersion = Math.floor(o.minVersion);
  } else {
    if (typeof o.maxAgeDays === "number" && o.maxAgeDays >= 1) out.maxAgeDays = Math.min(3650, Math.floor(o.maxAgeDays));
    if (o.flagWhen?.questionIds?.length && typeof o.flagWhen.equals === "string" && o.flagWhen.equals.trim()) {
      const ids = o.flagWhen.questionIds.filter((q) => questionIds.has(q));
      if (ids.length) out.flagWhen = { questionIds: ids, equals: o.flagWhen.equals.trim().slice(0, 100) };
    }
  }
  return out;
}

function keyFrom(title: string): string {
  const base = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "requirement";
  return /^[a-z]/.test(base) ? base : `r_${base}`;
}

/** Creates or changes one rule. Returns the rule as stored. */
export async function saveRule(c: Caller, input: RuleInput): Promise<RequirementRule> {
  assertOwnerAdmin(c);
  const db = await service();
  const title = input.title.trim();
  if (!title || title.length > 160) throw new Error("Give it a title (up to 160 characters).");
  const description = input.description?.trim() ? input.description.trim().slice(0, 1000) : null;

  if (input.id) {
    const { data: existing, error } = await db.from("requirement_rules").select(RULE_COLUMNS).eq("id", input.id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!existing) throw new Error("That requirement is gone.");
    const rule = ruleFromRow(existing);
    const patch: Record<string, unknown> = { title, description, updated_by: c.userId };
    if (typeof input.sort === "number") patch.sort = Math.round(input.sort);
    if (!rule.managedBy) {
      const audiences = input.audiences ? cleanTags(input.audiences) : rule.audiences;
      const excludes = input.excludes ? cleanTags(input.excludes) : rule.excludes;
      const problem = audienceProblem(audiences, excludes);
      if (problem) throw new Error(problem);
      const questions = rule.formId ? await formQuestionIds(db, rule.formId) : new Set<string>();
      if (rule.source === "native_form" && rule.formId && (input.enforcement ?? rule.enforcement) === "gate") await assertOneTimeEntryForm(db, rule.formId);
      Object.assign(patch, {
        audiences,
        excludes,
        stage: (STAGES as readonly string[]).includes(input.stage ?? "") ? input.stage : rule.stage,
        enforcement: enforcementFor(rule.source, input.enforcement ?? rule.enforcement),
        grace_days: Math.max(0, Math.min(365, Math.round(input.graceDays ?? rule.graceDays))),
        options: input.options ? cleanOptions(rule.source as "legal_document" | "native_form", input.options, questions) : rule.options,
        active: input.active ?? rule.active,
      });
    }
    const { data: row, error: saveError } = await db.from("requirement_rules").update(patch).eq("id", input.id).select(RULE_COLUMNS).single();
    if (saveError) throw new Error(saveError.message);
    return ruleFromRow(row);
  }

  const source = input.source;
  if (source !== "legal_document" && source !== "native_form") throw new Error("A new requirement asks for a document or a form.");
  const audiences = cleanTags(input.audiences);
  const excludes = cleanTags(input.excludes);
  const problem = audienceProblem(audiences, excludes);
  if (problem) throw new Error(problem);
  let questions = new Set<string>();
  if (source === "legal_document") {
    if (!input.legalDocumentId) throw new Error("Pick the document.");
    const { data: doc, error } = await db.from("legal_documents").select("id,archived,audience").eq("id", input.legalDocumentId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!doc || doc.archived) throw new Error("That document isn't available.");
    // A team document is only ever asked of the team, and an athlete's document only of athletes.
    const isTeamRule = audiences.length > 0 && audiences.every((t) => (TEAM_TAGS as readonly string[]).includes(t));
    if ((doc.audience === "staff") !== isTeamRule) {
      throw new Error(doc.audience === "staff" ? "That's a team document: ask it of team members." : "That document is for athletes: ask it of athletes.");
    }
    const { data: other } = await db.from("requirement_rules").select("id").eq("legal_document_id", doc.id).limit(1);
    if (other?.length) throw new Error("A requirement already asks for this document: change that one.");
  } else {
    if (!input.formId) throw new Error("Pick the form.");
    const { data: form, error } = await db.from("nf_forms").select("id,archived").eq("id", input.formId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!form || form.archived) throw new Error("That form isn't available.");
    if (input.enforcement === "gate") await assertOneTimeEntryForm(db, input.formId);
    const { data: other } = await db.from("requirement_rules").select("id").eq("form_id", form.id).limit(1);
    if (other?.length) throw new Error("A requirement already asks for this form: change that one.");
    questions = await formQuestionIds(db, form.id);
  }
  const taken = new Set((await readAll((a, b) => db.from("requirement_rules").select("key").order("key").range(a, b))).map((r: any) => String(r.key)));
  let key = keyFrom(title);
  for (let n = 2; taken.has(key); n++) key = `${keyFrom(title).slice(0, 36)}_${n}`;
  const { data: row, error } = await db
    .from("requirement_rules")
    .insert({
      key,
      title,
      description,
      source,
      legal_document_id: source === "legal_document" ? input.legalDocumentId : null,
      form_id: source === "native_form" ? input.formId : null,
      audiences,
      excludes,
      stage: (STAGES as readonly string[]).includes(input.stage ?? "") ? input.stage : "account",
      enforcement: enforcementFor(source, input.enforcement ?? "remind"),
      grace_days: Math.max(0, Math.min(365, Math.round(input.graceDays ?? 14))),
      options: cleanOptions(source, input.options ?? (source === "legal_document" ? { carryForward: true } : {}), questions),
      active: input.active ?? true,
      sort: typeof input.sort === "number" ? Math.round(input.sort) : 500,
      created_by: c.userId,
      updated_by: c.userId,
    })
    .select(RULE_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return ruleFromRow(row);
}

/** Only real, one-time native forms can be configured as account entry requirements. */
async function assertOneTimeEntryForm(db: any, formId: string) {
  const { data, error } = await db.from("nf_forms").select("kind,recurrence,archived").eq("id", formId).maybeSingle();
  if (error || !data || data.archived || data.kind !== "native" || data.recurrence !== "none") {
    throw new Error("Only a one-time native form can be required to enter the app. Use a reminder for recurring forms or external links.");
  }
}

/** Only a deliberate gate setting blocks an account; ordinary forms stay reminders. */
function enforcementFor(_source: string, wanted: string): string {
  const e = (ENFORCEMENTS as readonly string[]).includes(wanted) ? wanted : "remind";
  return e;
}

async function formQuestionIds(db: any, formId: string): Promise<Set<string>> {
  const rows = await readAll((a, b) => db.from("nf_questions").select("id").eq("form_id", formId).order("id").range(a, b));
  return new Set(rows.map((r: any) => String(r.id)));
}

async function ruleForAction(db: any, ruleId: string): Promise<RequirementRule> {
  const { data, error } = await db.from("requirement_rules").select(RULE_COLUMNS).eq("id", ruleId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("That requirement is gone.");
  const rule = ruleFromRow(data);
  if (rule.managedBy) throw new Error("This one is asked by its own flow: manage it there.");
  return rule;
}

/** The person (a login) and their athlete record, checked against the rule's kind. */
async function targetFor(db: any, rule: RequirementRule, userId: string): Promise<{ userId: string; clientId: string | null }> {
  const catalog: Catalog = { rules: [rule], sources: { legal: {}, forms: {} } };
  const [s] = await loadSubjects(db, [userId], catalog);
  const team = s.isOwner || s.roles.some((r) => ["admin", "coach", "finance", "media_manager", "specialist"].includes(r));
  if (ruleKind(rule) === "team" && !team) throw new Error("This is a team requirement: pick someone on the team.");
  if (ruleKind(rule) === "client" && !s.clientId) throw new Error("This is a client requirement: pick a client.");
  return { userId, clientId: s.clientId };
}

export async function assign(c: Caller, input: { ruleId: string; userId: string; dueAt?: string | null; note?: string | null }) {
  assertOwnerAdmin(c);
  const db = await service();
  const rule = await ruleForAction(db, input.ruleId);
  const t = await targetFor(db, rule, input.userId);
  const dueAt = input.dueAt ? new Date(input.dueAt) : null;
  if (dueAt && Number.isNaN(dueAt.getTime())) throw new Error("That due date doesn't read as a date.");
  const { data: open } = await db.from("requirement_assignments").select("id").eq("rule_id", rule.id).eq("user_id", t.userId).is("cancelled_at", null).maybeSingle();
  if (open) {
    const { error } = await db.from("requirement_assignments").update({ due_at: dueAt?.toISOString() ?? null, note: input.note?.trim()?.slice(0, 500) || null }).eq("id", open.id);
    if (error) throw new Error(error.message);
  } else {
    const { error } = await db.from("requirement_assignments").insert({
      rule_id: rule.id,
      user_id: t.userId,
      client_id: t.clientId,
      due_at: dueAt?.toISOString() ?? null,
      note: input.note?.trim()?.slice(0, 500) || null,
      assigned_by: c.userId,
    });
    if (error) throw new Error(error.message);
  }
  await logEvent(db, { ruleId: rule.id, userId: t.userId, clientId: t.clientId, actor: c.userId, kind: "assigned", details: { due_at: dueAt?.toISOString() ?? null } });
  await notifyPerson(db, t.userId, rule, "assigned");
  return { ok: true };
}

export async function cancelAssignment(c: Caller, input: { ruleId: string; userId: string }) {
  assertOwnerAdmin(c);
  const db = await service();
  const rule = await ruleForAction(db, input.ruleId);
  const { data, error } = await db
    .from("requirement_assignments")
    .update({ cancelled_at: new Date().toISOString(), cancelled_by: c.userId })
    .eq("rule_id", rule.id).eq("user_id", input.userId).is("cancelled_at", null)
    .select("id,client_id");
  if (error) throw new Error(error.message);
  if (!data?.length) return { ok: true };
  await logEvent(db, { ruleId: rule.id, userId: input.userId, clientId: data[0].client_id ?? null, actor: c.userId, kind: "assignment_cancelled" });
  return { ok: true };
}

export async function exempt(c: Caller, input: { ruleId: string; userId: string; kind: "signed_elsewhere" | "not_applicable"; note: string; documentId?: string | null }) {
  assertOwnerAdmin(c);
  const note = input.note.trim();
  if (!note) throw new Error("Say why, in a few words. It stays on the record.");
  const db = await service();
  const rule = await ruleForAction(db, input.ruleId);
  const t = await targetFor(db, rule, input.userId);
  if (input.documentId) {
    const { data: doc, error } = await db.from("documents").select("id,owner_user_id,client_id,deleted_at").eq("id", input.documentId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!doc || doc.deleted_at || (doc.owner_user_id !== t.userId && (!t.clientId || doc.client_id !== t.clientId))) {
      throw new Error("Attach a document from this person's own file.");
    }
  }
  let versionNumber: number | null = null;
  if (rule.legalDocumentId) {
    const { data: d } = await db.from("legal_documents").select("current_version:legal_document_versions!fk_legal_documents_current_version(version_number)").eq("id", rule.legalDocumentId).maybeSingle();
    const v = Array.isArray(d?.current_version) ? d?.current_version[0] : d?.current_version;
    versionNumber = v?.version_number ?? null;
  }
  // One standing decision per person and rule: a new one replaces the last.
  await db.from("requirement_exemptions").update({ revoked_at: new Date().toISOString(), revoked_by: c.userId }).eq("rule_id", rule.id).eq("user_id", t.userId).is("revoked_at", null);
  const { error } = await db.from("requirement_exemptions").insert({
    rule_id: rule.id,
    user_id: t.userId,
    client_id: t.clientId,
    kind: input.kind,
    note: note.slice(0, 500),
    document_id: input.documentId ?? null,
    version_number: versionNumber,
    set_by: c.userId,
  });
  if (error) throw new Error(error.message);
  await logEvent(db, { ruleId: rule.id, userId: t.userId, clientId: t.clientId, actor: c.userId, kind: "exempted", details: { kind: input.kind, version_number: versionNumber, document_id: input.documentId ?? null } });
  return { ok: true };
}

export async function revokeExemption(c: Caller, input: { ruleId: string; userId: string }) {
  assertOwnerAdmin(c);
  const db = await service();
  const rule = await ruleForAction(db, input.ruleId);
  const { data, error } = await db
    .from("requirement_exemptions")
    .update({ revoked_at: new Date().toISOString(), revoked_by: c.userId })
    .eq("rule_id", rule.id).eq("user_id", input.userId).is("revoked_at", null)
    .select("id,client_id");
  if (error) throw new Error(error.message);
  if (data?.length) await logEvent(db, { ruleId: rule.id, userId: input.userId, clientId: data[0].client_id ?? null, actor: c.userId, kind: "exemption_revoked" });
  return { ok: true };
}

/** A push to someone about what's waiting on them: at most one a day per person. */
export async function remind(c: Caller, input: { userId: string }, now = new Date()) {
  assertOwnerAdmin(c);
  const db = await service();
  const since = new Date(now.getTime() - 86_400_000).toISOString();
  const { data: recent } = await db.from("requirement_events").select("id").eq("user_id", input.userId).eq("kind", "reminded").gte("created_at", since).limit(1);
  if (recent?.length) throw new Error("They were reminded in the last day.");
  const catalog = await loadCatalog(db);
  const [subject] = await loadSubjects(db, [input.userId], catalog, { now });
  const open = resolveRequirements(catalog.rules, catalog.sources, subject, now, { scope: "all" }).filter((r) => r.live && r.status === "outstanding");
  if (!open.length) throw new Error("Nothing is waiting on them.");
  const team = open.every((r) => r.kind === "team");
  const { sendWebPushToUser } = await import("@/lib/push/push.server");
  const res = await sendWebPushToUser(db, input.userId, {
    title: open.length === 1 ? open[0].title : `${open.length} things to complete`,
    body: open.length === 1 ? "It's waiting for you in the app." : open.map((r) => r.title).slice(0, 3).join(" · "),
    url: team ? "/admin/account#agreements" : "/portal/account#legal",
    tag: "requirements",
  }, { category: "reminders", eventKey: `requirements-reminder:${input.userId}:${now.toISOString().slice(0, 10)}` });
  await logEvent(db, { userId: input.userId, clientId: subject.clientId, actor: c.userId, kind: "reminded", details: { rules: open.map((r) => r.key), sent: res.sent } });
  return { sent: res.sent, open: open.length };
}

async function notifyPerson(db: any, userId: string, rule: RequirementRule, why: "assigned") {
  try {
    const { sendWebPushToUser } = await import("@/lib/push/push.server");
    await sendWebPushToUser(db, userId, {
      title: rule.title,
      body: why === "assigned" ? "JF Effect asked you to complete this. It's in your account." : "It's waiting for you.",
      url: ruleKind(rule) === "team" ? "/admin/account#agreements" : "/portal/account#legal",
      tag: `requirement:${rule.id}`,
    }, { category: "reminders", eventKey: `requirement-assigned:${rule.id}:${userId}` });
  } catch {
    // A push is a courtesy; the requirement is on their account either way.
  }
}

export async function setEngagement(c: Caller, input: { userId: string; engagement: "employee" | "contractor" | null }) {
  assertOwnerAdmin(c);
  const db = await service();
  const { data: org } = await db.rpc("jf_org_id");
  if (!org) throw new Error("JF Effect's team isn't set up.");
  const { data, error } = await db
    .from("organization_members")
    .update({ engagement: input.engagement })
    .eq("org_id", org).eq("user_id", input.userId)
    .select("user_id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("They aren't on the team.");
  await logEvent(db, { userId: input.userId, actor: c.userId, kind: "engagement_set", details: { engagement: input.engagement } });
  return { ok: true };
}

/** Counts for a header: people with something open, and how many things. */
export function summarize(people: readonly PersonRow[]) {
  let open = 0;
  let review = 0;
  let done = 0;
  for (const p of people) for (const r of p.items) {
    if (!r.live) continue;
    if (r.status === "outstanding") open++;
    else if (r.status === "awaiting_review") review++;
    else if (isDone(r)) done++;
  }
  return { people: people.filter((p) => p.open > 0).length, open, review, done };
}
