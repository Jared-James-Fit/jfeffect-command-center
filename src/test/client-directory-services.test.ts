import { describe, expect, it } from "vitest";
import { applyDirectoryServices, belongsInHandling, handlingMeetFromCompetitions, organizeDirectoryServices, rowDirectoryFlags } from "@/lib/clients-directory-services";
import { changeServiceSelection, classifyServices, type OrganizationFacts, type OrganizationSale } from "@/lib/client-service-organization";
import type { DirectoryRow } from "@/lib/clients-directory.functions";

const now = "2026-12-04T12:00:00.000Z";
const today = now.slice(0, 10);

const facts = (extra: Partial<OrganizationFacts> = {}): OrganizationFacts => ({
  today, now, enrollment: null, sales: [], bookedTraining: false, handling: [], prep: [],
  access: [], agreement: null, override: null, member: null, premium: false,
  client: {
    service_tier: "coaching", status: "Active", archived: false, payment_status: "Not Sent",
    coaching_type: "Online Coaching", coaching_package: null, billing_source: null, user_id: null, start_date: null,
    package_tracking_enabled: false, sessions_purchased: 0, sessions_used: 0,
  },
  ...extra,
});

const sale = (extra: Partial<OrganizationSale> = {}): OrganizationSale => ({
  id: "sale", offer_name: "Online Coaching — Legacy", offer_type: "Coaching", payment_status: "Paid",
  service_status: "Active", stripe_subscription_id: null, stripe_subscription_status: null,
  cancel_at_period_end: false, next_billing_date: null, term_start_date: null, term_end_date: null,
  package_expiry_date: null, sessions_purchased: 0, sessions_completed: 0, sessions_missed: 0,
  amount_paid_cents: 10000, amount_outstanding_cents: 0, payment_link_expires_at: null,
  archived_at: null, last_payment_update_at: null, updated_at: null,
  ...extra,
});

const row = (id: string, extra: Partial<DirectoryRow> = {}) => ({
  id, full_name: id, account_status: "Active", last_login_at: "2026-11-20",
  payment_state: "not_set_up", f_missing_program: true, f_program_ending: true,
  f_missed_workouts: true, f_missing_cardio: true, f_inactive: true,
  f_missing_nutrition: true, priority: 6, f_needs_setup: true,
  next_action: { kind: "assign", label: "Assign program" },
  ...extra,
} as DirectoryRow);

const pendingHandling = {
  status: "preparing" as const, competition_status: "upcoming", completed_at: null, cancelled_at: null,
  access_starts_on: "2026-12-01", access_ends_on: "2026-12-06",
};
const packageOf = (slug: string, name: string, cents = 9900) => ({
  id: "enrollment", sale_id: null, starts_on: "2026-11-01", ends_on: null, contracted_price_cents: null,
  package: { slug, name, kind: "subscription", features: [], included_calls: 0, price_cents: cents },
});

function directoryFacts(value: OrganizationFacts, extra: Partial<Parameters<typeof applyDirectoryServices>[1]> = {}): Parameters<typeof applyDirectoryServices>[1] {
  return {
    ...classifyServices(value), assignments: [], revision: null, billing: { state: "none", label: "Nothing billed" }, label: "Nutrition Coaching",
    client: {} as Parameters<typeof applyDirectoryServices>[1]["client"],
    ...extra,
  };
}

