import { describe, expect, it } from "vitest";
import { MEMBERSHIP_AGREEMENT_ACKS, membershipAckText, CLICK_ACCEPTANCE_VERSION_ID } from "@/lib/membership-agreement/acks";
import { deriveTags, ruleApplies, ruleKind, type RequirementRule, type Sources, type Subject } from "@/lib/requirements/model";
import { resolveRequirements, gateStart, isDone, outstanding, needsAction } from "@/lib/requirements/engine";

const NOW = new Date("2026-12-02T18:00:00Z");

function rule(p: Partial<RequirementRule> & Pick<RequirementRule, "key" | "source">): RequirementRule {
  return {
    id: p.key,
    managedBy: null,
    title: p.key,
    description: null,
    legalDocumentId: null,
    formId: null,
    systemCheck: null,
    audiences: ["athlete"],
    excludes: [],
    stage: "account",
    enforcement: "track",
    graceDays: 0,
    options: {},
    active: true,
    activatedAt: "2026-06-01T00:00:00Z",
    sort: 100,
    ...p,
  };
}

function subject(p: Partial<Subject> = {}): Subject {
  return {
    userId: "u1",
    clientId: "c1",
    name: "Marc",
    startedAt: "2026-07-01T00:00:00Z",
    roles: ["client"],
    isOwner: false,
    client: { tier: "coaching", status: "Active", archived: false, portalDisabled: false, dateOfBirth: "1995-05-05", goalsRequired: true, goalsComplete: true },
    paidMembership: false,
    premium: false,
    inPerson: false,
    nextInPersonAt: null,
    engagement: null,
    independentCoach: false,
    handlingMeets: [],
    legal: [],
    coaching: null,
    forms: [],
    exemptions: [],
    assignments: [],
    ...p,
  };
}

const TERMS = "doc-terms";
const sources: Sources = {
  legal: {
    [TERMS]: {
      id: TERMS, slug: "terms-of-service", title: "Terms of Service", archived: false, emergencyDisabled: false,
      current: { id: "t9", versionNumber: 9, status: "published", needsLegalReview: false, requiresReacceptance: false, publishedAt: "2026-11-26T00:00:00Z", signatureMethod: "checkbox", title: "Terms" },
      // version 3 (Oct 29 2026) asked everyone to accept again
      reacceptFloor: 3,
    },
    "doc-member": {
      id: "doc-member", slug: "membership-agreement", title: "Membership Agreement", archived: false, emergencyDisabled: false,
      current: { id: CLICK_ACCEPTANCE_VERSION_ID, versionNumber: 7, status: "published", needsLegalReview: false, requiresReacceptance: false, publishedAt: "2026-11-26T00:00:00Z", signatureMethod: "checkbox", title: "Membership" },
      reacceptFloor: 6,
    },
    "doc-team": {
      id: "doc-team", slug: "team-confidentiality-agreement", title: "Team Confidentiality", archived: false, emergencyDisabled: false,
      current: { id: "tm1", versionNumber: 1, status: "draft", needsLegalReview: true, requiresReacceptance: true, publishedAt: null, signatureMethod: "typed_name", title: "Team" },
      reacceptFloor: 1,
    },
  },
  forms: {
    "form-screen": { id: "form-screen", title: "Health screening", active: false, archived: false },
    "form-live": { id: "form-live", title: "Live form", active: true, archived: false },
  },
};
const termsRule = rule({ key: "terms", source: "legal_document", legalDocumentId: TERMS, enforcement: "gate", options: { carryForward: true } });

