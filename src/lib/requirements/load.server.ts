/**
 * Reads what the requirements engine needs (model.ts), with the service role,
 * only ever for people the caller was already authorized to see
 * (requirements.functions.ts decides who). Read-only: nothing here writes.
 */
import { accountSetupRequirements } from "@/lib/account-setup-scope";
import { isGoalsSetupComplete } from "@/lib/client-goals/schema";
import { reacceptFloorOf } from "./engine";
import {
  RELATIONSHIP_TAGS,
  type Assignment,
  type CoachingEvidence,
  type Exemption,
  type FormSubmission,
  type HandlingMeet,
  type LegalAcceptance,
  type LegalSource,
  type LegalVersion,
  type ManagedBy,
  type RelationshipTag,
  type RequirementRule,
  type RuleOptions,
  type Sources,
  type Subject,
} from "./model";

type Db = any;
type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

/** Every row, a page at a time (never one capped request). */
export async function readAll<T = any>(build: (from: number, to: number) => Page<T>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if ((data?.length ?? 0) < 1000) return out;
  }
}

/** Ids at most 150 to a request (a URL of every id is refused past a few hundred). */
function chunks<T>(items: readonly T[], size = 150): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function readIn<T = any>(ids: readonly string[], build: (ids: string[], from: number, to: number) => Page<T>): Promise<T[]> {
  if (!ids.length) return [];
  const parts = await Promise.all(chunks([...new Set(ids)]).map((part) => readAll<T>((a, b) => build(part, a, b))));
  return parts.flat();
}

const first = <T,>(r: T | T[] | null | undefined): T | null => (Array.isArray(r) ? (r[0] ?? null) : (r ?? null));
const tags = (v: unknown): RelationshipTag[] =>
  Array.isArray(v) ? (v.filter((t) => (RELATIONSHIP_TAGS as readonly string[]).includes(String(t))) as RelationshipTag[]) : [];

function optionsOf(v: unknown): RuleOptions {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const out: RuleOptions = {};
  if (typeof o.minVersion === "number" && o.minVersion > 0) out.minVersion = Math.floor(o.minVersion);
  if (o.acceptance === "member_app") out.acceptance = "member_app";
  if (o.carryForward === true) out.carryForward = true;
  if (typeof o.maxAgeDays === "number" && o.maxAgeDays > 0) out.maxAgeDays = Math.floor(o.maxAgeDays);
  const flag = o.flagWhen as Record<string, unknown> | undefined;
  if (flag && Array.isArray(flag.questionIds) && typeof flag.equals === "string") {
    out.flagWhen = { questionIds: flag.questionIds.map(String).slice(0, 50), equals: flag.equals };
  }
  return out;
}

export const RULE_COLUMNS =
  "id,key,managed_by,title,description,source,legal_document_id,form_id,system_check,audiences,excludes,stage,enforcement,grace_days,options,active,activated_at,sort,audience_kind";

export function ruleFromRow(r: any): RequirementRule {
  return {
    id: String(r.id),
    key: String(r.key),
    managedBy: (r.managed_by ?? null) as ManagedBy | null,
    title: String(r.title),
    description: r.description ?? null,
    source: r.source,
    legalDocumentId: r.legal_document_id ?? null,
    formId: r.form_id ?? null,
    systemCheck: r.system_check ?? null,
    audiences: tags(r.audiences),
    excludes: tags(r.excludes),
    stage: r.stage,
    enforcement: r.enforcement,
    graceDays: Number(r.grace_days ?? 0),
    options: optionsOf(r.options),
    active: r.active !== false,
    activatedAt: String(r.activated_at),
    sort: Number(r.sort ?? 100),
  };
}

function versionFromRow(v: any): LegalVersion {
  return {
    id: String(v.id),
    versionNumber: Number(v.version_number),
    status: v.status,
    needsLegalReview: !!v.needs_legal_review,
    requiresReacceptance: !!v.requires_reacceptance,
    publishedAt: v.published_at ?? null,
    signatureMethod: String(v.signature_method ?? "checkbox"),
    title: String(v.title ?? ""),
  };
}

export type Catalog = { rules: RequirementRule[]; sources: Sources };