describe("service classification", () => {
  it("combines a coaching package, nutrition, booked training, prep and handling on the same client", () => {
    const x = classifyServices(facts({
      enrollment: packageOf("complete", "Complete Online Coaching"),
      bookedTraining: true,
      prep: [{ status: "Active", start_date: "2026-10-01", end_date: "2026-12-06", event_date: "2026-12-05" }],
      handling: [pendingHandling],
    }));
    expect(x.organization.detected).toEqual(["online", "nutrition", "competition_prep", "personal_training", "handling"]);
    expect(x.organization.primary).toBe("online");
    expect(x.cardio).toBe(false);
  });

  it("recognizes paid-through periods, future starts, exhausted and renewed PT independently", () => {
    const recurring = sale({ stripe_subscription_id: "sub", stripe_subscription_status: "active", cancel_at_period_end: true, next_billing_date: "2026-12-10" });
    const expired = { ...recurring, next_billing_date: "2026-12-04" };
    const future = sale({ id: "future", service_start_date: "2026-12-10" });
    const pt = sale({ id: "pt", offer_name: "Personal Training — 16 Sessions", offer_type: "Online Coaching", sessions_purchased: 16, sessions_used: 16 });
    expect(classifyServices(facts({ sales: [recurring, pt] })).organization.services).toEqual(["online"]);
    expect(classifyServices(facts({ sales: [expired, future, pt] })).organization.services).toEqual([]);
    expect(classifyServices(facts({ sales: [expired, { ...pt, sessions_used: 15 }] })).organization.services).toEqual(["personal_training"]);
    expect(classifyServices(facts({ sales: [{ ...expired, cancel_at_period_end: false }, { ...pt, sessions_used: 15 }] })).organization.services)
      .toEqual(["online", "personal_training"]);
  });

  it("keeps legacy, offline and complimentary coaching when Stripe has no record", () => {
    const setup = facts();
    expect(classifyServices(setup).organization).toMatchObject({ free: false, services: ["online"] });
    for (const billing_source of ["manual_external", "trainerize_legacy", "complimentary"]) {
      const x = classifyServices(facts({ client: { ...setup.client, billing_source } }));
      expect(x.organization).toMatchObject({ free: false, services: ["online"] });
      expect(x.paymentState).not.toBe("not_set_up");
    }
    const complimentary = classifyServices(facts({
      enrollment: packageOf("nutrition", "Nutrition Coaching"),
      override: { id: "comp", mode: "complimentary", reason: null, ends_on: null, created_at: now },
    }));
    expect(complimentary.organization.services).toEqual(["nutrition"]);
    expect(complimentary.paymentState).toBe("exempt");
  });

  it("does not revive ended packages from the legacy profile label", () => {
    const prior = packageOf("nutrition", "Nutrition Coaching", 0);
    const base = facts({
      client: { ...facts().client, coaching_package: prior.package.name },
      endedPackages: [prior.package],
      handling: [pendingHandling],
    });
    expect(classifyServices(base).organization.services).toEqual(["handling"]);
    expect(classifyServices({ ...base, enrollment: prior }).organization.services).toEqual(["nutrition", "handling"]);
    const expired = { id: "comp", mode: "complimentary" as const, reason: null, ends_on: "2026-12-03", created_at: now };
    expect(classifyServices(facts({ override: expired })).organization.services).toEqual([]);
  });

  it("allows handling with free membership and ages it out only when the last assignment ends", () => {
    const base = facts({ client: { ...facts().client, service_tier: "self_serve", user_id: "member" } });
    const completed = { ...pendingHandling, completed_at: now };
    const expired = { ...pendingHandling, access_ends_on: "2026-12-03" };
    const future = { ...pendingHandling, access_starts_on: "2026-12-05" };
    expect(classifyServices({ ...base, handling: [completed, pendingHandling] }).organization)
      .toMatchObject({ free: true, services: ["handling"] });
    const ended = classifyServices({ ...base, handling: [completed, expired, future] });
    expect(ended.organization).toMatchObject({ free: true, services: [] });
    expect(ended.paymentState).toBe("exempt");
    expect(ended.program).toBe(false);
    expect(ended.reviews).toBe(false);
  });

  it("counts an explicit paid membership through scheduled cancellation independently of coaching", () => {
    const member = {
      account_type: "jf_member", subscription_status: "Active (Cancels at period end)", access_start_date: null,
      current_period_end: "2026-12-05T10:00:00Z", grace_period_ends_at: null,
    };
    const input = facts({ member, client: { ...facts().client, service_tier: "self_serve", user_id: "member" }, handling: [pendingHandling] });
    expect(classifyServices(input).organization).toMatchObject({ free: false, services: ["handling"] });
    expect(classifyServices({ ...input, now: "2026-12-06T12:00:00Z" }).organization)
      .toMatchObject({ free: true, services: ["handling"] });
  });

  it("writes only changed checkbox preferences and restores automatic mode on reversal", () => {
    const detected = ["online", "nutrition"] as const;
    const keys = [...detected];
    const saved = { primary: null, overrides: { personal_training: true, handling: false } };
    const draft = changeServiceSelection(keys, saved, saved, "online", false);
    expect(draft.overrides).toEqual({ personal_training: true, handling: false, online: false });
    expect(changeServiceSelection(keys, saved, draft, "online", true)).toEqual(saved);
    const excluded = changeServiceSelection(keys, saved, draft, "personal_training", false);
    expect(excluded.overrides).toEqual({ handling: false, online: false });
  });

  it("leaves actual obligations unchanged when an organization override is added, removed or reset", () => {
    const base = facts({ enrollment: packageOf("complete", "Complete Online Coaching") });
    const edited = classifyServices(base, { overrides: { online: false, handling: true }, primary: "handling" });
    expect(edited.organization).toMatchObject({ detected: ["online", "nutrition"], services: ["nutrition", "handling"], primary: "handling" });
    expect(edited.program).toBe(true);
    expect(edited.handling).toBe(false);
    expect(edited.paymentState).toBe("not_set_up");
    expect(classifyServices(base).organization.primary).toBe("online");
  });
});