describe("relationships come from records", () => {
  it("tags an active coaching client, an in-person client and a minor", () => {
    const tags = deriveTags(subject({ inPerson: true, client: { ...subject().client!, dateOfBirth: "2010-01-01" } }), NOW);
    expect([...tags].sort()).toEqual(["athlete", "coaching_client", "in_person", "minor"]);
  });
  it("an archived, deactivated or portal-disabled athlete is not an athlete", () => {
    for (const c of [{ archived: true }, { status: "Deactivated" }, { portalDisabled: true }]) {
      expect(deriveTags(subject({ client: { ...subject().client!, ...c } }), NOW).has("athlete")).toBe(false);
    }
  });
  it("a member with a paid subscription is a paid member; a coaching client never is", () => {
    expect(deriveTags(subject({ client: { ...subject().client!, tier: "self_serve" }, paidMembership: true }), NOW).has("paid_member")).toBe(true);
    expect(deriveTags(subject({ paidMembership: true }), NOW).has("paid_member")).toBe(false);
  });
  it("team members, the owner and contractors", () => {
    const finance = deriveTags(subject({ client: null, roles: ["finance"] }), NOW);
    expect(finance.has("team") && finance.has("team_finance")).toBe(true);
    const owner = deriveTags(subject({ client: null, roles: ["admin"], isOwner: true }), NOW);
    expect(owner.has("owner") && owner.has("team_admin")).toBe(true);
    expect(deriveTags(subject({ client: null, roles: ["coach"], engagement: "contractor" }), NOW).has("team_contractor")).toBe(true);
  });
  it("a minor turns 18 on their birthday", () => {
    const at = (dob: string) => deriveTags(subject({ client: { ...subject().client!, dateOfBirth: dob } }), NOW).has("minor");
    expect(at("2008-12-03")).toBe(true);
    expect(at("2008-12-02")).toBe(false);
  });
  it("the owner is only ever business_owners; engagement never makes an owner", () => {
    expect(deriveTags(subject({ client: null, roles: ["admin"], isOwner: false }), NOW).has("owner")).toBe(false);
  });
  it("a member the coach approved for coaching signs the Coaching Agreement", () => {
    const m = subject({ client: { ...subject().client!, tier: "self_serve" } });
    expect(deriveTags(m, NOW).has("coaching_client")).toBe(false);
    expect(deriveTags({ ...m, approvedForCoaching: true }, NOW).has("coaching_client")).toBe(true);
  });
  it("a rule for team tags only is a team rule", () => {
    expect(ruleKind({ audiences: ["team"] })).toBe("team");
    expect(ruleKind({ audiences: ["team_contractor", "assigned"] })).toBe("team");
    expect(ruleKind({ audiences: ["athlete"] })).toBe("client");
    expect(ruleKind({ audiences: ["assigned"] })).toBe("client");
  });
  it("excludes win over audiences; assigned-only rules need an assignment", () => {
    const team = rule({ key: "team", source: "legal_document", audiences: ["team"], excludes: ["owner"] });
    expect(ruleApplies(team, new Set(["team", "owner"]), false)).toBe(false);
    expect(ruleApplies(team, new Set(["team"]), false)).toBe(true);
    const assignedOnly = rule({ key: "a", source: "legal_document", audiences: ["assigned"] });
    expect(ruleApplies(assignedOnly, new Set(["athlete"]), false)).toBe(false);
    expect(ruleApplies(assignedOnly, new Set(["athlete"]), true)).toBe(true);
    expect(ruleApplies({ ...assignedOnly, active: false }, new Set(["athlete"]), true)).toBe(false);
  });
});

