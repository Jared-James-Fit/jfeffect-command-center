/**
 * Manage account, server side (Dec 11 2026). Reads everything the review needs
 * in one go, and applies a change through `account_manage_apply` (one
 * transaction, admin's own login so every audit trigger names them), then reads
 * the account again and only reports success when what's stored matches.
 * Never touches billing: no sale, charge, subscription or payment link.
 */
import {
  auditSummary,
  expectedOf,
  labelsFromSettings,
  normalizeTarget,
  labelSettingsToSave,
  persistedMismatch,
  summarizeChange,
  type AccessChoice,
  type ManageAccountState,
  type ManageAccountTarget,
} from "./manage-account";

type Db = any;
type Context = { supabase: any; userId: string };

export const STALE = "This account was just changed by someone else. Reopen Manage account and try again.";
const LIVE = ["active", "trialing", "past_due", "unpaid"];
const PAID_OUTSIDE = "Paid outside JF Effect";

export async function assertAccountAdmin(context: Context): Promise<void> {
  const { data, error } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
  if (error || !data) throw new Error("Only an admin can change an account.");
}

function accessOf(o: { mode: string; reason: string | null; ends_on: string | null } | null): {
  access: AccessChoice;
  note: string | null;
} {
  if (!o) return { access: "standard", note: null };
  const until = o.ends_on ? ` until ${o.ends_on}` : "";
  if (o.mode === "complimentary") return { access: "complimentary", note: until ? `Complimentary${until}` : null };
  if (o.reason === PAID_OUTSIDE) return { access: "external", note: until ? `Paid outside JF Effect${until}` : null };
  return { access: "standard", note: `Access kept by an admin${until}${o.reason ? `: ${o.reason}` : ""}` };
}