describe("combined directory filters", () => {
  const n = directoryFacts(facts({
    enrollment: packageOf("nutrition", "Nutrition Coaching", 0),
    sales: [sale({ offer_name: "Nutrition Coaching", payment_status: "Pending Payment", service_status: "Not Started", amount_paid_cents: 0 })],
  }));
  const online = directoryFacts(facts());
  const handling = directoryFacts(facts({
    client: { ...facts().client, service_tier: "self_serve", user_id: "free" },
    handling: [pendingHandling],
  }), { assignments: [{ status: "preparing", meet: "Meet", date: today, active: true }] });
  const classifications = new Map([["a", online], ["n", n], ["h", handling]]);
  const rows = [row("a"), row("n", { f_needs_review: true }), row("h"), row("h")];
  const opts = { service: "all" as const, flags: [], match: "any" as const, sort: "name", separateNutrition: true,
    handlingView: "active" as const, page: 1, size: 15, mainIds: new Set(["a", "n"]) };

  it("keeps nutrition's actual work and drops unrelated flags from handling and coaching", () => {
    expect(rowDirectoryFlags(applyDirectoryServices(rows[1], n))).toEqual(["no_nutrition", "payment_pending", "needs_review"]);
    expect(rowDirectoryFlags(applyDirectoryServices(rows[2], handling))).toEqual([]);
    expect(rowDirectoryFlags(applyDirectoryServices(rows[0], online))).not.toContain("no_cardio");
  });

  it("moves an edited classification between groups while keeping actual duties", () => {
    const base = facts({ enrollment: packageOf("complete", "Complete Online Coaching") });
    const changed = {
      ...online,
      ...classifyServices(base, { primary: null, overrides: { online: false } }),
    };
    const rowWithOverride = applyDirectoryServices(row("a"), changed);
    expect(rowWithOverride.service_label).toBe("Nutrition");
    expect(rowWithOverride.directory_group).toBe("nutrition");
    expect(rowWithOverride.f_missing_program).toBe(true);
    expect(organizeDirectoryServices([row("a")], new Map([["a", changed]]), {
      ...opts, service: "online",
    }).counts.all).toBe(0);
  });

  it("deduplicates the roster and counts before applying combined Any and All filters", () => {
    const all = organizeDirectoryServices(rows, classifications, opts);
    expect(all.rows.map((r) => r.id)).toEqual(["a"]);
    expect(all.nutritionRows.map((r) => r.id)).toEqual(["n"]);
    expect(all.handlingRows.map((r) => r.id)).toEqual(["h"]);
    expect(all.counts.all).toBe(3);
    const match = organizeDirectoryServices(rows, classifications, {
      ...opts, service: "nutrition", flags: ["no_nutrition", "needs_review"], match: "all",
    });
    expect(match.nutritionRows.map((r) => r.id)).toEqual(["n"]);
    expect(match.counts.all).toBe(1);
    const free = organizeDirectoryServices(rows, classifications, { ...opts, service: "free", flags: ["no_program", "no_payment"] });
    expect(free.counts.all).toBe(1);
    expect(free.handlingRows).toHaveLength(0);
  });
});


