/**
 * Manage account (Dec 11 2026): what someone is (a member or a coaching client),
 * who coaches them, their coaching package and how their access is covered, as
 * one change with one review. Pure: the screen and the server both use it, and
 * the server applies the change in one transaction (`account_manage_apply`).
 *
 * Billing is never part of it: nothing here charges, subscribes, cancels or
 * makes a payment link. When the change and what they pay disagree, the review
 * says so and Billing stays where it's handled.
 */
import { SERVICE_KEYS, SERVICE_NAMES, type OrganizationSettings, type ServiceKey, type ServiceOverrides } from "@/lib/client-service-organization";

export type AccountTier = "coaching" | "self_serve";
/** How a coaching client's access is covered: what billing says, free, or paid outside the app. */
export type AccessChoice = "standard" | "complimentary" | "external";

/** Labels the admin can still set by hand. Online coaching is never one: it follows the account. */
export const LABEL_KEYS = ["personal_training", "competition_prep", "nutrition", "handling"] as const satisfies readonly ServiceKey[];
export type LabelKey = (typeof LABEL_KEYS)[number];

export type ManageCoach = { id: string; name: string };
export type ManagePackage = { id: string; slug: string; name: string; priceCents: number; includedCalls: number };
export type Charge = { name: string; nextCharge: string | null };

export type ManageAccountState = {
  clientId: string;
  name: string;
  tier: AccountTier;
  status: string | null;
  /** app_members.account_type for a member: app_member, program_only, jf_member. */
  memberType: string | null;
  hasLogin: boolean;
  inactive: boolean;
  coachId: string | null;
  packageId: string | null;
  enrollmentId: string | null;
  overrideId: string | null;
  access: AccessChoice;
  /** an override the admin set some other way (an end date, another reason): shown, kept unless changed */
  accessNote: string | null;
  labels: { revision: string | null; settings: OrganizationSettings; detected: ServiceKey[] };
  billing: {
    label: string;
    liveCharges: Charge[];
    endingCharges: Charge[];
    owedCents: number;
    upcomingSessions: number;
  };
  coaches: ManageCoach[];
  packages: ManagePackage[];
};

export type ManageAccountTarget = {
  tier: AccountTier;
  coachId: string | null;
  packageId: string | null;
  access: AccessChoice;
  labels: Partial<Record<LabelKey, boolean>>;
};

export type ChangeRow = { label: string; from: string; to: string };
export type ChangeSummary = {
  name: string;
  changed: boolean;
  rows: ChangeRow[];
  gained: string[];
  lost: string[];
  notes: string[];
  warnings: string[];
};

const MEMBER_TYPES: Record<string, string> = {
  app_member: "Free app",
  jf_member: "Free app",
  program_only: "Program Only",
};

