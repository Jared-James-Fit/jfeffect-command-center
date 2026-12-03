/**
 * The one model of who has to complete what (Dec 2 2026): agreements, the
 * documents that need a tick, and the setup forms a service needs. Pure, no I/O.
 *
 * A requirement *rule* (requirement_rules) points at exactly one source of
 * evidence: a legal document (legal_documents → legal_acceptances), the
 * Coaching Agreement (coaching_agreement_signatures), a native form
 * (nf_submissions) or a system check (Goals & Setup, a meet's setup and
 * handling terms). The evidence never moves and is never written here:
 * whether something is done is worked out from it every time, so nothing is
 * ever recorded as accepted that wasn't (engine.ts).
 *
 * Who a rule is for is a set of relationship tags read from the person's own
 * records (`deriveTags`), never typed in, except a team member's engagement
 * (employee or contractor), which the owner sets on the Team page.
 */
import { isMinor } from "@/lib/coaching-agreement/rules";

/** Every relationship JF Effect has with someone, as the rules name it. */
export const RELATIONSHIP_TAGS = [
  "athlete", // a login with an active athlete record (coaching client or member)
  "coaching_client", // asked for the Coaching Agreement (getMyAgreementState's rule)
  "member", // a self-serve JF member (free)
  "paid_member", // a member with a paid membership subscription (legacy)
  "premium",
  "in_person", // trains with a coach in person (credit-using PT sessions)
  "competition_handling", // has a meet JF Effect handles
  "minor", // under 18 by their date of birth
  "team", // any staff login (admin, coach, finance…)
  "team_admin",
  "team_coach",
  "team_finance",
  "team_employee",
  "team_contractor",
  "owner", // the business owner (business_owners): signs nothing to himself
  "independent_coach", // a coach running their own business on the platform (future)
  "assigned", // only ever by an explicit assignment to the person
] as const;
export type RelationshipTag = (typeof RELATIONSHIP_TAGS)[number];

/**
 * Tags that describe someone's place on the team. A rule for these is a team
 * rule: only the person and the admin ever see it (never a coach, never the
 * view-only finance login).
 */
export const TEAM_TAGS: readonly RelationshipTag[] = [
  "team", "team_admin", "team_coach", "team_finance", "team_employee", "team_contractor", "owner", "independent_coach",
];

export const TAG_LABEL: Record<RelationshipTag, string> = {
  athlete: "Everyone with an athlete account",
  coaching_client: "Coaching clients",
  member: "JF members",
  paid_member: "Paid members",
  premium: "Premium members",
  in_person: "In-person training clients",
  competition_handling: "Athletes JF Effect handles at a meet",
  minor: "Athletes under 18",
  team: "The team",
  team_admin: "Admins",
  team_coach: "Coaches",
  team_finance: "Finance",
  team_employee: "Employees",
  team_contractor: "Contractors",
  owner: "The owner",
  independent_coach: "Independent coaches",
  assigned: "Only people it's assigned to",
};

export const RULE_SOURCES = ["legal_document", "coaching_agreement", "native_form", "system"] as const;
export type RuleSource = (typeof RULE_SOURCES)[number];

export const SYSTEM_CHECKS = ["goals_setup", "competition_setup", "handling_terms"] as const;
export type SystemCheck = (typeof SYSTEM_CHECKS)[number];

/**
 * How strictly a rule is asked for:
 *   track   on the tracker and the person's account, nothing else
 *   remind  a quiet prompt that never blocks
 *   gate    blocks the person's side of the app (the portal for an athlete,
 *           admin for the team) until it's done, once live and past its grace
 */
export const ENFORCEMENTS = ["track", "remind", "gate"] as const;
export type Enforcement = (typeof ENFORCEMENTS)[number];

/** When it's needed. */
export const STAGES = ["account", "before_service", "before_feature", "ongoing"] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_LABEL: Record<Stage, string> = {
  account: "When the account is set up",
  before_service: "Before the service starts",
  before_feature: "Before using the feature",
  ongoing: "Ongoing",
};

export const ENFORCEMENT_LABEL: Record<Enforcement, string> = {
  track: "Track only",
  remind: "Remind",
  gate: "Required to continue",
};

/**
 * Rules an existing flow already enforces and collects. The engine only
 * reports on them, so the tracker always agrees with what the person sees;
 * the generic Exempt and Assign actions are never offered on them (the
 * Coaching Agreement keeps its own exemption).
 *   portal_gate        Terms of Service and Privacy Policy (LegalAcceptanceGate)
 *   member_agreement   the Membership Agreement (MemberAgreementGate)
 *   coaching_agreement the Coaching Agreement (CoachingAgreementProvider, /setup)
 *   setup              Goals & Setup and a meet's setup and handling terms
 */