describe("legal documents: earlier acceptances are kept exactly as the owner published them", () => {
  const acc = (versionId: string, versionNumber: number, extra: Partial<Subject["legal"][number]> = {}) => ({
    id: "a-" + versionId, documentId: TERMS, versionId, versionNumber, acceptedAt: "2026-07-01T00:00:00Z", revokedAt: null,
    signatureMethod: "checkbox", contextRef: null, checkboxChecked: true, acknowledgementText: "x", ...extra,
  });
  it("the current version accepted is complete", () => {
    const [r] = resolveRequirements([termsRule], sources, subject({ legal: [acc("t9", 9)] }), NOW);
    expect(r.status).toBe("complete");
    expect(r.recordId).toBe("a-t9");
    expect(r.blocking).toBe(false);
  });
  it("an earlier version at or above the re-acceptance floor carries, labelled as earlier", () => {
    const [r] = resolveRequirements([termsRule], sources, subject({ legal: [acc("t6", 6)] }), NOW);
    expect(r.status).toBe("complete_prior");
    expect(r.versionLabel).toBe("v6");
    expect(r.reason).toContain("applies by notice");
    expect(isDone(r)).toBe(true);
  });
  it("an earlier version below the floor never carries (version 3 asked everyone again)", () => {
    const [r] = resolveRequirements([termsRule], sources, subject({ legal: [acc("t2", 2)] }), NOW);
    expect(r.status).toBe("outstanding");
    expect(r.reason).toContain("version 3 asked everyone to accept again");
  });
  it("without carryForward only the current version counts", () => {
    const [r] = resolveRequirements([{ ...termsRule, options: {} }], sources, subject({ legal: [acc("t6", 6)] }), NOW);
    expect(r.status).toBe("outstanding");
  });
  it("an earlier version doesn't carry when the current one asks again, and it blocks (a gate)", () => {
    const s = { ...sources, legal: { ...sources.legal, [TERMS]: { ...sources.legal[TERMS], current: { ...sources.legal[TERMS].current!, requiresReacceptance: true } } } };
    const [r] = resolveRequirements([termsRule], s, subject({ legal: [acc("t6", 6)] }), NOW);
    expect(r.status).toBe("outstanding");
    expect(r.reason).toContain("asks again");
    expect(r.blocking).toBe(true);
  });
  it("a revoked acceptance never counts", () => {
    const [r] = resolveRequirements([termsRule], sources, subject({ legal: [acc("t9", 9, { revokedAt: "2026-08-01T00:00:00Z" })] }), NOW);
    expect(r.status).toBe("outstanding");
  });
  it("nothing that isn't live is ever asked: a draft that needs professional review", () => {
    const team = rule({ key: "team", source: "legal_document", legalDocumentId: "doc-team", audiences: ["team"], enforcement: "gate" });
    const [r] = resolveRequirements([team], sources, subject({ client: null, roles: ["finance"] }), NOW);
    expect(r.status).toBe("not_live");
    expect(r.blocking).toBe(false);
    expect(outstanding([r])).toEqual([]);
  });
  it("the Membership Agreement counts only in-app acceptances from version 3", () => {
    const member = rule({ key: "membership", source: "legal_document", legalDocumentId: "doc-member", audiences: ["member"], options: { minVersion: 3, acceptance: "member_app" } });
    const m = subject({ client: { ...subject().client!, tier: "self_serve" } });
    const ack = membershipAckText(MEMBERSHIP_AGREEMENT_ACKS.map((a) => a.id));
    const inApp = { id: "a6", documentId: "doc-member", versionId: "m6", versionNumber: 6, acceptedAt: "2026-11-26T00:00:00Z", revokedAt: null, signatureMethod: "checkbox", contextRef: "member_app", checkboxChecked: true, acknowledgementText: ack };
    const checkout = { ...inApp, id: "a2", versionId: "m2", versionNumber: 2, contextRef: "checkout" };
    expect(resolveRequirements([member], sources, { ...m, legal: [checkout] }, NOW)[0].status).toBe("outstanding");
    // an in-app acceptance of any version but v6 never carries to v7 (the app's own rule)
    expect(resolveRequirements([member], sources, { ...m, legal: [{ ...inApp, versionNumber: 5, versionId: "m5" }] }, NOW)[0].status).toBe("outstanding");
    expect(resolveRequirements([member], sources, { ...m, legal: [inApp] }, NOW)[0].status).toBe("complete_prior");
    expect(resolveRequirements([member], sources, { ...m, legal: [{ ...inApp, versionId: CLICK_ACCEPTANCE_VERSION_ID, versionNumber: 7 }] }, NOW)[0].status).toBe("complete");
    // a coaching client never gets it
    expect(resolveRequirements([member], sources, subject({ legal: [inApp] }), NOW)).toEqual([]);
  });
});

