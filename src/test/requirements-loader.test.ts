import { describe, expect, it } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";
import { loadCatalog, loadPeopleIds, loadSubjects } from "@/lib/requirements/load.server";
import { resolveRequirements, type ResolvedRequirement } from "@/lib/requirements/engine";

/**
 * The loader reads real-shaped rows (as PostgREST returns them, embeds
 * included) into the engine's Subject, and the engine's answer for each
 * person is what production's records say: nothing assumed, nothing lost.
 */
const NOW = new Date("2026-12-02T18:00:00Z");
const ORG = "00000000-0000-0000-0000-00000000000f";

class OrgDb extends FakeDb {
  override async rpc(fn?: string): Promise<{ data: any; error: null }> {
    return { data: fn === "jf_org_id" ? ORG : null, error: null };
  }
}

const T = "2026-12-02T00:00:00Z";
const rule = (r: Record<string, unknown>) => ({
  managed_by: null,
  description: null,
  legal_document_id: null,
  form_id: null,
  system_check: null,
  excludes: [],
  stage: "account",
  enforcement: "track",
  grace_days: 0,
  options: {},
  active: true,
  activated_at: T,
  sort: 100,
  ...r,
});
const version = (id: string, doc: string, n: number, ask: boolean, published = true) => ({
  id,
  document_id: doc,
  version_number: n,
  status: published ? "published" : "archived",
  needs_legal_review: !published,
  requires_reacceptance: ask,
  published_at: published ? "2026-06-14T00:00:00Z" : null,
  signature_method: "checkbox",
  title: `v${n}`,
});
const accept = (id: string, user: string, doc: string, versionId: string, n: number, extra: Record<string, unknown> = {}) => ({
  id,
  user_id: user,
  document_id: doc,
  version_id: versionId,
  accepted_at: "2026-06-15T00:00:00Z",
  revoked_at: null,
  signature_method: "checkbox",
  context_ref: null,
  checkbox_checked: true,
  acknowledgement_text: "I have read and accept.",
  version: { version_number: n },
  ...extra,
});

const FORM = "form-screening";
const Q1 = "q-heart";