/** Every rule, and the documents and forms they point at. */
export async function loadCatalog(db: Db): Promise<Catalog> {
  const rows = await readAll((a, b) => db.from("requirement_rules").select(RULE_COLUMNS).order("sort").order("id").range(a, b));
  const rules = rows.map(ruleFromRow);
  const docIds = rules.map((r) => r.legalDocumentId).filter((x): x is string => !!x);
  const formIds = rules.map((r) => r.formId).filter((x): x is string => !!x);
  const [docs, versions, forms] = await Promise.all([
    readIn(docIds, (ids, a, b) => db.from("legal_documents").select("id,slug,title,archived,emergency_disabled,current_version_id").in("id", ids).order("id").range(a, b)),
    readIn(docIds, (ids, a, b) =>
      db.from("legal_document_versions")
        .select("id,document_id,version_number,status,needs_legal_review,requires_reacceptance,published_at,signature_method,title")
        .in("document_id", ids).order("id").range(a, b)),
    readIn(formIds, (ids, a, b) => db.from("nf_forms").select("id,title,active,archived").in("id", ids).order("id").range(a, b)),
  ]);
  const sources: Sources = { legal: {}, forms: {} };
  for (const d of docs as any[]) {
    const mine = (versions as any[]).filter((v) => v.document_id === d.id).map(versionFromRow);
    const current = mine.find((v) => v.id === d.current_version_id) ?? null;
    const doc: LegalSource = {
      id: String(d.id),
      slug: String(d.slug),
      title: String(d.title),
      archived: !!d.archived,
      emergencyDisabled: !!d.emergency_disabled,
      current,
      reacceptFloor: reacceptFloorOf(mine, current?.versionNumber ?? null),
    };
    sources.legal[doc.id] = doc;
  }
  for (const f of forms as any[]) {
    sources.forms[String(f.id)] = { id: String(f.id), title: String(f.title ?? "Form"), active: !!f.active, archived: !!f.archived };
  }
  return { rules, sources };
}

const TEAM_ROLE_SET = new Set(["admin", "coach", "finance", "media_manager", "specialist"]);
const ACTIVE_STATUSES_OUT = new Set(["Archived", "Deactivated", "Deleted"]);

/** One login's own athlete record: the one in use if there are several. */
function pickClient(rows: any[]): any | null {
  if (!rows.length) return null;
  const live = rows.filter((c) => !c.archived && !ACTIVE_STATUSES_OUT.has(String(c.status ?? "")));
  const pool = live.length ? live : rows;
  return [...pool].sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))[0];
}

export type SubjectOptions = { now?: Date };

/**
 * Everyone's records at once (a batch of logins), so the tracker never runs a
 * query per person. Only what the catalogue's rules read is fetched.
 */
