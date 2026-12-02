import { describe, expect, it } from "vitest";
import {
  autoFreeDecision,
  buildEntitlements,
  parseAutoFreeSettings,
  saleGrant,
  servicesForAi,
  type EntitlementInput,
  type SaleLite,
} from "@/lib/entitlements/entitlements";

const TODAY = "2026-12-10";
const SETTINGS = { enabled: true, graceDays: 3, since: "2026-12-02" };

function sale(p: Partial<SaleLite>): SaleLite {
  return {
    id: p.id ?? "s1",
    offer_name: "Online Coaching — $130/month",
    offer_type: "Coaching",
    payment_status: "Paid",
    service_status: "Active",
    stripe_subscription_id: null,
    stripe_subscription_status: null,
    cancel_at_period_end: false,
    next_billing_date: null,
    term_start_date: null,
    term_end_date: null,
    package_expiry_date: null,
    sessions_purchased: null,
    sessions_completed: null,
    sessions_missed: null,
    amount_paid_cents: 13000,
    amount_outstanding_cents: 0,
    payment_link_expires_at: null,
    archived_at: null,
    last_payment_update_at: null,
    updated_at: "2026-12-01T00:00:00Z",
    ...p,
  };
}

function input(p: Partial<EntitlementInput>): EntitlementInput {
  return {
    today: TODAY,
    client: { service_tier: "coaching", status: "Active", archived: false, payment_status: "Not Sent" },
    enrollment: null,
    sales: [],
    futureSessions: 0,
    handling: [],
    premium: false,
    override: null,
    ...p,
  };
}

const complete = {
  id: "e1",
  sale_id: "s1",
  starts_on: "2026-11-01",
  contracted_price_cents: null,
  package: { slug: "complete", name: "Complete Online Coaching", kind: "subscription", features: [], included_calls: 0, price_cents: 13000 },
};

describe("what grants coaching", () => {
  it("a live subscription grants, until its period end when set to end", () => {
    const g = saleGrant(sale({ stripe_subscription_id: "sub_1", stripe_subscription_status: "active", cancel_at_period_end: true, next_billing_date: "2026-12-20" }), TODAY);
    expect(g.grant?.kind).toBe("subscription");
    expect(g.grant?.until).toBe("2026-12-20");
  });

  it("a failing (past due) subscription still grants: billing is apart from access", () => {
    const e = buildEntitlements(input({ enrollment: complete, sales: [sale({ stripe_subscription_id: "sub_1", stripe_subscription_status: "past_due", payment_status: "Overdue" })] }));
    expect(e.grants.length).toBeGreaterThan(0);
    expect(e.billing.state).toBe("failing");
    expect(autoFreeDecision(e, SETTINGS, TODAY).action).toBe("keep");
  });

  it("a cancelled subscription ends access on the day Stripe ended it", () => {
    const g = saleGrant(sale({ stripe_subscription_id: "sub_1", stripe_subscription_status: "canceled", payment_status: "Cancelled", service_status: "Cancelled", last_payment_update_at: "2026-12-05T10:00:00Z" }), TODAY);
    expect(g.grant).toBeNull();
    expect(g.endedOn).toBe("2026-12-05");
  });

  it("a set number of payments paid in full is not an end", () => {
    const g = saleGrant(sale({ stripe_subscription_id: "sub_1", stripe_subscription_status: "canceled", payment_status: "Paid" }), TODAY);
    expect(g.grant?.kind).toBe("open");
  });

  it("a session package grants while sessions are left and its term runs", () => {
    const left = saleGrant(sale({ offer_name: "Personal Training — 16 Sessions", sessions_purchased: 16, sessions_completed: 10, term_end_date: "2026-12-20" }), TODAY);
    expect(left.grant?.kind).toBe("sessions");
    expect(left.grant?.label).toMatch(/6 left/);
    const used = saleGrant(sale({ sessions_purchased: 16, sessions_completed: 16, term_end_date: "2026-12-06" }), TODAY);
    expect(used.grant).toBeNull();
    expect(used.endedOn).toBe("2026-12-06");
  });

  it("a deposit is never a service, and an archived sale never counts", () => {
    expect(saleGrant(sale({ offer_name: "Personal Training — Deposit" }), TODAY).grant).toBeNull();
    expect(saleGrant(sale({ archived_at: "2026-11-01T00:00:00Z" }), TODAY).grant).toBeNull();
  });

  it("an unpaid renewal still out keeps access (owed, not ended); an expired link doesn't", () => {
    expect(saleGrant(sale({ payment_status: "Unpaid", amount_paid_cents: 0, sessions_purchased: 16 }), TODAY).grant?.kind).toBe("pending");
    expect(saleGrant(sale({ payment_status: "Unpaid", amount_paid_cents: 0, payment_link_expires_at: "2026-12-01T00:00:00Z" }), TODAY).grant).toBeNull();
  });

  it("a paid sale with no end date on file is open-ended, as sold", () => {
    expect(saleGrant(sale({ offer_name: "Online Coaching — Legacy" }), TODAY).grant?.kind).toBe("open");
  });

  it("a fixed term grants until its last day", () => {
    expect(saleGrant(sale({ term_end_date: "2027-06-02" }), TODAY).grant?.kind).toBe("term");
    expect(saleGrant(sale({ term_end_date: "2026-12-09" }), TODAY)).toEqual({ grant: null, endedOn: "2026-12-09" });
  });
});