function db() {
  return new OrgDb({
    requirement_rules: [
      rule({ id: "r-terms", key: "terms", title: "Terms of Service", source: "legal_document", legal_document_id: "d-terms", managed_by: "portal_gate", audiences: ["athlete"], enforcement: "gate", options: { carryForward: true }, sort: 10 }),
      rule({ id: "r-billing", key: "recurring_billing", title: "Recurring Billing Disclosure", source: "legal_document", legal_document_id: "d-billing", audiences: ["paid_member"], options: { carryForward: true }, sort: 50 }),
      rule({ id: "r-coaching", key: "coaching_agreement", title: "Coaching Agreement", source: "coaching_agreement", managed_by: "coaching_agreement", audiences: ["coaching_client"], enforcement: "gate", sort: 30 }),
      rule({ id: "r-screen", key: "health_screening", title: "Pre-activity health screening", source: "native_form", form_id: FORM, audiences: ["in_person"], stage: "before_service", enforcement: "remind", options: { maxAgeDays: 365, flagWhen: { questionIds: [Q1], equals: "Yes" } }, sort: 80 }),
      rule({ id: "r-team", key: "team_agreement", title: "JF Effect Team Agreement", source: "legal_document", legal_document_id: "d-team", audiences: ["team"], excludes: ["owner"], enforcement: "gate", grace_days: 14, sort: 200 }),
      rule({ id: "r-contractor", key: "contractor_agreement", title: "Independent Contractor Agreement", source: "legal_document", legal_document_id: "d-contract", audiences: ["team_contractor"], excludes: ["owner"], enforcement: "remind", sort: 210 }),
    ],
    legal_documents: [
      { id: "d-terms", slug: "terms-of-service", title: "Terms of Service", archived: false, emergency_disabled: false, current_version_id: "t9" },
      { id: "d-billing", slug: "recurring-billing-disclosure", title: "Recurring Billing Disclosure", archived: false, emergency_disabled: false, current_version_id: "b4" },
      { id: "d-team", slug: "team-agreement", title: "JF Effect Team Agreement", archived: false, emergency_disabled: false, current_version_id: "tm1" },
      { id: "d-contract", slug: "contractor-agreement-coaching", title: "Independent Contractor Agreement", archived: false, emergency_disabled: false, current_version_id: null },
    ],
    legal_document_versions: [
      version("t1", "d-terms", 1, true), version("t2", "d-terms", 2, true), version("t3", "d-terms", 3, true), version("t9", "d-terms", 9, false),
      version("b1", "d-billing", 1, true), version("b2", "d-billing", 2, false), version("b4", "d-billing", 4, false),
      version("tm1", "d-team", 1, true),
      { ...version("c1", "d-contract", 1, true, false), status: "draft" },
    ],
    nf_forms: [{ id: FORM, title: "Pre-activity health screening", active: true, archived: false }],
    user_roles: [
      { user_id: "u-marc", role: "client" }, { user_id: "u-nico", role: "client" }, { user_id: "u-pat", role: "client" },
      { user_id: "u-coach", role: "coach" }, { user_id: "u-owner", role: "admin" },
    ],
    business_owners: [{ user_id: "u-owner", created_at: "2026-01-01T00:00:00Z" }],
    clients: [
      { id: "c-marc", user_id: "u-marc", full_name: "Marc", service_tier: "coaching", status: "Active", archived: false, portal_access_disabled: false, date_of_birth: "1990-01-01", created_at: "2026-05-01T00:00:00Z" },
      { id: "c-nico", user_id: "u-nico", full_name: "Nico", service_tier: "self_serve", status: "Member", archived: false, portal_access_disabled: false, date_of_birth: null, created_at: "2026-06-14T00:00:00Z" },
      { id: "c-pat", user_id: "u-pat", full_name: "Pat", service_tier: "coaching", status: "Active", archived: false, portal_access_disabled: false, date_of_birth: "2010-03-01", created_at: "2026-09-01T00:00:00Z" },
      { id: "c-gone", user_id: "u-gone", full_name: "Gone", service_tier: "coaching", status: "Deactivated", archived: false, portal_access_disabled: false, date_of_birth: null, created_at: "2026-02-01T00:00:00Z" },
    ],
    profiles: [{ id: "u-coach", full_name: "Casey Coach", email: "casey@example.test", created_at: "2026-11-01T00:00:00Z" }],
    organization_members: [
      { org_id: ORG, user_id: "u-coach", role: "coach", status: "active", engagement: "contractor", joined_at: "2026-11-01T00:00:00Z" },
      { org_id: ORG, user_id: "u-owner", role: "owner", status: "active", engagement: null, joined_at: "2026-01-01T00:00:00Z" },
    ],
    app_members: [{ id: "m-nico", user_id: "u-nico", stripe_subscription_id: "sub_123" }],
    member_access: [],
    coaching_purchase_approvals: [],
    pt_sessions: [{ client_id: "c-pat", starts_at: "2026-12-05T15:00:00Z", status: "Scheduled", uses_credit: true, wants_meet: false }],
    client_goals_setup: [],
    coaching_package_enrollments: [],
    legal_acceptances: [
      // Marc accepted Terms v2 only; v3 asked everyone again.
      accept("a-marc", "u-marc", "d-terms", "t2", 2),
      // Nico accepted Terms v9, and the billing disclosure v2 (v4 didn't ask again).
      accept("a-nico-t", "u-nico", "d-terms", "t9", 9),
      accept("a-nico-b", "u-nico", "d-billing", "b2", 2),
      // Pat accepted Terms v3 (the floor): counts for v9 by notice.
      accept("a-pat", "u-pat", "d-terms", "t3", 3),
    ],
    coaching_agreement_signatures: [
      { id: "s-marc", client_id: "c-marc", signed_at: "2026-05-02T00:00:00Z", typed_name: "Marc", signature_method: "typed", coaching_agreement_versions: { version: "3.1" } },
    ],
    coaching_agreement_client_state: [],
    nf_submissions: [{ id: "sub-pat", client_id: "c-pat", form_id: FORM, submitted_at: "2026-11-30T00:00:00Z", reviewed_at: null }],
    nf_answers: [{ submission_id: "sub-pat", question_id: Q1, value_text: "Yes", value_json: null }],
    requirement_exemptions: [],
    requirement_assignments: [],
    competition_handling: [],
    competitions: [],
  });
}