describe("Competition Handling placement", () => {
  const manual = { primary: null, overrides: { handling: true } };
  const upcoming = {
    name: "December meet", meet_date: "2026-12-05", is_primary: true,
    prep: { status: "Active", archived: false, start_date: "2026-09-28", end_date: "2026-12-05" },
  };
  const opts = { service: "all" as const, flags: [], match: "any" as const, sort: "name", separateNutrition: true,
    handlingView: "active" as const, page: 1, size: 15, mainIds: new Set(["manual", "automatic"]) };

  it("keeps manual and automatic multi-service profiles in both sections, with one overall count", () => {
    const manualClient = {
      ...directoryFacts(facts()),
      ...classifyServices(facts(), manual),
      handlingMeet: handlingMeetFromCompetitions([upcoming], today),
    };
    const autoClient = directoryFacts(facts({
      enrollment: packageOf("nutrition", "Nutrition Coaching"), handling: [pendingHandling],
    }), { assignments: [
      { status: "ready", meet: "Meet", date: today, active: true },
      { status: "completed", meet: "Last meet", date: "2026-08-01", active: false },
    ] });
    const rows = [row("manual"), row("automatic"), row("manual")];
    const categories = new Map([["manual", manualClient], ["automatic", autoClient]]);
    const result = organizeDirectoryServices(rows, categories, opts);
    expect(result.rows.map((r) => r.id)).toEqual(["manual"]);
    expect(result.nutritionRows.map((r) => r.id)).toEqual(["automatic"]);
    expect(result.handlingRows.map((r) => r.id)).toEqual(["manual", "automatic"]);
    expect(result.handlingRows.map((r) => belongsInHandling(r, "preparing"))).toEqual([true, false]);
    expect(result.handlingRows.map((r) => belongsInHandling(r, "ready"))).toEqual([false, true]);
    expect(result.counts.all).toBe(2);
    expect(result.matchingTotal).toBe(2);
    const filtered = organizeDirectoryServices(rows, categories, {
      ...opts, service: "handling", separateNutrition: false, size: 1,
    });
    expect(filtered.rows[0].in_regular_directory).toBe(true);
    expect(filtered.total).toBe(2);
    expect(filtered.matchingTotal).toBe(2);
  });

  it("places a self-serve client with manual Handling and no meet in Active with setup required", () => {
    const free = facts({ client: { ...facts().client, service_tier: "self_serve", user_id: "free" } });
    const missing = { ...directoryFacts(free), ...classifyServices(free, manual) };
    const mapped = new Map([["free", missing]]);
    for (const service of ["all", "free", "handling"] as const) {
      const result = organizeDirectoryServices([row("free")], mapped, { ...opts, service });
      expect(result.rows).toEqual([]);
      expect(result.handlingRows[0]).toMatchObject({ handling_effective: true, handling_setup_required: true });
      expect(belongsInHandling(result.handlingRows[0], "active")).toBe(true);
      expect(belongsInHandling(result.handlingRows[0], "preparing")).toBe(false);
      expect(result.matchingTotal).toBe(1);
    }
  });

  it("removes Handling placement when excluded while keeping the actual record and coaching", () => {
    const base = facts({ enrollment: packageOf("complete", "Complete Online Coaching"), handling: [pendingHandling] });
    const record = {
      ...directoryFacts(base, { assignments: [
        { status: "preparing", meet: "Meet", date: today, active: true },
        { status: "completed", meet: "Last meet", date: "2026-08-01", active: false },
      ] }),
      ...classifyServices(base, { primary: null, overrides: { handling: false } }),
    };
    const mapped = new Map([["automatic", record]]);
    const result = organizeDirectoryServices([row("automatic")], mapped, { ...opts, handlingView: "completed" });
    expect(result.rows[0]).toMatchObject({ id: "automatic", f_missing_program: true });
    expect(result.handlingRows).toEqual([]);
    expect(record.assignments).toHaveLength(2);
    expect(organizeDirectoryServices([row("automatic")], mapped, { ...opts, service: "handling" }).matchingTotal).toBe(0);
  });

  it("keeps completed assignments in history without treating them as active services", () => {
    const former = facts({ handling: [{ ...pendingHandling, completed_at: now }] });
    const record = directoryFacts(former, { assignments: [{ status: "completed", meet: "Last meet", date: today, active: false }] });
    const mapped = new Map([["automatic", record]]);
    const result = organizeDirectoryServices([row("automatic")], mapped, opts);
    expect(belongsInHandling(result.handlingRows[0], "active")).toBe(false);
    expect(belongsInHandling(result.handlingRows[0], "completed")).toBe(true);
  });
});