describe("the automatic move to Free", () => {
  const ended = sale({ stripe_subscription_id: "sub_1", stripe_subscription_status: "canceled", payment_status: "Cancelled", service_status: "Cancelled", last_payment_update_at: "2026-12-08T10:00:00Z" });

  it("schedules after the grace days once the last paid grant ended", () => {
    const d = autoFreeDecision(buildEntitlements(input({ sales: [ended] })), SETTINGS, TODAY);
    expect(d).toMatchObject({ action: "schedule", effectiveOn: "2026-12-13" });
  });

  it("another purchase still covering coaching keeps them", () => {
    const e = buildEntitlements(input({ sales: [ended, sale({ id: "s2", offer_name: "Personal Training — 6-Month", sessions_purchased: 24, sessions_completed: 3, term_end_date: "2027-03-01" })] }));
    expect(autoFreeDecision(e, SETTINGS, TODAY)).toEqual({ action: "keep", why: "granted" });
  });

  it("booked sessions ahead keep them", () => {
    const e = buildEntitlements(input({ sales: [ended], futureSessions: 3 }));
    expect(autoFreeDecision(e, SETTINGS, TODAY)).toEqual({ action: "keep", why: "granted" });
  });

  it("the admin's complimentary access or keep-access wins until it ends", () => {
    const comp = buildEntitlements(input({ sales: [ended], override: { id: "o", mode: "complimentary", reason: null, ends_on: null, created_at: "" } }));
    expect(comp.grants.some((g) => g.kind === "complimentary")).toBe(true);
    expect(autoFreeDecision(comp, SETTINGS, TODAY).action).toBe("keep");
    const kept = buildEntitlements(input({ sales: [ended], override: { id: "o", mode: "keep_access", reason: "renewing", ends_on: "2026-12-31", created_at: "" } }));
    expect(autoFreeDecision(kept, SETTINGS, TODAY)).toEqual({ action: "keep", why: "override" });
    const lapsed = buildEntitlements(input({ sales: [ended], override: { id: "o", mode: "keep_access", reason: null, ends_on: "2026-12-09", created_at: "" } }));
    expect(autoFreeDecision(lapsed, SETTINGS, TODAY).action).toBe("schedule");
  });

  it("a legacy client with nothing on file is never moved on its own", () => {
    expect(autoFreeDecision(buildEntitlements(input({})), SETTINGS, TODAY)).toEqual({ action: "keep", why: "never_paid" });
  });

  it("access that ended before the cutover never moves anyone (migration keeps access)", () => {
    const old = sale({ stripe_subscription_id: "sub_1", stripe_subscription_status: "canceled", payment_status: "Cancelled", last_payment_update_at: "2026-10-01T00:00:00Z" });
    expect(autoFreeDecision(buildEntitlements(input({ sales: [old] })), SETTINGS, TODAY)).toEqual({ action: "keep", why: "before_cutover" });
  });

  it("never for a free member, a deactivated account, or when switched off", () => {
    expect(autoFreeDecision(buildEntitlements(input({ sales: [ended], client: { service_tier: "self_serve", status: "Member", archived: false, payment_status: null } })), SETTINGS, TODAY).action).toBe("keep");
    expect(autoFreeDecision(buildEntitlements(input({ sales: [ended], client: { service_tier: "coaching", status: "Deactivated", archived: true, payment_status: null } })), SETTINGS, TODAY)).toEqual({ action: "keep", why: "inactive" });
    expect(autoFreeDecision(buildEntitlements(input({ sales: [ended] })), { ...SETTINGS, enabled: false }, TODAY)).toEqual({ action: "keep", why: "disabled" });
  });

  it("reads its settings safely", () => {
    expect(parseAutoFreeSettings('{"enabled":true,"grace_days":5,"since":"2026-12-02"}')).toEqual({ enabled: true, graceDays: 5, since: "2026-12-02" });
    expect(parseAutoFreeSettings("not json").enabled).toBe(true);
    expect(parseAutoFreeSettings('{"grace_days":999}').graceDays).toBe(30);
  });
});

