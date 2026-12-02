/**
 * Entitlements: what a client gets, what grants it, and what their coach owes
 * them. One pure read, kept apart from billing (what they pay and whether it's
 * current), so a failed charge never reads as "no coaching" and a comped client
 * never reads as "not paying". Used by the client's Services card, the client
 * list's service line, Cleo's client brief and the automatic move to Free.
 *
 * Grants come from the records only (never a hand-typed status): an active
 * package enrollment, a live subscription, a term still running, a session
 * package with sessions left, a booked session ahead, an unpaid purchase still
 * out, and the admin's complimentary access. "Keep access" is not a grant: it's
 * the admin saying "don't move them on your own".
 */

export type SaleLite = {
  id: string;
  offer_name: string | null;
  offer_type: string | null;
  payment_status: string | null;
  service_status: string | null;
  stripe_subscription_id: string | null;
  stripe_subscription_status: string | null;
  cancel_at_period_end: boolean | null;
  next_billing_date: string | null;
  term_start_date: string | null;
  term_end_date: string | null;
  package_expiry_date: string | null;
  sessions_purchased: number | null;
  sessions_completed: number | null;
  sessions_missed: number | null;
  amount_paid_cents: number | null;
  amount_outstanding_cents: number | null;
  payment_link_expires_at: string | null;
  archived_at: string | null;
  last_payment_update_at: string | null;
  updated_at: string | null;
};

export type EnrollmentLite = {
  id: string;
  sale_id: string | null;
  starts_on: string | null;
  contracted_price_cents: number | null;
  package: { slug: string; name: string; kind: string; features: string[]; included_calls: number; price_cents: number | null } | null;
};

export type AccessOverride = {
  id: string;
  mode: "complimentary" | "keep_access";
  reason: string | null;
  ends_on: string | null;
  created_at: string;
};

export type EntitlementInput = {
  today: string; // YYYY-MM-DD in the client's zone
  client: { service_tier: string | null; status: string | null; archived: boolean | null; payment_status: string | null };
  enrollment: EnrollmentLite | null;
  sales: SaleLite[];
  futureSessions: number;
  handling: { competition_name: string | null; meet_date: string | null; status: string }[];
  premium: boolean;
  override: AccessOverride | null;
};

export type GrantKind = "package" | "subscription" | "term" | "sessions" | "booked" | "pending" | "complimentary" | "open";
export type Grant = { kind: GrantKind; label: string; saleId?: string | null; until?: string | null };

export type Service = {
  key: string;
  label: string;
  detail: string | null;
  /** What the coach is responsible for while this runs. */
  responsibilities: string[];
};

export type BillingState = "failing" | "owing" | "current" | "complimentary" | "none";

export type Entitlements = {
  tier: "coaching" | "self_serve";
  inactive: boolean;
  /** Everything keeping coaching (or paid access) on, today. */
  grants: Grant[];
  services: Service[];
  responsibilities: string[];
  /** One short line for lists: "Complete Online Coaching", "Personal training · 6 left", "Complimentary". */
  serviceLabel: string;
  billing: { state: BillingState; label: string };
  override: (AccessOverride & { active: boolean }) | null;
  /** The latest day a paid grant ended (a term, a subscription), for the automatic move to Free. */
  lastEndedOn: string | null;
};

const DAY = 86_400_000;
const LIVE_SUB = new Set(["active", "trialing", "past_due"]);

const lc = (s: string | null | undefined) => String(s ?? "").toLowerCase();
const day = (iso: string | null | undefined) => (iso ? String(iso).slice(0, 10) : null);

export function isCancelledSale(s: SaleLite): boolean {
  return /cancel|refund|void/.test(lc(s.payment_status)) || /cancel/.test(lc(s.service_status));
}

/** A deposit holds a spot; it's not a service on its own. */
export function isDeposit(s: SaleLite): boolean {
  return /deposit/.test(lc(s.offer_name)) || /deposit/.test(lc(s.offer_type));
}

const isSessionSale = (s: SaleLite) => (s.sessions_purchased ?? 0) > 0;
const sessionsLeft = (s: SaleLite) => Math.max(0, (s.sessions_purchased ?? 0) - (s.sessions_completed ?? 0) - (s.sessions_missed ?? 0));
const isPaid = (s: SaleLite) => (s.amount_paid_cents ?? 0) > 0 || /^paid|active subscription|complimentary/.test(lc(s.payment_status));
const isUnpaid = (s: SaleLite) => !isPaid(s) && /unpaid|pending|not sent|awaiting|sent/.test(lc(s.payment_status) || "unpaid");

function saleName(s: SaleLite): string {
  return (s.offer_name ?? "Purchase").replace(/\s+—\s+/g, " · ").trim();
}