describe("gates: grace for people already here, none for people who arrive later", () => {
  it("gateStart", () => {
    expect(gateStart(null, "2026-01-01T00:00:00Z", 14)).toBeNull();
    expect(gateStart("2026-12-01T00:00:00Z", "2026-06-01T00:00:00Z", 14)).toBe("2026-12-15T00:00:00.000Z");
    expect(gateStart("2026-12-01T00:00:00Z", "2026-12-10T00:00:00Z", 14)).toBe("2026-12-10T00:00:00Z");
    expect(gateStart("2026-12-01T00:00:00Z", null, 0)).toBe("2026-12-01T00:00:00Z");
  });
  it("a new gate rule waits out its grace for an existing person", () => {
    const team = { ...sources, legal: { ...sources.legal, "doc-team": { ...sources.legal["doc-team"], current: { ...sources.legal["doc-team"].current!, status: "published" as const, needsLegalReview: false, publishedAt: "2026-12-01T00:00:00Z" } } } };
    const r = rule({ key: "team", source: "legal_document", legalDocumentId: "doc-team", audiences: ["team"], excludes: ["owner"], enforcement: "gate", graceDays: 14 });
    const fin = subject({ client: null, roles: ["finance"], startedAt: "2026-06-01T00:00:00Z" });
    const [res] = resolveRequirements([r], team, fin, NOW);
    expect(res.status).toBe("outstanding");
    expect(res.blocking).toBe(false);
    expect(res.dueAt).toBe("2026-12-15T00:00:00.000Z");
    const [late] = resolveRequirements([r], team, fin, new Date("2026-12-16T00:00:00Z"));
    expect(late.blocking).toBe(true);
    // the owner never signs to himself
    expect(resolveRequirements([r], team, subject({ client: null, roles: ["admin"], isOwner: true }), NOW)).toEqual([]);
  });
  it("track and remind never block", () => {
    for (const enforcement of ["track", "remind"] as const) {
      const [r] = resolveRequirements([{ ...termsRule, enforcement }], sources, subject(), NOW);
      expect(r.status).toBe("outstanding");
      expect(r.blocking).toBe(false);
    }
  });
});

describe("exemptions and assignments are explicit", () => {
  it("an exemption reads as exempt, never as accepted, and never hides evidence", () => {
    const ex = { id: "e1", ruleId: "terms", kind: "signed_elsewhere" as const, note: "Paper copy", setAt: "2026-10-01T00:00:00Z", documentId: "d1", versionNumber: 9 };
    const [r] = resolveRequirements([termsRule], sources, subject({ exemptions: [ex] }), NOW);
    expect(r.status).toBe("exempt");
    expect(r.recordId).toBeNull();
    expect(r.blocking).toBe(false);
    expect(r.exemption?.documentId).toBe("d1");
    const [signed] = resolveRequirements([termsRule], sources, subject({ exemptions: [ex], legal: [{ id: "a", documentId: TERMS, versionId: "t9", versionNumber: 9, acceptedAt: "2026-11-27T00:00:00Z", revokedAt: null, signatureMethod: "checkbox", contextRef: null, checkboxChecked: true, acknowledgementText: "x" }] }), NOW);
    expect(signed.status).toBe("complete");
  });
  it("an assignment brings a rule to one person with its due date", () => {
    const r = rule({ key: "live", source: "native_form", formId: "form-live", audiences: ["assigned"], enforcement: "gate" });
    expect(resolveRequirements([r], sources, subject(), NOW)).toEqual([]);
    const [res] = resolveRequirements([r], sources, subject({ assignments: [{ id: "as1", ruleId: "live", assignedAt: "2026-12-01T00:00:00Z", dueAt: "2026-12-20T00:00:00Z", note: null }] }), NOW);
    expect(res.assigned).toBe(true);
    expect(res.dueAt).toBe("2026-12-20T00:00:00Z");
    expect(res.blocking).toBe(false);
  });
});