export const MANAGED_BY = ["portal_gate", "member_agreement", "coaching_agreement", "setup"] as const;
export type ManagedBy = (typeof MANAGED_BY)[number];

export const MANAGED_LABEL: Record<ManagedBy, string> = {
  portal_gate: "Asked before the app opens",
  member_agreement: "Asked before the member's app opens",
  coaching_agreement: "Signed in setup, before the app opens",
  setup: "Part of account setup",
};

export type RuleOptions = {
  /** The first version of a legal document this rule asks for (Membership Agreement: 3). */
  minVersion?: number;
  /** Only acceptances made through a specific flow count (Membership Agreement: the in-app one). */
  acceptance?: "member_app";
  /**
   * An acceptance of an earlier version still counts when every version since
   * was published without asking for re-acceptance (Terms and Privacy, as the
   * app has always read them). Never past a version that asked again.
   */
  carryForward?: boolean;
  /** A native form is asked again once its last response is older than this. */
  maxAgeDays?: number;
  /**
   * A native form's response that answers any of these questions with this
   * value needs the coach's review before it counts (the health screening:
   * a "Yes" needs clearance).
   */
  flagWhen?: { questionIds: string[]; equals: string };
};

export type RequirementRule = {
  id: string;
  key: string;
  /** An existing flow enforces it; the engine only reports (null: the engine enforces it). */
  managedBy: ManagedBy | null;
  title: string;
  description: string | null;
  source: RuleSource;
  legalDocumentId: string | null;
  formId: string | null;
  systemCheck: SystemCheck | null;
  audiences: RelationshipTag[];
  excludes: RelationshipTag[];
  stage: Stage;
  enforcement: Enforcement;
  /** Days people who were already here get before a new `gate` rule blocks them. */
  graceDays: number;
  options: RuleOptions;
  active: boolean;
  /** When the rule (as it is now) started applying. */
  activatedAt: string;
  sort: number;
};

/** A team rule (only the person and the admin see it) or a client rule. */
export function ruleKind(rule: Pick<RequirementRule, "audiences">): "team" | "client" {
  const named = rule.audiences.filter((t) => t !== "assigned");
  return named.length > 0 && named.every((t) => TEAM_TAGS.includes(t)) ? "team" : "client";
}

// ---------------------------------------------------------------------------
// Sources (shared across everyone) and evidence (one person's)
// ---------------------------------------------------------------------------

export type LegalVersion = {
  id: string;
  versionNumber: number;
  status: "draft" | "published" | "archived";
  needsLegalReview: boolean;
  requiresReacceptance: boolean;
  publishedAt: string | null;
  signatureMethod: string;
  title: string;
};

export type LegalSource = {
  id: string;
  slug: string;
  title: string;
  archived: boolean;
  emergencyDisabled: boolean;
  current: LegalVersion | null;
  /**
   * The newest published version at or below the current one that asked
   * everyone to accept again: no acceptance below it ever counts now.
   */
  reacceptFloor: number | null;
};

export type FormSource = { id: string; title: string; active: boolean; archived: boolean };

export type Sources = {
  legal: Record<string, LegalSource>;
  forms: Record<string, FormSource>;
};

export type LegalAcceptance = {
  id: string;
  documentId: string;
  versionId: string;
  versionNumber: number | null;
  acceptedAt: string;
  revokedAt: string | null;
  signatureMethod: string;
  contextRef: string | null;
  checkboxChecked: boolean | null;
  acknowledgementText: string | null;
};

export type CoachingSignature = {
  id: string;
  version: string;
  signedAt: string;
  typedName: string;
  method: "drawn" | "typed";
};

export type CoachingEvidence = {
  latestSignature: CoachingSignature | null;
  exempt: { kind: "offline_signed" | "not_required"; note: string | null; setAt: string | null } | null;
  resignRequestedAt: string | null;
  resignNote: string | null;
};

export type FormSubmission = {
  id: string;
  formId: string;
  submittedAt: string;
  /** Staff marked it reviewed. */
  reviewedAt: string | null;
  /** Answers a rule's `flagWhen` names (question id → value as text). */
  answers?: Record<string, string>;
};

export type HandlingMeet = {
  id: string;
  name: string;
  date: string;
  intakeDone: boolean;
  termsDone: boolean;
  termsAcceptedAt: string | null;
};