/** What one sale grants today, or when it stopped granting. */
export function saleGrant(s: SaleLite, today: string): { grant: Grant | null; endedOn: string | null } {
  if (s.archived_at || isCancelledSale(s) || isDeposit(s)) {
    // a subscription Stripe ended still says when access stopped
    const ended = s.stripe_subscription_id && lc(s.stripe_subscription_status) === "canceled" ? day(s.last_payment_update_at ?? s.updated_at) : null;
    return { grant: null, endedOn: s.archived_at ? null : ended };
  }
  const end = day(s.term_end_date ?? s.package_expiry_date);
  const subStatus = lc(s.stripe_subscription_status);
  if (s.stripe_subscription_id && LIVE_SUB.has(subStatus)) {
    return { grant: { kind: "subscription", label: saleName(s), saleId: s.id, until: s.cancel_at_period_end ? day(s.next_billing_date) : null }, endedOn: null };
  }
  if (isSessionSale(s)) {
    const left = sessionsLeft(s);
    if (left > 0 && (!end || end >= today)) {
      if (isUnpaid(s)) return { grant: { kind: "pending", label: `${saleName(s)} (awaiting payment)`, saleId: s.id, until: end }, endedOn: null };
      return { grant: { kind: "sessions", label: `${saleName(s)} · ${left} left`, saleId: s.id, until: end }, endedOn: null };
    }
    return { grant: null, endedOn: end ?? day(s.updated_at) };
  }
  if (end) {
    if (end >= today) return { grant: { kind: isUnpaid(s) ? "pending" : "term", label: saleName(s), saleId: s.id, until: end }, endedOn: null };
    return { grant: null, endedOn: end };
  }
  // a subscription Stripe ended: over, unless it ended because it was paid in full (a set number of payments)
  if (s.stripe_subscription_id && subStatus === "canceled" && !/^paid/.test(lc(s.payment_status))) {
    return { grant: null, endedOn: day(s.last_payment_update_at ?? s.updated_at) };
  }
  if (isUnpaid(s)) {
    const expired = s.payment_link_expires_at && Date.parse(s.payment_link_expires_at) < Date.parse(`${today}T00:00:00Z`);
    return expired ? { grant: null, endedOn: null } : { grant: { kind: "pending", label: `${saleName(s)} (awaiting payment)`, saleId: s.id }, endedOn: null };
  }
  // paid, no end date on file, not a subscription: open-ended as sold
  return { grant: { kind: "open", label: saleName(s), saleId: s.id }, endedOn: null };
}

export function overrideActive(o: AccessOverride | null, today: string): boolean {
  return !!o && (!o.ends_on || o.ends_on >= today);
}

/** What the coach owes them for a package, by what the package is. */
export function packageResponsibilities(slug: string, includedCalls: number): string[] {
  const nutrition = ["Write and adjust their nutrition plan", "Review their nutrition check-ins", "Answer them in chat"];
  if (slug === "nutrition") return [...nutrition, "No programming: they run their own training"];
  const full = ["Write their program and adjust it as they progress", "Review their weekly check-in and reply", "Their nutrition plan and updates", "Technique feedback on filmed sets", "Answer them in chat", "Meet prep if they compete"];
  if (includedCalls > 0) full.push(`${includedCalls} private video call${includedCalls === 1 ? "" : "s"} each billing month`);
  return full;
}

const SESSION_DUTIES = ["Run their booked sessions", "Keep their program current"];
const LEGACY_DUTIES = ["Write their program and adjust it as they progress", "Review their weekly check-in and reply", "Answer them in chat"];