export async function readManageAccount(db: Db, clientId: string): Promise<ManageAccountState> {
  const { data: c, error } = await db
    .from("clients")
    .select("id, user_id, full_name, email, service_tier, status, archived, deactivated_at, assigned_coach_id, payment_status")
    .eq("id", clientId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!c) throw new Error("No such account.");
  const nowIso = new Date().toISOString();
  const [enrollment, override, member, subs, owed, sessions, coaches, packages, deletion] = await Promise.all([
    db.from("coaching_package_enrollments").select("id, package_id").eq("client_id", clientId).eq("status", "active").maybeSingle(),
    db.from("client_access_overrides").select("id, mode, reason, ends_on").eq("client_id", clientId).is("revoked_at", null).maybeSingle(),
    c.user_id
      ? db.from("app_members").select("account_type, stripe_subscription_id, subscription_status").eq("user_id", c.user_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    db
      .from("purchase_records")
      .select("offer_name, stripe_subscription_status, cancel_at_period_end, next_billing_date")
      .eq("client_id", clientId)
      .is("archived_at", null)
      .not("stripe_subscription_id", "is", null),
    db.from("purchase_records").select("amount_outstanding_cents").eq("client_id", clientId).is("archived_at", null).gt("amount_outstanding_cents", 0),
    db.from("pt_sessions").select("id", { count: "exact", head: true }).eq("client_id", clientId).eq("status", "Scheduled").gt("starts_at", nowIso),
    db.from("coaches").select("id, full_name, status, archived").order("full_name"),
    db
      .from("coaching_packages")
      .select("id, slug, name, price_cents, included_calls, sort_order")
      .eq("kind", "subscription")
      .eq("status", "active")
      .order("sort_order"),
    db.from("account_deletions").select("id").eq("client_id", clientId).eq("status", "pending").limit(1),
  ]);
  for (const r of [enrollment, override, member, subs, owed, sessions, coaches, packages, deletion]) {
    if (r.error) throw new Error(r.error.message);
  }
  const { loadServiceOrganizations } = await import("@/lib/client-service-organization.server");
  const org = (await loadServiceOrganizations(db, [clientId])).get(clientId);

  const subRows = (subs.data ?? []) as any[];
  const liveCharges = subRows
    .filter((s) => LIVE.includes(String(s.stripe_subscription_status ?? "")) && !s.cancel_at_period_end)
    .map((s) => ({ name: s.offer_name ?? "Subscription", nextCharge: s.next_billing_date ?? null }));
  const endingCharges = subRows
    .filter((s) => ["active", "trialing"].includes(String(s.stripe_subscription_status ?? "")) && !!s.cancel_at_period_end)
    .map((s) => ({ name: s.offer_name ?? "Subscription", nextCharge: s.next_billing_date ?? null }));
  const m = member.data as any;
  if (m?.stripe_subscription_id && !["cancelled", "canceled", "expired"].includes(String(m.subscription_status ?? "").toLowerCase()))
    liveCharges.push({ name: "JF Membership", nextCharge: null });

  const accessRead = accessOf(override.data as any);
  // the older "No payment needed" switch counts as complimentary when nothing else is set
  const legacyComp = !override.data && c.service_tier !== "self_serve" && String(c.payment_status ?? "").toLowerCase() === "complimentary";
  const access: AccessChoice = legacyComp ? "complimentary" : accessRead.access;
  const note = legacyComp ? "Marked “No payment needed”" : accessRead.note;
  const allCoaches = (coaches.data ?? []) as any[];
  return {
    clientId: c.id,
    name: c.full_name || c.email || "This person",
    tier: c.service_tier === "self_serve" ? "self_serve" : "coaching",
    status: c.status ?? null,
    memberType: m?.account_type ?? null,
    hasLogin: !!c.user_id,
    inactive:
      !!c.archived || !!c.deactivated_at || ["Deactivated", "Deleted", "Archived"].includes(String(c.status ?? "")) ||
      ((deletion.data ?? []) as any[]).length > 0,
    coachId: c.assigned_coach_id ?? null,
    packageId: (enrollment.data as any)?.package_id ?? null,
    enrollmentId: (enrollment.data as any)?.id ?? null,
    overrideId: (override.data as any)?.id ?? null,
    access,
    accessNote: note,
    labels: {
      revision: org?.revision ?? null,
      settings: org?.organization.preferences ?? { overrides: {}, primary: null },
      detected: org?.organization.detected ?? [],
    },
    billing: {
      label: org?.billing?.label ?? "No billing on file",
      liveCharges,
      endingCharges,
      owedCents: ((owed.data ?? []) as any[]).reduce((n, r) => n + Number(r.amount_outstanding_cents ?? 0), 0),
      upcomingSessions: sessions.count ?? 0,
    },
    // active coaches to pick from, plus whoever coaches them now (so the name always reads)
    coaches: allCoaches
      .filter((x) => (!x.archived && String(x.status ?? "Active") === "Active") || x.id === c.assigned_coach_id)
      .map((x) => ({ id: x.id as string, name: (x.full_name as string) || "Coach" })),
    packages: ((packages.data ?? []) as any[]).map((p) => ({
      id: p.id as string,
      slug: p.slug as string,
      name: p.name as string,
      priceCents: Number(p.price_cents ?? 0),
      includedCalls: Number(p.included_calls ?? 0),
    })),
  };
}

export type ApplyInput = {
  clientId: string;
  expected: ReturnType<typeof expectedOf>;
  target: ManageAccountTarget;
};

export async function applyManageAccount(context: Context, db: Db, input: ApplyInput, signingKey: string) {
  const before = await readManageAccount(db, input.clientId);
  const now = expectedOf(before);
  if (
    now.tier !== input.expected.tier ||
    now.coach_id !== input.expected.coach_id ||
    now.enrollment_id !== input.expected.enrollment_id ||
    now.override_id !== input.expected.override_id
  )
    throw new Error(STALE);
  if (before.inactive) throw new Error("This account is archived, deactivated or being deleted. Reactivate it first.");

  const target = normalizeTarget(input.target);
  if (target.coachId && !before.coaches.some((c) => c.id === target.coachId)) throw new Error("Pick an active coach.");
  if (target.packageId && target.packageId !== before.packageId && !before.packages.some((p) => p.id === target.packageId))
    throw new Error("Choose an active coaching package.");
  const summary = summarizeChange(before, target);
  if (!summary.changed) return { state: before, summary, changed: false as const };

  const rpcTarget: Record<string, unknown> = {
    tier: target.tier,
    coach_id: target.coachId,
    summary: auditSummary(summary),
  };
  if (target.packageId !== before.packageId) rpcTarget.package_id = target.packageId;
  if (target.access !== before.access) rpcTarget.access = target.access === "standard" ? null : target.access;

  const settings = labelSettingsToSave(before, target);
  let labels: Record<string, unknown> | null = null;
  if (settings) {
    const { nextRevision } = await import("@/lib/client-service-settings.server");
    labels = {
      revision: before.labels.revision,
      next: nextRevision({ clientId: input.clientId, revision: before.labels.revision, settings }, signingKey),
      settings,
    };
  }

  const { error } = await context.supabase.rpc("account_manage_apply", {
    _client_id: input.clientId,
    _expected: input.expected,
    _target: rpcTarget,
    _labels: labels,
  });
  if (error) {
    if (error.code === "40001" || error.code === "23505") throw new Error(STALE);
    throw new Error(error.message || "Couldn't save the account change.");
  }

  // only call it done once the stored account reads back as asked
  const after = await readManageAccount(db, input.clientId);
  const mismatch = persistedMismatch(after, target);
  if (mismatch) throw new Error(`The change was sent, but their ${mismatch} didn't read back as expected. Reload and check before trying again.`);
  return { state: after, summary, changed: true as const };
}

/** The coach workspace's Assign: a member assigned to a coach becomes their coaching client. */
export async function assignCoachThroughManage(context: Context, db: Db, clientId: string, coachId: string | null, signingKey: string) {
  const state = await readManageAccount(db, clientId);
  const target: ManageAccountTarget = {
    tier: coachId ? "coaching" : state.tier,
    coachId,
    packageId: state.packageId,
    access: state.access,
    labels: labelsFromSettings(state.labels.settings), // kept exactly as saved
  };
  return applyManageAccount(context, db, { clientId, expected: expectedOf(state), target }, signingKey);
}