export type Exemption = {
  id: string;
  ruleId: string;
  kind: "signed_elsewhere" | "not_applicable";
  /** Only ever shown to staff. */
  note: string | null;
  setAt: string;
  /** A filed copy (Documents). */
  documentId: string | null;
  /** The legal document's version when it was given: it lapses once a later version asks again. */
  versionNumber: number | null;
};

export type Assignment = {
  id: string;
  ruleId: string;
  assignedAt: string;
  dueAt: string | null;
  note: string | null;
};

/** Everything about one person the rules read. Gathered on the server after the caller is authorized. */
export type Subject = {
  userId: string;
  clientId: string | null;
  name: string;
  /** When they joined: the account (an athlete) or the team. */
  startedAt: string | null;
  roles: string[];
  /** business_owners, and only that. */
  isOwner: boolean;
  client: {
    tier: "coaching" | "self_serve" | null;
    status: string | null;
    archived: boolean;
    portalDisabled: boolean;
    dateOfBirth: string | null;
    /** Goals & Setup is part of their setup (accountSetupRequirements). */
    goalsRequired: boolean;
    goalsComplete: boolean;
  } | null;
  /** A member the coach approved for coaching signs the Coaching Agreement before paying. */
  approvedForCoaching?: boolean;
  paidMembership: boolean;
  premium: boolean;
  inPerson: boolean;
  /** Their next booked in-person session, if any: when a before-service rule is due. */
  nextInPersonAt: string | null;
  /** JF Effect's own team row only (organization_members, org = JF Effect). */
  engagement: "employee" | "contractor" | null;
  independentCoach: boolean;
  handlingMeets: HandlingMeet[];
  legal: LegalAcceptance[];
  coaching: CoachingEvidence | null;
  forms: FormSubmission[];
  exemptions: Exemption[];
  assignments: Assignment[];
};

export const TEAM_ROLES = ["admin", "coach", "finance", "media_manager", "specialist"] as const;

/** The same "active" the Coaching Agreement asks with (coaching-agreement.functions.ts isActiveClient). */
export function isActiveAthlete(c: Subject["client"]): boolean {
  if (!c || c.archived || c.portalDisabled) return false;
  return c.status !== "Archived" && c.status !== "Deactivated";
}

/** The relationships one person has with JF Effect, from their own records. */
export function deriveTags(s: Subject, now: Date): Set<RelationshipTag> {
  const tags = new Set<RelationshipTag>();
  const c = s.client;
  if (isActiveAthlete(c)) {
    tags.add("athlete");
    // Anyone not self-serve signs the Coaching Agreement (and a member the
    // coach approved for coaching), except admins and coaches (getMyAgreementState).
    const staffSigner = s.roles.includes("admin") || s.roles.includes("coach");
    if ((c!.tier !== "self_serve" || s.approvedForCoaching) && !staffSigner) tags.add("coaching_client");
    if (c!.tier === "self_serve") {
      tags.add("member");
      if (s.paidMembership) tags.add("paid_member");
    }
    if (s.premium) tags.add("premium");
    if (s.inPerson) tags.add("in_person");
    if (isMinor(c!.dateOfBirth, now)) tags.add("minor");
  }
  if (s.handlingMeets.length) tags.add("competition_handling");
  const team = s.roles.filter((r) => (TEAM_ROLES as readonly string[]).includes(r));
  if (team.length || s.isOwner) tags.add("team");
  if (team.includes("admin")) tags.add("team_admin");
  if (team.includes("coach")) tags.add("team_coach");
  if (team.includes("finance")) tags.add("team_finance");
  if (s.isOwner) tags.add("owner");
  if (s.engagement === "employee") tags.add("team_employee");
  if (s.engagement === "contractor") tags.add("team_contractor");
  if (s.independentCoach) tags.add("independent_coach");
  return tags;
}

/** Whether a rule is for this person: by their relationships or by an assignment. */
export function ruleApplies(rule: RequirementRule, tags: ReadonlySet<RelationshipTag>, assigned: boolean): boolean {
  if (!rule.active) return false;
  if (rule.excludes.some((t) => tags.has(t))) return false;
  if (assigned) return true;
  return rule.audiences.some((t) => t !== "assigned" && tags.has(t));
}

/** "Coaching clients, In-person training clients" — who a rule is for, in words. */
export function audienceWords(rule: Pick<RequirementRule, "audiences" | "excludes">): string {
  const who = rule.audiences.map((t) => TAG_LABEL[t]).join(", ") || "Nobody";
  const not = rule.excludes.length ? ` (not ${rule.excludes.map((t) => TAG_LABEL[t].toLowerCase()).join(", ")})` : "";
  return who + not;
}