export function buildEntitlements(x: EntitlementInput): Entitlements {
  const { today } = x;
  const tier = x.client.service_tier === "self_serve" ? "self_serve" : "coaching";
  const inactive = !!x.client.archived || ["Deactivated", "Deleted", "Archived"].includes(x.client.status ?? "");
  const grants: Grant[] = [];
  const services: Service[] = [];
  let lastEndedOn: string | null = null;
  const bump = (d: string | null) => {
    if (d && (!lastEndedOn || d > lastEndedOn)) lastEndedOn = d;
  };

  const ov = x.override ? { ...x.override, active: overrideActive(x.override, today) } : null;
  if (ov?.active && ov.mode === "complimentary") grants.push({ kind: "complimentary", label: "Complimentary access", until: ov.ends_on });
  else if (lc(x.client.payment_status) === "complimentary" && tier === "coaching") grants.push({ kind: "complimentary", label: "Complimentary (no payment needed)" });
  if (ov && !ov.active) bump(ov.ends_on);

  const pkgSaleId = x.enrollment?.sale_id ?? null;
  if (x.enrollment?.package && x.enrollment.package.kind !== "free") {
    const p = x.enrollment.package;
    grants.push({ kind: "package", label: p.name, saleId: pkgSaleId });
    const price = x.enrollment.contracted_price_cents ?? p.price_cents;
    services.push({
      key: `pkg:${p.slug}`,
      label: p.name,
      detail: [price != null ? `$${(price / 100).toFixed(price % 100 ? 2 : 0)}/month` : null, x.enrollment.contracted_price_cents != null ? "their own price" : null, x.enrollment.starts_on ? `since ${x.enrollment.starts_on}` : null].filter(Boolean).join(" · ") || null,
      responsibilities: packageResponsibilities(p.slug, p.included_calls ?? 0),
    });
  }

  for (const s of x.sales) {
    const { grant, endedOn } = saleGrant(s, today);
    bump(endedOn);
    if (!grant) continue;
    grants.push(grant);
    if (grant.saleId && grant.saleId === pkgSaleId) continue; // the package's own sale is the package
    if (grant.kind === "sessions" || (grant.kind === "pending" && isSessionSale(s))) {
      services.push({ key: `sale:${s.id}`, label: "Personal training", detail: grant.label + (grant.until ? ` · until ${grant.until}` : ""), responsibilities: SESSION_DUTIES });
    } else if (grant.kind !== "pending") {
      services.push({ key: `sale:${s.id}`, label: saleName(s), detail: grant.until ? `until ${grant.until}` : grant.kind === "subscription" ? "monthly" : null, responsibilities: LEGACY_DUTIES });
    }
  }
  if (x.futureSessions > 0) {
    grants.push({ kind: "booked", label: `${x.futureSessions} session${x.futureSessions === 1 ? "" : "s"} booked ahead` });
    if (!services.some((s) => s.label === "Personal training")) services.push({ key: "booked", label: "Personal training", detail: `${x.futureSessions} booked ahead`, responsibilities: SESSION_DUTIES });
  }

  for (const h of x.handling) {
    if (["completed", "cancelled"].includes(h.status)) continue;
    services.push({ key: `handling:${h.competition_name ?? ""}`, label: "Meet-day handling", detail: [h.competition_name, h.meet_date].filter(Boolean).join(" · ") || null, responsibilities: ["Their meet-day gameplan, warm-ups and attempts", "Handle them on the day"] });
  }
  if (x.premium) services.push({ key: "premium", label: "JF Effect Premium", detail: null, responsibilities: [] });

  // A coaching client on no package and no live purchase is still coached as sold (legacy, or comped).
  if (tier === "coaching" && !services.some((s) => s.key.startsWith("pkg:") || s.key.startsWith("sale:") || s.key === "booked")) {
    const comp = grants.some((g) => g.kind === "complimentary");
    services.unshift({ key: "coaching", label: comp ? "Coaching (complimentary)" : "Online coaching", detail: comp ? null : "No active purchase on file", responsibilities: LEGACY_DUTIES });
  }
  if (tier === "self_serve" && !services.length) services.push({ key: "free", label: "Free app", detail: null, responsibilities: [] });

  const responsibilities = [...new Set(services.flatMap((s) => s.responsibilities))];
  const billing = billingOf(x.sales, grants, today);
  const coachingSvc = services.find((s) => s.key.startsWith("pkg:")) ?? services.find((s) => s.key.startsWith("sale:") || s.key === "booked") ?? services[0];
  let serviceLabel = coachingSvc?.label ?? (tier === "coaching" ? "Coaching" : "Free app");
  if (coachingSvc?.label === "Personal training" && coachingSvc.detail) {
    const m = coachingSvc.detail.match(/(\d+) left/);
    if (m) serviceLabel = `Personal training · ${m[1]} left`;
  }
  const extras = services.filter((s) => s !== coachingSvc && s.key.startsWith("handling")).length;
  if (extras) serviceLabel += " + meet handling";

  return { tier, inactive, grants, services, responsibilities, serviceLabel, billing, override: ov, lastEndedOn };
}

