import { isMemberAccessActive, type MemberAccessInput } from "@/lib/memberAccess";
import {
  isCancelledSale,
  isDeposit,
  overrideActive,
  saleGrant,
  type EntitlementInput,
  type SaleLite,
} from "@/lib/entitlements/entitlements";

export const SERVICE_KEYS = [
  "online",
  "personal_training",
  "competition_prep",
  "nutrition",
  "handling",
] as const;
export type ServiceKey = (typeof SERVICE_KEYS)[number];
export const SERVICE_FILTERS = ["all", "free", ...SERVICE_KEYS] as const;
export type ServiceFilter = (typeof SERVICE_FILTERS)[number];
export const SERVICE_NAMES: Record<ServiceKey, string> = {
  online: "Online Coaching",
  personal_training: "Personal Training",
  competition_prep: "Competition Prep",
  nutrition: "Nutrition",
  handling: "Competition Handling",
};

export type ServiceOverrides = Partial<Record<ServiceKey, boolean>>;
export type OrganizationSettings = { overrides: ServiceOverrides; primary: ServiceKey | null };
export type ServiceOrganization = {
  detected: ServiceKey[];
  services: ServiceKey[];
  primary: ServiceKey | null;
  membership: string;
  free: boolean;
  preferences: OrganizationSettings;
};

const normalize = (name: string | null | undefined) =>
  (name ?? "").trim().toLowerCase().replace(/[-–—]/g, " ");
const liveSubscription = (s: SaleLite) =>
  ["active", "trialing", "past_due"].includes(normalize(s.stripe_subscription_status));

type Package = NonNullable<NonNullable<EntitlementInput["enrollment"]>["package"]>;
type Enrollment = Omit<NonNullable<EntitlementInput["enrollment"]>, "package"> & {
  ends_on: string | null;
  package: Package | null;
};
export type OrganizationSale = SaleLite & {
  service_start_date?: string | null;
  session_fulfillment?: string | null;
  sessions_used?: number | null;
  handlingSale?: boolean;
};
export type HandlingArrangement = {
  status: string | null;
  cancelled_at: string | null;
  completed_at: string | null;
  access_starts_on: string | null;
  access_ends_on: string | null;
  competition_status: string | null;
};
export type OrganizationFacts = {
  today: string;
  now: string;
  client: EntitlementInput["client"] & {
    coaching_type: string | null;
    coaching_package: string | null;
    billing_source: string | null;
    user_id: string | null;
    start_date: string | null;
    package_tracking_enabled: boolean | null;
    sessions_purchased: number | null;
    sessions_used: number | null;
  };
  enrollment: Enrollment | null;
  endedPackages?: Package[];
  sales: OrganizationSale[];
  bookedTraining: boolean;
  prep: {
    status: string;
    start_date: string | null;
    end_date: string | null;
    event_date: string | null;
  }[];
  handling: HandlingArrangement[];
  access: {
    access_source: string;
    access_tier: string | null;
    billing_source: string;
    status: string;
    effective_start: string;
    effective_end: string | null;
  }[];
  agreement: string | null;
  override: EntitlementInput["override"];
  member:
    | (MemberAccessInput & {
        account_type: string | null;
        access_start_date: string | null;
        grace_period_ends_at: string | null;
      })
    | null;
  premium: boolean;
};

type Offering = {
  keys: ServiceKey[];
  program?: boolean;
  nutrition?: boolean;
  cardio?: boolean;
  review?: boolean;
};
const ONLINE: Offering = { keys: ["online"], program: true, review: true };
const COMPLETE: Offering = { ...ONLINE, keys: ["online", "nutrition"], nutrition: true };
const PT: Offering = { keys: ["personal_training"] };
const PREP: Offering = { keys: ["competition_prep"], program: true, review: true };
const NUTRITION: Offering = { keys: ["nutrition"], nutrition: true, review: true };

function offering(value: string | null | undefined): Offering | null {
  const name = normalize(value);
  if (/^complete( online coaching)?$|^coaching plus$|^plus$/.test(name)) return COMPLETE;
  if (/^hybrid( coaching| pt| training)?\b/.test(name))
    return { ...COMPLETE, keys: ["online", "personal_training", "nutrition"] };
  if (
    /^(personal training|in person (training|coaching|session)|pt (session|pack)|1:1 training|in person$)\b/.test(
      name,
    )
  )
    return PT;
  if (/^(competition prep|contest prep|meet prep|powerlifting prep|prep coaching)\b/.test(name))
    return PREP;
  if (/^competition strategy\b/.test(name)) return { keys: ["competition_prep"] };
  if (/^nutrition (review|targets setup|consultation)\b/.test(name)) return { keys: ["nutrition"] };
  if (/^nutrition( coaching| only)?\b/.test(name)) return NUTRITION;
  if (
    /^(online( coaching)?|month.month online coaching|\d+ month online coaching|coaching|private coaching|jjf private coaching)\b/.test(
      name,
    )
  )
    return ONLINE;
  return null;
}