export function accountLabel(tier: AccountTier, memberType: string | null): string {
  if (tier === "coaching") return "Coaching client";
  const kind = memberType ? MEMBER_TYPES[memberType] : null;
  return kind ? `Member · ${kind}` : "Member";
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

const coachName = (s: ManageAccountState, id: string | null) =>
  id ? (s.coaches.find((c) => c.id === id)?.name ?? "A former coach") : "No coach";

export function directoryPlacement(s: ManageAccountState, tier: AccountTier, coachId: string | null): string {
  if (tier === "self_serve") return "Members";
  if (!coachId) return "Clients · Unassigned";
  const coach = s.coaches.find((c) => c.id === coachId);
  return coach ? `${firstName(coach.name)}'s clients` : "Clients";
}

const packageName = (s: ManageAccountState, id: string | null) =>
  id ? (s.packages.find((p) => p.id === id)?.name ?? "A retired package") : "No package on file";

export const ACCESS_LABELS: Record<AccessChoice, string> = {
  standard: "Follows billing",
  complimentary: "Complimentary (nothing billed)",
  external: "Paid outside JF Effect",
};

/** Saved label overrides as the screen's checkboxes (online is never a label). */
export function labelsFromSettings(settings: OrganizationSettings): Partial<Record<LabelKey, boolean>> {
  const out: Partial<Record<LabelKey, boolean>> = {};
  for (const key of LABEL_KEYS) {
    const v = settings.overrides[key];
    if (v !== undefined) out[key] = v;
  }
  return out;
}

export function labelIncluded(s: ManageAccountState, labels: ManageAccountTarget["labels"], key: LabelKey): boolean {
  return labels[key] ?? s.labels.detected.includes(key);
}

/** Toggle a label: back to automatic when it matches what the records show. */
export function toggleLabel(
  s: ManageAccountState,
  labels: ManageAccountTarget["labels"],
  key: LabelKey,
  on: boolean,
): ManageAccountTarget["labels"] {
  const next = { ...labels };
  if (on === s.labels.detected.includes(key)) delete next[key];
  else next[key] = on;
  return next;
}

export function initialTarget(s: ManageAccountState): ManageAccountTarget {
  return {
    tier: s.tier,
    coachId: s.tier === "coaching" ? s.coachId : null,
    packageId: s.packageId,
    access: s.access,
    labels: labelsFromSettings(s.labels.settings),
  };
}

/** A member never has a coach, a coaching package or coaching access. */
export function normalizeTarget(t: ManageAccountTarget): ManageAccountTarget {
  if (t.tier === "coaching") return t;
  return { ...t, coachId: null, packageId: null, access: "standard" };
}

/** The settings to save, or null when the labels didn't change (and no stale "online" label is left to clear). */
export function labelSettingsToSave(s: ManageAccountState, t: ManageAccountTarget): OrganizationSettings | null {
  const saved = s.labels.settings;
  const target = normalizeTarget(t);
  const overrides: ServiceOverrides = {};
  // a coaching client can keep "not online" (e.g. personal training only); a member never has an online label
  if (target.tier === "coaching" && saved.overrides.online === false) overrides.online = false;
  for (const key of LABEL_KEYS) if (target.labels[key] !== undefined) overrides[key] = target.labels[key];
  const same = SERVICE_KEYS.every((k) => saved.overrides[k] === overrides[k]);
  if (same) return null;
  const primary = saved.primary === "online" && target.tier !== "coaching" ? null : saved.primary;
  return { overrides, primary };
}

function coachingFeatures(s: ManageAccountState, packageId: string | null): string[] {
  const pkg = s.packages.find((p) => p.id === packageId);
  const base = ["Coach chat", "Check-ins", "Coaching agreement", "Nutrition plans", "PT booking"];
  if (!pkg) return base;
  if (pkg.slug === "nutrition") return ["Coach chat", "Nutrition check-ins", "Nutrition plan", "Coaching agreement"];
  return pkg.includedCalls > 0 ? [...base, `${pkg.includedCalls} video call${pkg.includedCalls === 1 ? "" : "s"} a month`] : base;
}

export function summarizeChange(s: ManageAccountState, raw: ManageAccountTarget): ChangeSummary {
  const t = normalizeTarget(raw);
  const rows: ChangeRow[] = [];
  const gained: string[] = [];
  const lost: string[] = [];
  const notes: string[] = [];
  const warnings: string[] = [];

  const fromCoach = s.tier === "coaching" ? s.coachId : null;
  const tierChanged = t.tier !== s.tier;
  // a member left with a coach by an old direct edit is a change too: the coach goes
  const coachChanged = t.coachId !== fromCoach || (t.tier === "self_serve" && !!s.coachId);
  const packageChanged = t.packageId !== s.packageId;
  const accessChanged = t.access !== s.access;
  const labelSettings = labelSettingsToSave(s, t);

  if (tierChanged) rows.push({ label: "Account", from: accountLabel(s.tier, s.memberType), to: accountLabel(t.tier, s.memberType) });
  if (coachChanged) {
    // a member left with a coach by an old direct edit was never coached: say so
    const from = s.tier === "self_serve" && s.coachId ? `${coachName(s, s.coachId)} (label only, not coaching)` : coachName(s, fromCoach);
    rows.push({ label: "Coach", from, to: coachName(s, t.coachId) });
  }
  const fromPlace = directoryPlacement(s, s.tier, fromCoach);
  const toPlace = directoryPlacement(s, t.tier, t.coachId);
  if (fromPlace !== toPlace) rows.push({ label: "Directory", from: fromPlace, to: toPlace });
  if (packageChanged) rows.push({ label: "Package", from: packageName(s, s.packageId), to: packageName(s, t.packageId) });
  if (accessChanged) rows.push({ label: "Access", from: ACCESS_LABELS[s.access], to: ACCESS_LABELS[t.access] });
  if (labelSettings) {
    const names = (on: (k: LabelKey) => boolean) => LABEL_KEYS.filter(on).map((k) => SERVICE_NAMES[k]).join(", ") || "None";
    const before = names((k) => s.labels.settings.overrides[k] ?? s.labels.detected.includes(k));
    const after = names((k) => labelIncluded(s, t.labels, k));
    if (before !== after) rows.push({ label: "Services", from: before, to: after });
  }

  const changed = tierChanged || coachChanged || packageChanged || accessChanged || !!labelSettings;

  if (tierChanged && t.tier === "coaching") {
    gained.push(...coachingFeatures(s, t.packageId));
    notes.push("Same account: workouts, programs, records, messages and progress all stay.");
  } else if (tierChanged) {
    lost.push(...coachingFeatures(s, s.packageId));
    notes.push("They keep the free app: workouts, programs, Crew, food log and progress. Their coach chat history stays.");
  } else if (t.tier === "coaching" && packageChanged) {
    const before = new Set(coachingFeatures(s, s.packageId));
    const after = new Set(coachingFeatures(s, t.packageId));
    gained.push(...[...after].filter((f) => !before.has(f)));
    lost.push(...[...before].filter((f) => !after.has(f)));
  }
  if (coachChanged && t.tier === "coaching" && fromCoach && t.coachId)
    notes.push(`${firstName(coachName(s, fromCoach))} loses access; ${firstName(coachName(s, t.coachId))} gets their full history.`);
  if (t.tier === "coaching" && !t.coachId) warnings.push("No coach: only admins will see them until a coach is assigned.");
  if (tierChanged && t.tier === "coaching" && !s.hasLogin)
    notes.push("They haven't signed in yet: coaching starts when they do.");

  // billing is never changed here; say where it disagrees
  const live = s.billing.liveCharges.map((c) => c.name).join(", ");
  if (live && t.tier === "self_serve" && tierChanged)
    warnings.push(`${live} keeps charging. Stop it from Billing if it should end.`);
  if (live && t.tier === "coaching" && accessChanged && t.access === "complimentary")
    warnings.push(`${live} is still billing them. Marked complimentary, it keeps charging until you stop it in Billing.`);
  if (live && t.tier === "coaching" && packageChanged)
    warnings.push(`${live} keeps its current price. Change what they pay from Billing.`);
  if (s.billing.owedCents > 0 && (tierChanged || packageChanged))
    notes.push(`They still owe $${(s.billing.owedCents / 100).toFixed(2)}; that stays owed.`);
  if (tierChanged && t.tier === "self_serve" && s.billing.upcomingSessions > 0)
    notes.push(`${s.billing.upcomingSessions} booked session${s.billing.upcomingSessions === 1 ? " stays" : "s stay"} booked.`);

  return { name: s.name, changed, rows, gained, lost, notes, warnings };
}

/** What the server must find before it writes (anything else: someone changed it first). */
export function expectedOf(s: ManageAccountState) {
  return {
    tier: s.tier,
    coach_id: s.coachId,
    enrollment_id: s.enrollmentId,
    override_id: s.overrideId,
  };
}

/** One line for the audit record. */
export function auditSummary(sum: ChangeSummary): string {
  return sum.rows.map((r) => `${r.label}: ${r.from} → ${r.to}`).join("; ").slice(0, 500) || "No change";
}

/** After saving: does what's stored now match what was asked? */
export function persistedMismatch(after: ManageAccountState, raw: ManageAccountTarget): string | null {
  const t = normalizeTarget(raw);
  if (after.tier !== t.tier) return "account type";
  if ((after.tier === "coaching" ? after.coachId : null) !== t.coachId) return "coach";
  if (after.packageId !== t.packageId) return "package";
  if (after.access !== t.access) return "access";
  return null;
}