const byKey = (list: ResolvedRequirement[]) => Object.fromEntries(list.map((r) => [r.key, r]));

describe("requirements loader + engine on real-shaped rows", () => {
  it("reads each person's evidence and decides from it alone", async () => {
    const d = db();
    const catalog = await loadCatalog(d);
    expect(catalog.sources.legal["d-terms"].reacceptFloor).toBe(3);
    expect(catalog.sources.legal["d-billing"].reacceptFloor).toBe(1);
    const subjects = await loadSubjects(d, ["u-marc", "u-nico", "u-pat", "u-coach", "u-owner"], catalog, { now: NOW });
    const [marc, nico, pat, coach, owner] = subjects.map((s) => byKey(resolveRequirements(catalog.rules, catalog.sources, s, NOW)));

    // Marc: accepted only below the floor, so the current Terms are needed; his Coaching Agreement is signed.
    expect(marc.terms.status).toBe("outstanding");
    expect(marc.terms.reason).toMatch(/version 3 asked everyone/);
    expect(marc.coaching_agreement.status).toBe("complete");
    expect(marc.recurring_billing).toBeUndefined();

    // Nico, a paid member: Terms current; billing v2 applies by notice to v4; no Coaching Agreement.
    expect(nico.terms.status).toBe("complete");
    expect(nico.recurring_billing.status).toBe("complete_prior");
    expect(nico.coaching_agreement).toBeUndefined();

    // Pat trains in person, is under 18, said Yes on the screening: it waits on the coach.
    expect(subjects[2].inPerson).toBe(true);
    expect(subjects[2].nextInPersonAt).toBe("2026-12-05T15:00:00Z");
    expect(pat.terms.status).toBe("complete_prior");
    expect(pat.health_screening.status).toBe("awaiting_review");
    expect(pat.coaching_agreement.status).toBe("outstanding");

    // The contract coach: the team agreement (14 days' grace from going live) and the contractor
    // agreement, which is still a draft, so never asked.
    expect(subjects[3].engagement).toBe("contractor");
    expect(coach.team_agreement.status).toBe("outstanding");
    expect(coach.team_agreement.blocking).toBe(false);
    expect(coach.contractor_agreement.status).toBe("not_live");

    // The owner signs nothing to himself.
    expect(owner.team_agreement).toBeUndefined();
    expect(owner.contractor_agreement).toBeUndefined();
  });

  it("a coach's view of a client never carries team relationships", async () => {
    const d = db();
    const catalog = await loadCatalog(d);
    const [coach] = await loadSubjects(d, ["u-coach"], catalog, { now: NOW });
    const asClient = resolveRequirements(catalog.rules, catalog.sources, coach, NOW, { scope: "client" });
    expect(asClient.some((r) => r.kind === "team")).toBe(false);
  });

  it("lists people with requirements: active athletes and the team, never a deactivated account", async () => {
    const d = db();
    const ids = await loadPeopleIds(d, { clients: true, team: true });
    expect(ids.sort()).toEqual(["u-coach", "u-marc", "u-nico", "u-owner", "u-pat"]);
    expect(await loadPeopleIds(d, { clientIds: ["c-gone", "c-marc"] })).toEqual(["u-marc"]);
  });
});