function packageOffering(pkg: Package): Offering | null {
  if (pkg.kind !== "subscription" && pkg.kind !== "one_time") return null;
  const base = offering(pkg.slug) ?? offering(pkg.name);
  const features = (pkg.features ?? []).join(" ");
  if (!base && pkg.kind !== "subscription") return null;
  const result = base ?? ONLINE;
  const plan = !base && /\b(meal plans?|nutrition plans?|macros)\b/i.test(features);
  const cardio = /\bcardio (plan|program|prescription|targets?)\b/i.test(features);
  return {
    ...result,
    keys: plan ? [...result.keys, "nutrition"] : result.keys,
    nutrition: plan || result.nutrition,
    cardio,
  };
}

/** A service can be current independently of the account tier or payment method. */
function currentSale(s: OrganizationSale, today: string): boolean {
  const starts = s.service_start_date ?? s.term_start_date;
  if (
    s.archived_at ||
    isCancelledSale(s) ||
    isDeposit(s) ||
    (starts && starts.slice(0, 10) > today)
  )
    return false;
  if (normalize(s.service_status) === "expired" && !liveSubscription(s)) return false;
  if (s.cancel_at_period_end && s.next_billing_date && s.next_billing_date.slice(0, 10) <= today)
    return false;
  if (
    s.sessions_purchased &&
    !liveSubscription(s) &&
    Math.max(s.sessions_used ?? 0, (s.sessions_completed ?? 0) + (s.sessions_missed ?? 0)) >=
      s.sessions_purchased
  )
    return false;
  const { grant } = saleGrant(s, today);
  return (
    !!grant &&
    (grant.kind !== "pending" || normalize(s.service_status) === "active") &&
    !(
      s.stripe_subscription_id &&
      ["canceled", "cancelled"].includes(normalize(s.stripe_subscription_status)) &&
      !s.term_end_date &&
      !s.package_expiry_date &&
      !(s.sessions_purchased && s.sessions_purchased > 0)
    )
  );
}

function saleOffering(s: OrganizationSale): Offering | null {
  const named = offering(s.offer_name);
  if (named?.keys.includes("personal_training")) return named;
  if (
    (s.sessions_purchased ?? 0) > 0 &&
    !/call|video|consult/.test(normalize(s.session_fulfillment))
  ) {
    return named?.keys.includes("online")
      ? { ...named, keys: [...named.keys, "personal_training"] }
      : PT;
  }
  return named ?? offering(s.offer_type);
}

export function isCurrentHandling(h: HandlingArrangement, today: string): boolean {
  return (
    !h.cancelled_at &&
    !h.completed_at &&
    !["cancelled", "completed"].some((end) => end === h.status || end === h.competition_status) &&
    (!h.access_starts_on || h.access_starts_on <= today) &&
    (!h.access_ends_on || h.access_ends_on >= today)
  );
}

const inWindow = (start: string | null, end: string | null, now: string) =>
  (!start || Date.parse(start) <= Date.parse(now)) && (!end || Date.parse(end) > Date.parse(now));

function memberPlan(f: OrganizationFacts, pkg: Package | null) {
  const member = f.member;
  const status = normalize(member?.subscription_status);
  const granted = f.access.filter(
    (a) =>
      a.access_source === "membership" &&
      ["active", "past_due", "ending"].includes(a.status) &&
      inWindow(a.effective_start, a.effective_end, f.now),
  );
  const tiers = granted.map((a) => normalize(a.access_tier));
  if (f.premium || tiers.some((tier) => /^jf[ _]premium$|^premium$/.test(tier))) {
    return { membership: "JF Effect Premium", free: false };
  }
  if (pkg?.kind === "membership") return { membership: pkg.name, free: false };
  if (
    member?.account_type === "jf_member" &&
    status !== "free" &&
    (!member.access_start_date || Date.parse(member.access_start_date) <= Date.parse(f.now)) &&
    isMemberAccessActive(
      {
        ...member,
        in_grace:
          member.in_grace &&
          (!member.grace_period_ends_at ||
            Date.parse(member.grace_period_ends_at) > Date.parse(f.now)),
      },
      Date.parse(f.now),
    )
  ) {
    return {
      membership: status === "complimentary" ? "Membership (complimentary)" : "Membership",
      free: false,
    };
  }
  if (tiers.some((tier) => /^jf[ _]member$|^member(ship)?$/.test(tier)))
    return { membership: "Membership", free: false };
  if (
    pkg?.kind === "free" ||
    status === "free" ||
    tiers.some((tier) => /^free( app| membership)?$/.test(tier)) ||
    (f.client.service_tier === "self_serve" &&
      (!!f.client.user_id || member?.account_type === "jf_member") &&
      member?.account_type !== "program_only")
  )
    return { membership: "Free Membership", free: true };
  if (member?.account_type === "program_only" && f.client.service_tier !== "coaching") {
    return { membership: "Program only", free: false };
  }
  return {
    membership:
      f.client.service_tier === "coaching"
        ? (pkg?.name ?? "Coaching access")
        : "No membership on file",
    free: false,
  };
}