describe("services and responsibilities", () => {
  it("a package says what it is and what the coach owes", () => {
    const e = buildEntitlements(input({ enrollment: complete, sales: [sale({ stripe_subscription_id: "sub_1", stripe_subscription_status: "active", payment_status: "Active Subscription" })] }));
    expect(e.serviceLabel).toBe("Complete Online Coaching");
    expect(e.services).toHaveLength(1); // the package's own sale isn't listed twice
    expect(e.responsibilities.some((r) => /program/i.test(r))).toBe(true);
    expect(e.billing.state).toBe("current");
  });

  it("nutrition coaching never makes the coach responsible for programming, and Cleo is told", () => {
    const e = buildEntitlements(input({ enrollment: { ...complete, package: { ...complete.package, slug: "nutrition", name: "Nutrition Coaching" } } }));
    expect(e.responsibilities.join(" ")).toMatch(/No programming/);
    expect(servicesForAi(e)).toMatch(/don't propose program/);
  });

  it("several services at once: personal training, meet handling, premium", () => {
    const e = buildEntitlements(
      input({
        sales: [sale({ offer_name: "Personal Training — 16 Sessions", sessions_purchased: 16, sessions_completed: 4 })],
        handling: [{ competition_name: "Westerns", meet_date: "2027-02-08", status: "active" }],
        premium: true,
      }),
    );
    expect(e.services.map((s) => s.label)).toEqual(["Personal training", "Meet-day handling", "JF Effect Premium"]);
    expect(e.serviceLabel).toBe("Personal training · 12 left + meet handling");
  });

  it("the client's own special price shows on their package", () => {
    const e = buildEntitlements(input({ enrollment: { ...complete, contracted_price_cents: 6500 } }));
    expect(e.services[0].detail).toMatch(/\$65\/month · their own price/);
  });

  it("a comped coaching client reads complimentary, never 'not paying'", () => {
    const e = buildEntitlements(input({ client: { service_tier: "coaching", status: "New Client", archived: false, payment_status: "Complimentary" } }));
    expect(e.billing.state).toBe("complimentary");
    expect(e.serviceLabel).toBe("Coaching (complimentary)");
  });
});