describe("the Coaching Agreement, forms and setup checks", () => {
  const coaching = rule({ key: "coaching_agreement", source: "coaching_agreement", managedBy: "coaching_agreement", audiences: ["coaching_client"], enforcement: "gate" });
  it("follows the agreement's own state and reports its own gate", () => {
    const [r] = resolveRequirements([coaching], sources, subject({ inPerson: true, nextInPersonAt: "2026-12-04T17:00:00Z" }), NOW);
    expect(r.status).toBe("outstanding");
    expect(r.blocking).toBe(true);
    expect(r.legacyKey).toBe("coaching");
    // its exemption is its own; a generic one never applies to a managed rule
    const generic = { id: "e", ruleId: "coaching_agreement", kind: "not_applicable" as const, note: "x", setAt: "2026-10-01T00:00:00Z", documentId: null, versionNumber: null };
    expect(resolveRequirements([coaching], sources, subject({ exemptions: [generic] }), NOW)[0].status).toBe("outstanding");
    // admins and coaches are never asked to sign as a client; a client with no tier still is
    expect(resolveRequirements([coaching], sources, subject({ roles: ["client", "coach"] }), NOW)).toEqual([]);
    expect(resolveRequirements([coaching], sources, subject({ client: { ...subject().client!, tier: null } }), NOW)).toHaveLength(1);
    const sig = { id: "s1", version: "3.2", signedAt: "2026-11-30T00:00:00Z", typedName: "Marc", method: "typed" as const };
    expect(resolveRequirements([coaching], sources, subject({ coaching: { latestSignature: sig, exempt: null, resignRequestedAt: null, resignNote: null } }), NOW)[0].status).toBe("complete");
    expect(resolveRequirements([coaching], sources, subject({ coaching: { latestSignature: sig, exempt: null, resignRequestedAt: "2026-12-01T00:00:00Z", resignNote: null } }), NOW)[0].status).toBe("outstanding");
    expect(resolveRequirements([coaching], sources, subject({ coaching: { latestSignature: null, exempt: { kind: "offline_signed", note: null, setAt: null }, resignRequestedAt: null, resignNote: null } }), NOW)[0].status).toBe("exempt");
    // a member never signs it
    expect(resolveRequirements([coaching], sources, subject({ client: { ...subject().client!, tier: "self_serve" } }), NOW)).toEqual([]);
  });
  it("an inactive form is never asked; a live one is done once sent, again past its max age", () => {
    const screening = rule({ key: "health_screening", source: "native_form", formId: "form-screen", audiences: ["in_person"] });
    expect(resolveRequirements([screening], sources, subject({ inPerson: true }), NOW)[0].status).toBe("not_live");
    const live = rule({ key: "live", source: "native_form", formId: "form-live", options: { maxAgeDays: 365 } });
    expect(resolveRequirements([live], sources, subject({ forms: [{ id: "s", formId: "form-live", submittedAt: "2026-06-01T00:00:00Z", reviewedAt: null }] }), NOW)[0].status).toBe("complete");
    expect(resolveRequirements([live], sources, subject({ forms: [{ id: "s", formId: "form-live", submittedAt: "2025-06-01T00:00:00Z", reviewedAt: null }] }), NOW)[0].status).toBe("outstanding");
  });
  it("a screening with a flagged answer waits on the coach's review before it counts", () => {
    const screening = rule({ key: "screen", source: "native_form", formId: "form-live", audiences: ["in_person"], options: { flagWhen: { questionIds: ["q1", "q2"], equals: "Yes" } } });
    const sub = (answers: Record<string, string>, reviewedAt: string | null) => subject({ inPerson: true, forms: [{ id: "s", formId: "form-live", submittedAt: "2026-11-30T00:00:00Z", reviewedAt, answers }] });
    expect(resolveRequirements([screening], sources, sub({ q1: "No", q2: "No" }, null), NOW)[0].status).toBe("complete");
    const flagged = resolveRequirements([screening], sources, sub({ q1: "No", q2: "Yes" }, null), NOW)[0];
    expect(flagged.status).toBe("awaiting_review");
    expect(isDone(flagged)).toBe(false);
    expect(outstanding([flagged])).toEqual([]);
    expect(needsAction([flagged])).toHaveLength(1);
    expect(resolveRequirements([screening], sources, sub({ q2: "Yes" }, "2026-12-01T00:00:00Z"), NOW)[0].status).toBe("complete");
  });
  it("Goals & Setup only where it's part of their setup; meet setup and handling terms once per meet", () => {
    const goals = rule({ key: "goals_setup", source: "system", systemCheck: "goals_setup", audiences: ["coaching_client", "competition_handling"] });
    expect(resolveRequirements([goals], sources, subject({ client: { ...subject().client!, goalsComplete: false } }), NOW)[0].status).toBe("outstanding");
    expect(resolveRequirements([goals], sources, subject({ client: { ...subject().client!, goalsRequired: false } }), NOW)).toEqual([]);
    const terms = rule({ key: "handling_terms", source: "system", systemCheck: "handling_terms", audiences: ["competition_handling"] });
    const meets = [
      { id: "m1", name: "Westerns", date: "2027-02-08", intakeDone: true, termsDone: true, termsAcceptedAt: "2026-11-30T00:00:00Z" },
      { id: "m2", name: "Nationals", date: "2027-05-01", intakeDone: false, termsDone: false, termsAcceptedAt: null },
    ];
    const res = resolveRequirements([terms], sources, subject({ handlingMeets: meets }), NOW);
    expect(res.map((r) => [r.occurrence?.label, r.status])).toEqual([["Westerns", "complete"], ["Nationals", "outstanding"]]);
    expect(res[1].dueAt).toBe("2027-05-01");
    expect(res[0].recordKind).toBe("handling_terms");
  });
});