export function memberSafePreferences(
  tier: string | null | undefined,
  preferences: OrganizationSettings,
): OrganizationSettings {
  if (tier !== "self_serve" || preferences.overrides.online === undefined) return preferences;
  const { online: _online, ...overrides } = preferences.overrides;
  return { overrides, primary: preferences.primary === "online" ? null : preferences.primary };
}

export function applyServiceOverrides(detected: ServiceKey[], preferences: OrganizationSettings) {
  const services = SERVICE_KEYS.filter(
    (key) => preferences.overrides[key] ?? detected.includes(key),
  );
  const primary =
    preferences.primary && services.includes(preferences.primary)
      ? preferences.primary
      : (detected.find((key) => services.includes(key)) ?? services[0] ?? null);
  return { services, primary };
}

/** A checkbox changes just one preference. Reversing the edit restores its original mode. */
export function changeServiceSelection(
  detected: ServiceKey[],
  saved: OrganizationSettings,
  draft: OrganizationSettings,
  key: ServiceKey,
  included: boolean,
): OrganizationSettings {
  const automatic = detected.includes(key);
  const original = saved.overrides[key] ?? automatic;
  const overrides = { ...draft.overrides };
  const override =
    included === original ? saved.overrides[key] : included === automatic ? undefined : included;
  if (override === undefined) delete overrides[key];
  else overrides[key] = override;
  return { ...draft, overrides };
}