export async function loadSubjects(db: Db, userIds: readonly string[], catalog: Catalog, opts: SubjectOptions = {}): Promise<Subject[]> {
  const now = opts.now ?? new Date();
  const users = [...new Set(userIds)];
  if (!users.length) return [];
  const docIds = Object.keys(catalog.sources.legal);
  const formIds = Object.keys(catalog.sources.forms);
  const flagQuestions = [...new Set(catalog.rules.flatMap((r) => r.options.flagWhen?.questionIds ?? []))];
  const needs = {
    coaching: catalog.rules.some((r) => r.active && r.source === "coaching_agreement"),
    goals: catalog.rules.some((r) => r.active && r.systemCheck === "goals_setup"),
    handling: catalog.rules.some((r) => r.active && (r.systemCheck === "competition_setup" || r.systemCheck === "handling_terms") ) ||
      catalog.rules.some((r) => r.active && r.audiences.includes("competition_handling")),
  };

  const { data: jfOrg } = await db.rpc("jf_org_id");
  const [roles, owners, clientRows, profiles, members, appMembers] = await Promise.all([
    readIn(users, (ids, a, b) => db.from("user_roles").select("user_id,role").in("user_id", ids).order("user_id").range(a, b)),
    readIn(users, (ids, a, b) => db.from("business_owners").select("user_id,created_at").in("user_id", ids).order("user_id").range(a, b)),
    readIn(users, (ids, a, b) =>
      db.from("clients")
        .select("id,user_id,full_name,service_tier,status,archived,portal_access_disabled,date_of_birth,created_at")
        .in("user_id", ids).order("id").range(a, b)),
    readIn(users, (ids, a, b) => db.from("profiles").select("id,full_name,email,created_at").in("id", ids).order("id").range(a, b)),
    jfOrg
      ? readIn(users, (ids, a, b) => db.from("organization_members").select("user_id,role,status,engagement,joined_at").eq("org_id", jfOrg).in("user_id", ids).order("user_id").range(a, b))
      : Promise.resolve([] as any[]),
    readIn(users, (ids, a, b) => db.from("app_members").select("id,user_id,stripe_subscription_id").in("user_id", ids).order("id").range(a, b)),
  ]);

  const clientOf = new Map<string, any>();
  for (const u of users) {
    const c = pickClient((clientRows as any[]).filter((r) => r.user_id === u));
    if (c) clientOf.set(u, c);
  }
  const clientIds = [...clientOf.values()].map((c) => String(c.id));
  const memberIds = (appMembers as any[]).map((m) => String(m.id));
  const nowIso = now.toISOString();
  const since = new Date(now.getTime() - 180 * 86_400_000).toISOString();

  const [premium, approvals, sessions, goals, enrollments, acceptances, signatures, agreementStates, submissions, exemptions, assignments] = await Promise.all([
    readIn(memberIds, (ids, a, b) =>
      db.from("member_access").select("member_id,expires_at").in("member_id", ids).eq("access_level_key", "jf_premium").eq("active", true).order("member_id").range(a, b)),
    readIn(clientIds, (ids, a, b) =>
      db.from("coaching_purchase_approvals").select("client_id").in("client_id", ids).is("used_at", null).is("revoked_at", null).gt("expires_at", nowIso).order("client_id").range(a, b)),
    readIn(clientIds, (ids, a, b) =>
      db.from("pt_sessions").select("client_id,starts_at,status").in("client_id", ids).eq("uses_credit", true).eq("wants_meet", false)
        .gte("starts_at", since).order("starts_at").range(a, b)),
    needs.goals
      ? readIn(clientIds, (ids, a, b) =>
          db.from("client_goals_setup").select("client_id,main_goal,training_days_per_week,workout_length_minutes,training_experience,training_location,nutrition_goal").in("client_id", ids).order("client_id").range(a, b))
      : Promise.resolve([] as any[]),
    needs.goals
      ? readIn(clientIds, (ids, a, b) =>
          db.from("coaching_package_enrollments").select("client_id,coaching_packages!inner(slug)").in("client_id", ids).eq("status", "active")
            .lte("starts_on", nowIso.slice(0, 10)).order("id").range(a, b))
      : Promise.resolve([] as any[]),
    docIds.length
      ? readIn(users, (ids, a, b) =>
          db.from("legal_acceptances")
            .select("id,user_id,document_id,version_id,accepted_at,revoked_at,signature_method,context_ref,checkbox_checked,acknowledgement_text,version:legal_document_versions(version_number)")
            .in("user_id", ids).in("document_id", docIds).order("id").range(a, b))
      : Promise.resolve([] as any[]),
    needs.coaching
      ? readIn(clientIds, (ids, a, b) =>
          db.from("coaching_agreement_signatures").select("id,client_id,signed_at,typed_name,signature_method,coaching_agreement_versions(version)")
            .in("client_id", ids).order("signed_at", { ascending: false }).order("id").range(a, b))
      : Promise.resolve([] as any[]),
    needs.coaching
      ? readIn(clientIds, (ids, a, b) =>
          db.from("coaching_agreement_client_state").select("client_id,exempt_kind,exempt_note,exempt_set_at,resign_requested_at,resign_note").in("client_id", ids).order("client_id").range(a, b))
      : Promise.resolve([] as any[]),
    formIds.length
      ? readIn(clientIds, (ids, a, b) =>
          db.from("nf_submissions").select("id,client_id,form_id,submitted_at,reviewed_at").in("client_id", ids).in("form_id", formIds)
            .not("submitted_at", "is", null).order("id").range(a, b))
      : Promise.resolve([] as any[]),
    readIn(users, (ids, a, b) =>
      db.from("requirement_exemptions").select("id,rule_id,user_id,kind,note,set_at,document_id,version_number").in("user_id", ids).is("revoked_at", null).order("id").range(a, b)),
    readIn(users, (ids, a, b) =>
      db.from("requirement_assignments").select("id,rule_id,user_id,assigned_at,due_at,note").in("user_id", ids).is("cancelled_at", null).order("id").range(a, b)),
  ]);

  const answers = flagQuestions.length
    ? await readIn((submissions as any[]).map((s) => String(s.id)), (ids, a, b) =>
        db.from("nf_answers").select("submission_id,question_id,value_text,value_json").in("submission_id", ids).in("question_id", flagQuestions).order("id").range(a, b))
    : [];

  const handling = new Map<string, HandlingMeet[]>();
  if (needs.handling && clientIds.length) {
    const { loadHandlingSetup } = await import("@/lib/competition/handling-setup.server");
    const termsAt = await readIn(clientIds, (ids, a, b) =>
      db.from("competition_handling").select("client_id,competition_id,terms_accepted_at").in("client_id", ids).order("client_id").range(a, b));
    for (const part of chunks(clientIds, 10)) {
      const loaded = await Promise.all(part.map((id) => loadHandlingSetup(db, id)));
      part.forEach((id, i) => {
        handling.set(id, loaded[i].map((m) => ({
          id: m.id,
          name: m.name,
          date: m.date,
          intakeDone: m.intakeDone,
          termsDone: m.termsDone,
          termsAcceptedAt: (termsAt as any[]).find((t) => t.client_id === id && String(t.competition_id) === m.id)?.terms_accepted_at ?? null,
        })));
      });
    }
  }

  return users.map((userId): Subject => {
    const myRoles = (roles as any[]).filter((r) => r.user_id === userId).map((r) => String(r.role));
    const owner = (owners as any[]).find((o) => o.user_id === userId) ?? null;
    const c = clientOf.get(userId) ?? null;
    const clientId = c ? String(c.id) : null;
    const profile = (profiles as any[]).find((p) => p.id === userId) ?? null;
    const member = (members as any[]).find((m) => m.user_id === userId) ?? null;
    const app = (appMembers as any[]).find((m) => m.user_id === userId) ?? null;
    const team = myRoles.some((r) => TEAM_ROLE_SET.has(r)) || !!owner;
    const myEnrollments = (enrollments as any[]).filter((e) => e.client_id === clientId).map((e) => String(first<any>(e.coaching_packages)?.slug ?? ""));
    const meets = clientId ? handling.get(clientId) ?? [] : [];
    const scope = c ? accountSetupRequirements(c.service_tier, myEnrollments, meets.length > 0) : null;
    const goalsRow = (goals as any[]).find((g) => g.client_id === clientId);
    const mySessions = (sessions as any[]).filter((s) => s.client_id === clientId && !/cancel/i.test(String(s.status ?? "")));
    const upcoming = mySessions.filter((s) => s.starts_at && s.starts_at >= nowIso && /sched/i.test(String(s.status ?? "Scheduled")));
    const latestSig = (signatures as any[]).find((s) => s.client_id === clientId) ?? null;
    const state = (agreementStates as any[]).find((s) => s.client_id === clientId) ?? null;
    const coaching: CoachingEvidence | null = clientId && needs.coaching
      ? {
          latestSignature: latestSig
            ? {
                id: String(latestSig.id),
                version: String(first<any>(latestSig.coaching_agreement_versions)?.version ?? "0"),
                signedAt: String(latestSig.signed_at),
                typedName: String(latestSig.typed_name ?? ""),
                method: latestSig.signature_method === "drawn" ? "drawn" : "typed",
              }
            : null,
          exempt: state?.exempt_kind ? { kind: state.exempt_kind, note: state.exempt_note ?? null, setAt: state.exempt_set_at ?? null } : null,
          resignRequestedAt: state?.resign_requested_at ?? null,
          resignNote: state?.resign_note ?? null,
        }
      : null;
    const legal: LegalAcceptance[] = (acceptances as any[])
      .filter((a) => a.user_id === userId)
      .map((a) => ({
        id: String(a.id),
        documentId: String(a.document_id),
        versionId: String(a.version_id),
        versionNumber: first<any>(a.version)?.version_number ?? null,
        acceptedAt: String(a.accepted_at),
        revokedAt: a.revoked_at ?? null,
        signatureMethod: String(a.signature_method),
        contextRef: a.context_ref ?? null,
        checkboxChecked: a.checkbox_checked ?? null,
        acknowledgementText: a.acknowledgement_text ?? null,
      }));
    const forms: FormSubmission[] = (submissions as any[])
      .filter((s) => s.client_id === clientId)
      .map((s) => {
        const mine = (answers as any[]).filter((x) => x.submission_id === s.id);
        const byQuestion: Record<string, string> = {};
        for (const x of mine) {
          const v = x.value_text ?? (typeof x.value_json === "string" ? x.value_json : null);
          if (v != null) byQuestion[String(x.question_id)] = String(v);
        }
        return { id: String(s.id), formId: String(s.form_id), submittedAt: String(s.submitted_at), reviewedAt: s.reviewed_at ?? null, answers: byQuestion };
      });
    const myExemptions: Exemption[] = (exemptions as any[])
      .filter((e) => e.user_id === userId)
      .map((e) => ({ id: String(e.id), ruleId: String(e.rule_id), kind: e.kind, note: e.note ?? null, setAt: String(e.set_at), documentId: e.document_id ?? null, versionNumber: e.version_number ?? null }));
    const myAssignments: Assignment[] = (assignments as any[])
      .filter((x) => x.user_id === userId)
      .map((x) => ({ id: String(x.id), ruleId: String(x.rule_id), assignedAt: String(x.assigned_at), dueAt: x.due_at ?? null, note: x.note ?? null }));
    const name = String(c?.full_name ?? profile?.full_name ?? "").trim() || String(profile?.email ?? "").split("@")[0] || "Account";
    // When they joined: the team (for a team rule's grace), else their athlete account.
    const startedAt = team ? (member?.joined_at ?? owner?.created_at ?? profile?.created_at ?? null) : (c?.created_at ?? profile?.created_at ?? null);
    return {
      userId,
      clientId,
      name,
      startedAt,
      roles: myRoles,
      isOwner: !!owner,
      client: c
        ? {
            tier: c.service_tier === "self_serve" ? "self_serve" : c.service_tier ? "coaching" : null,
            status: c.status ?? null,
            archived: !!c.archived,
            portalDisabled: !!c.portal_access_disabled,
            dateOfBirth: c.date_of_birth ?? null,
            goalsRequired: !!scope?.generalGoals,
            goalsComplete: isGoalsSetupComplete(goalsRow, !!scope?.nutritionOnly),
          }
        : null,
      approvedForCoaching: (approvals as any[]).some((x) => x.client_id === clientId),
      paidMembership: !!app?.stripe_subscription_id,
      premium: !!app && (premium as any[]).some((p) => p.member_id === app.id && (!p.expires_at || p.expires_at > nowIso)),
      inPerson: mySessions.length > 0,
      nextInPersonAt: upcoming[0]?.starts_at ?? null,
      engagement: member?.engagement === "employee" || member?.engagement === "contractor" ? member.engagement : null,
      independentCoach: false,
      handlingMeets: meets,
      legal,
      coaching,
      forms,
      exemptions: myExemptions,
      assignments: myAssignments,
    };
  });
}