describe("exemptions lapse and team rules stay with the team", () => {
  it("an exemption given for an earlier version lapses once a later one asks everyone again", () => {
    const ex = { id: "e1", ruleId: "terms", kind: "not_applicable" as const, note: "x", setAt: "2026-09-01T00:00:00Z", documentId: null, versionNumber: 2 };
    expect(resolveRequirements([termsRule], sources, subject({ exemptions: [ex] }), NOW)[0].status).toBe("outstanding");
    expect(resolveRequirements([termsRule], sources, subject({ exemptions: [{ ...ex, versionNumber: 3 }] }), NOW)[0].status).toBe("exempt");
  });
  it("a coach's view of a client who is also on the team never includes team rules", () => {
    const team = rule({ key: "team", source: "legal_document", legalDocumentId: "doc-team", audiences: ["team"], excludes: ["owner"] });
    const dual = subject({ roles: ["client", "finance"] });
    expect(resolveRequirements([termsRule, team], sources, dual, NOW).map((r) => r.key).sort()).toEqual(["team", "terms"]);
    expect(resolveRequirements([termsRule, team], sources, dual, NOW, { scope: "client" }).map((r) => r.key)).toEqual(["terms"]);
  });
});

describe("re-acceptance floor", () => {
  const v = (versionNumber: number, requiresReacceptance: boolean, published = true) => ({
    versionNumber,
    requiresReacceptance,
    publishedAt: published ? "2026-06-14T00:00:00Z" : null,
  });
  it("is the newest published version at or below the current one that asked again", async () => {
    const { reacceptFloorOf } = await import("@/lib/requirements/engine");
    // production's Terms: v1, v2, v3 asked; v4, v5 never published; v6, v9 didn't ask
    const terms = [v(1, true), v(2, true), v(3, true), v(4, true, false), v(5, false, false), v(6, false), v(9, false)];
    expect(reacceptFloorOf(terms, 9)).toBe(3);
    // a never-published draft that asked doesn't raise the floor
    expect(reacceptFloorOf([v(1, true), v(2, true, false), v(3, false)], 3)).toBe(1);
    // versions above the current one don't count
    expect(reacceptFloorOf([v(1, true), v(4, true)], 3)).toBe(1);
    expect(reacceptFloorOf(terms, null)).toBe(null);
  });
});

describe("acceptance words and rule audiences", () => {
  it("records the same words the screen shows", async () => {
    const { acceptanceWords, CONSENT_KEY_RE } = await import("@/lib/legal-acceptance-words");
    expect(acceptanceWords("Terms of Service", "checkbox")).toBe("I have read and accept Terms of Service.");
    expect(acceptanceWords("JF Effect Team Agreement", "typed_name")).toBe("By typing my full legal name, I sign and accept JF Effect Team Agreement.");
    expect(CONSENT_KEY_RE.test("marketing_email")).toBe(true);
    expect(CONSENT_KEY_RE.test("Marketing Email")).toBe(false);
    expect(CONSENT_KEY_RE.test("x; drop table")).toBe(false);
  });
  it("never mixes team and client audiences in one requirement", async () => {
    const { audienceProblem } = await import("@/lib/requirements/requirements.server");
    expect(audienceProblem([], [])).toMatch(/who it's for/);
    expect(audienceProblem(["team_coach", "athlete"], [])).toMatch(/not both/);
    expect(audienceProblem(["team"], ["team"])).toMatch(/included and left out/);
    expect(audienceProblem(["team", "assigned"], ["owner"])).toBeNull();
    expect(audienceProblem(["in_person"], ["minor"])).toBeNull();
  });
});

// Entry policy tests use the same requirement records and run with the requirements CI suite.
import "./requirements-entry-policy.test";