export function classifyServices(
  f: OrganizationFacts,
  preferences: OrganizationSettings = { overrides: {}, primary: null },
) {
  const { client, today } = f;
  const enrollment = f.enrollment;
  const sale = f.sales.find((s) => s.id === enrollment?.sale_id);
  const pkg =
    enrollment &&
    (!enrollment.starts_on || enrollment.starts_on <= today) &&
    (!enrollment.ends_on || enrollment.ends_on >= today) &&
    (!enrollment.sale_id || (sale && currentSale(sale, today)))
      ? enrollment.package
      : null;
  const offerings: Offering[] = [];
  const add = (o: Offering | null) => {
    if (o) offerings.push(o);
  };
  if (pkg) add(packageOffering(pkg));
  const current = f.sales.filter((s) => currentSale(s, today));
  for (const s of current) if (s.id !== enrollment?.sale_id) add(saleOffering(s));

  const access = f.access.filter(
    (a) =>
      ["active", "past_due", "ending"].includes(a.status) &&
      inWindow(a.effective_start, a.effective_end, f.now),
  );
  const coachingAccess = access.filter((a) => a.access_source !== "membership");
  for (const a of coachingAccess) add(offering(a.access_tier));
  const comp =
    ["complimentary", "exempt"].includes(normalize(client.payment_status)) ||
    client.billing_source === "complimentary" ||
    (f.override?.mode === "complimentary" && overrideActive(f.override, today)) ||
    coachingAccess.some((a) => a.access_source === "complimentary");
  const offlineSource = ["trainerize_legacy", "manual_external"].includes(
    client.billing_source ?? "",
  );
  const hasDatedOfflineAccess = f.access.some(
    (a) => a.access_source !== "membership" && a.billing_source === client.billing_source,
  );
  const offline =
    (offlineSource && !hasDatedOfflineAccess) ||
    coachingAccess.some(
      (a) =>
        ["legacy_coaching", "manual_external", "trainerize_legacy"].includes(a.access_source) ||
        ["manual_external", "trainerize_legacy"].includes(a.billing_source),
    );
  const handling = f.handling.some((h) => isCurrentHandling(h, today));
  const legacyPackage = offering(client.coaching_package);
  const legacy = legacyPackage ?? offering(client.coaching_type) ?? ONLINE;
  const matchingPackage = (pkg: Package) =>
    packageOffering(pkg)?.keys.some((key) => legacy.keys.includes(key));
  const expiredLegacy =
    (!!enrollment?.package && matchingPackage(enrollment.package)) ||
    f.endedPackages?.some(matchingPackage) ||
    (f.override?.mode === "complimentary" && !overrideActive(f.override, today)) ||
    f.sales.some(
      (s) => !isDeposit(s) && saleOffering(s)?.keys.some((k) => legacy.keys.includes(k)),
    ) ||
    f.access.some((a) => a.access_source !== "membership");
  const standardCoaching =
    client.service_tier === "coaching" &&
    (!client.start_date || client.start_date <= today) &&
    !["lead", "prospect"].includes(normalize(client.status));
  const signed = f.agreement === "signed" || f.agreement === "offline_signed";
  const legacyRecorded = offline || coachingAccess.length > 0 || comp;
  if (
    standardCoaching &&
    ((legacyPackage && !expiredLegacy) ||
      (!offerings.length && (legacyRecorded || (!expiredLegacy && (signed || !f.handling.length)))))
  )
    add(legacy);
  if (
    offerings.some((o) => o.program) &&
    f.prep.some(
      (p) =>
        normalize(p.status) === "active" &&
        (!p.start_date || p.start_date <= today) &&
        (!(p.end_date ?? p.event_date) || (p.end_date ?? p.event_date)! >= today),
    )
  )
    add(PREP);

  const hasSessionSale = f.sales.some((s) => (s.sessions_purchased ?? 0) > 0);
  const legacySessions =
    !hasSessionSale &&
    client.package_tracking_enabled &&
    (client.sessions_purchased ?? 0) > (client.sessions_used ?? 0);
  if (f.bookedTraining || legacySessions) add(PT);
  if (handling) add({ keys: ["handling"] });
  const detected = [...new Set(offerings.flatMap((o) => o.keys))];
  // A member is never listed as Online Coaching by hand: coaching follows the account
  // (Manage account). An old "online" label on a member is ignored, never a second truth.
  const preferred = applyServiceOverrides(detected, memberSafePreferences(client.service_tier, preferences));

  const linked = enrollment?.sale_id;
  const paymentRecords = f.sales.filter((s) => {
    if (s.term_end_date && s.term_end_date.slice(0, 10) < today && !liveSubscription(s))
      return false;
    if (s.package_expiry_date && s.package_expiry_date.slice(0, 10) < today && !liveSubscription(s))
      return false;
    if (s.cancel_at_period_end && s.next_billing_date && s.next_billing_date.slice(0, 10) <= today)
      return false;
    const payment = normalize(s.payment_status);
    const waiting =
      /pending|awaiting|payment link sent|^unpaid$/.test(payment) &&
      (!s.payment_link_expires_at || Date.parse(s.payment_link_expires_at) > Date.parse(f.now));
    return (
      (s.id === linked || !!saleOffering(s) || s.handlingSale) &&
      !s.archived_at &&
      !isCancelledSale(s) &&
      !isDeposit(s) &&
      (current.includes(s) || waiting || (liveSubscription(s) && !s.cancel_at_period_end))
    );
  });
  const failed = paymentRecords.some(
    (s) =>
      normalize(s.stripe_subscription_status) === "past_due" ||
      /overdue|failed|past due/.test(normalize(s.payment_status)),
  );
  const pending = paymentRecords.some(
    (s) =>
      !((s.amount_paid_cents ?? 0) > 0) &&
      /pending|awaiting|payment link sent|^unpaid$/.test(normalize(s.payment_status)),
  );
  const paid = paymentRecords.some(
    (s) =>
      current.includes(s) &&
      ((s.amount_paid_cents ?? 0) > 0 ||
        liveSubscription(s) ||
        /^paid|partially paid/.test(normalize(s.payment_status))),
  );
  const missing =
    !comp &&
    !offline &&
    !!pkg &&
    pkg.kind === "subscription" &&
    (enrollment?.contracted_price_cents ?? pkg.price_cents ?? 0) > 0 &&
    !paid;
  const paymentState: "past_due" | "pending" | "not_set_up" | "ok" | "exempt" = failed
    ? "past_due"
    : pending
      ? "pending"
      : missing
        ? "not_set_up"
        : paid || offline
          ? "ok"
          : "exempt";
  return {
    organization: {
      detected,
      ...preferred,
      ...memberPlan(f, pkg),
      preferences,
    } satisfies ServiceOrganization,
    handling,
    package: pkg && enrollment ? enrollment : null,
    currentSales: current,
    nutritionOnly:
      offerings.some((o) => o.nutrition) &&
      detected.every((key) => key === "nutrition" || key === "handling"),
    program: offerings.some((o) => o.program),
    nutrition: offerings.some((o) => o.nutrition),
    cardio: offerings.some((o) => o.cardio),
    reviews: offerings.some((o) => o.review),
    contract: detected.some((key) => key !== "handling"),
    paymentState,
  };
}