/**
 * Who could have requirements: every login with an athlete record that's in
 * use, and every team login. A login with no athlete record and no team role
 * has none.
 */
export async function loadPeopleIds(db: Db, opts: { clients?: boolean; team?: boolean; clientIds?: readonly string[] }): Promise<string[]> {
  const ids = new Set<string>();
  if (opts.clients || opts.clientIds) {
    const rows = await (opts.clientIds
      ? readIn(opts.clientIds as string[], (ids2, a, b) => db.from("clients").select("user_id,status,archived,portal_access_disabled").in("id", ids2).not("user_id", "is", null).order("id").range(a, b))
      : readAll((a, b) => db.from("clients").select("user_id,status,archived,portal_access_disabled").not("user_id", "is", null).eq("archived", false).order("id").range(a, b)));
    for (const c of rows as any[]) {
      if (c.archived || c.portal_access_disabled || ACTIVE_STATUSES_OUT.has(String(c.status ?? ""))) continue;
      ids.add(String(c.user_id));
    }
  }
  if (opts.team) {
    const [roles, owners] = await Promise.all([
      readAll((a, b) => db.from("user_roles").select("user_id,role").in("role", [...TEAM_ROLE_SET]).order("user_id").range(a, b)),
      readAll((a, b) => db.from("business_owners").select("user_id").order("user_id").range(a, b)),
    ]);
    for (const r of [...(roles as any[]), ...(owners as any[])]) ids.add(String(r.user_id));
  }
  return [...ids];
}