export function billingOf(sales: SaleLite[], grants: Grant[], today: string): Entitlements["billing"] {
  const live = sales.filter((s) => !s.archived_at && !isCancelledSale(s));
  if (live.some((s) => lc(s.stripe_subscription_status) === "past_due" || /overdue|failed/.test(lc(s.payment_status)))) {
    return { state: "failing", label: "A payment failed" };
  }
  const owed = live.filter((s) => !isDeposit(s) && (s.amount_outstanding_cents ?? 0) > 0 && isPaid(s));
  if (owed.length) {
    const cents = owed.reduce((n, s) => n + (s.amount_outstanding_cents ?? 0), 0);
    return { state: "owing", label: `$${(cents / 100).toFixed(2)} still to pay on their plan` };
  }
  if (live.some((s) => s.stripe_subscription_id && LIVE_SUB.has(lc(s.stripe_subscription_status)))) {
    const ending = live.find((s) => s.cancel_at_period_end && s.next_billing_date);
    return { state: "current", label: ending ? `Paid · ends ${day(ending.next_billing_date)}` : "Paid · renews monthly" };
  }
  if (grants.some((g) => g.kind === "complimentary")) return { state: "complimentary", label: "Complimentary" };
  if (live.some((s) => isPaid(s))) return { state: "current", label: "Paid" };
  void today;
  return { state: "none", label: "Nothing billed" };
}

/* ───────────────────────── the automatic move to Free ───────────────────────── */

export type AutoFreeSettings = { enabled: boolean; graceDays: number; since: string };

export const DEFAULT_AUTO_FREE: AutoFreeSettings = { enabled: true, graceDays: 3, since: "2026-12-02" };

export function parseAutoFreeSettings(raw: string | null | undefined): AutoFreeSettings {
  try {
    const v = raw ? JSON.parse(raw) : {};
    return {
      enabled: v.enabled !== false,
      graceDays: Number.isFinite(v.grace_days) ? Math.max(0, Math.min(30, Math.round(v.grace_days))) : DEFAULT_AUTO_FREE.graceDays,
      since: typeof v.since === "string" && /^\d{4}-\d{2}-\d{2}/.test(v.since) ? v.since.slice(0, 10) : DEFAULT_AUTO_FREE.since,
    };
  } catch {
    return DEFAULT_AUTO_FREE;
  }
}

export type AutoFreeDecision =
  | { action: "schedule"; effectiveOn: string; reason: string }
  | { action: "keep"; why: "disabled" | "not_coaching" | "inactive" | "override" | "granted" | "never_paid" | "before_cutover" };

/**
 * Should a coaching client with nothing paying for coaching move to the free
 * app? Only after something they paid for ended (never because nothing was
 * ever on file: that's the coach's legacy or comped client), only for an end
 * on or after the cutover (nobody is moved for history), never with access
 * kept by the admin, and only after the grace days so the coach can renew.
 */
export function autoFreeDecision(e: Entitlements, s: AutoFreeSettings, today: string): AutoFreeDecision {
  if (!s.enabled) return { action: "keep", why: "disabled" };
  if (e.tier !== "coaching") return { action: "keep", why: "not_coaching" };
  if (e.inactive) return { action: "keep", why: "inactive" };
  if (e.override?.active) return { action: "keep", why: "override" };
  if (e.grants.length) return { action: "keep", why: "granted" };
  if (!e.lastEndedOn) return { action: "keep", why: "never_paid" };
  if (e.lastEndedOn < s.since) return { action: "keep", why: "before_cutover" };
  const from = e.lastEndedOn > today ? e.lastEndedOn : today;
  const effectiveOn = new Date(Date.parse(`${from}T12:00:00Z`) + s.graceDays * DAY).toISOString().slice(0, 10);
  return { action: "schedule", effectiveOn, reason: `Their paid access ended ${e.lastEndedOn} and nothing else covers coaching` };
}

/** "Why they keep access" in the admin's words. */
export function keepWords(why: Extract<AutoFreeDecision, { action: "keep" }>["why"]): string {
  return {
    disabled: "Automatic moves to Free are switched off",
    not_coaching: "They aren't a coaching client",
    inactive: "The account is paused or deactivated",
    override: "You've kept their access",
    granted: "A purchase or access still covers coaching",
    never_paid: "Nothing they paid for has ended (legacy or comped: your call)",
    before_cutover: "Their paid access ended before automatic moves began (your call)",
  }[why];
}

/** Their services as text for Cleo: what they get decides what's in scope for the coach. */
export function servicesForAi(e: Entitlements): string {
  const lines = e.services.map((s) => `- ${s.label}${s.detail ? ` (${s.detail})` : ""}`);
  const scope = e.responsibilities.length ? `\nThe coach is responsible for:\n${e.responsibilities.map((r) => `- ${r}`).join("\n")}` : "";
  const nutritionOnly = e.services.some((s) => s.key === "pkg:nutrition") && !e.services.some((s) => s.key.startsWith("pkg:") && s.key !== "pkg:nutrition");
  const rule = nutritionOnly ? "\nNutrition Coaching only: don't propose program or training changes; their training is their own." : "";
  return `SERVICES (what they bought; recommend only within it):\n${lines.join("\n") || "- None on file"}${scope}${rule}`;
}
