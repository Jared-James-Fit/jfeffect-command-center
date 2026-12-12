import { describe, expect, it } from "vitest";
import {
  directoryPlacement,
  initialTarget,
  labelSettingsToSave,
  normalizeTarget,
  persistedMismatch,
  summarizeChange,
  toggleLabel,
  type ManageAccountState,
} from "@/lib/accounts/manage-account";
import { memberSafePreferences } from "@/lib/client-service-organization";

const SHAINA = "f2296d34-b6ee-4ae7-af1f-708e909ae0fb";
const JARRETT = "6d659a0b-b1a2-454d-bcfc-2674bdcd4dce";
const COMPLETE = "4439bf65-0060-4e1f-b00c-1c8604cfabe0";
const NUTRITION = "a6155d8b-2d4c-4576-8294-fb2c1d7bc6f9";

function state(over: Partial<ManageAccountState> = {}): ManageAccountState {
  return {
    clientId: "280366ce-af2b-4f64-a638-ea6deee13705",
    name: "Ariana Willison",
    tier: "self_serve",
    status: "Active",
    memberType: "program_only",
    hasLogin: true,
    inactive: false,
    coachId: null,
    packageId: null,
    enrollmentId: null,
    overrideId: null,
    access: "standard",
    accessNote: null,
    labels: { revision: null, settings: { overrides: {}, primary: null }, detected: [] },
    billing: { label: "No billing on file", liveCharges: [], endingCharges: [], owedCents: 0, upcomingSessions: 0 },
    coaches: [
      { id: SHAINA, name: "Shaina Sagar" },
      { id: JARRETT, name: "Jarrett Simard" },
    ],
    packages: [
      { id: NUTRITION, slug: "nutrition", name: "Nutrition Coaching", priceCents: 9900, includedCalls: 0 },
      { id: COMPLETE, slug: "complete", name: "Complete Online Coaching", priceCents: 13000, includedCalls: 0 },
    ],
    ...over,
  };
}

describe("Manage account: Ariana's case (member with a coach label)", () => {
  // what was stored on Dec 11 2026: self-serve, Shaina written straight onto the row,
  // "Online Coaching" and "Personal Training" ticked as directory labels
  const ariana = state({
    coachId: SHAINA,
    labels: {
      revision: "11111111-1111-8111-8111-111111111111",
      settings: { overrides: { online: true, personal_training: true }, primary: null },
      detected: [],
    },
  });

  it("reads as a member in Members, with no coach shown", () => {
    expect(directoryPlacement(ariana, ariana.tier, null)).toBe("Members");
    expect(initialTarget(ariana).coachId).toBeNull();
  });

  it("moving her to coaching under Shaina is one reviewed change, billing untouched", () => {
    const sum = summarizeChange(ariana, { ...initialTarget(ariana), tier: "coaching", coachId: SHAINA });
    expect(sum.changed).toBe(true);
    expect(sum.rows).toEqual(
      expect.arrayContaining([
        { label: "Account", from: "Member · Program Only", to: "Coaching client" },
        { label: "Coach", from: "Shaina Sagar (label only, not coaching)", to: "Shaina Sagar" },
        { label: "Directory", from: "Members", to: "Shaina's clients" },
      ]),
    );
    expect(sum.gained).toContain("Coach chat");
    expect(sum.warnings).toEqual([]);
  });

  it("keeps her Personal Training label and drops the stale Online one", () => {
    const t = { ...initialTarget(ariana), tier: "coaching" as const, coachId: SHAINA };
    expect(t.labels).toEqual({ personal_training: true });
    expect(labelSettingsToSave(ariana, t)).toEqual({ overrides: { personal_training: true }, primary: null });
  });

  it("a member's hand-set Online Coaching label is ignored in the directory", () => {
    expect(memberSafePreferences("self_serve", ariana.labels.settings).overrides).toEqual({ personal_training: true });
    expect(memberSafePreferences("coaching", ariana.labels.settings)).toBe(ariana.labels.settings);
  });
});

describe("Manage account: moves", () => {
  it("coaching → member clears coach, package and comp access, and warns about live billing", () => {
    const s = state({
      tier: "coaching",
      coachId: JARRETT,
      packageId: COMPLETE,
      enrollmentId: "e1",
      access: "complimentary",
      overrideId: "o1",
      billing: { label: "Current", liveCharges: [{ name: "Complete Online Coaching", nextCharge: null }], endingCharges: [], owedCents: 0, upcomingSessions: 2 },
    });
    const t = normalizeTarget({ ...initialTarget(s), tier: "self_serve" });
    expect(t).toMatchObject({ coachId: null, packageId: null, access: "standard" });
    const sum = summarizeChange(s, t);
    expect(sum.rows.map((r) => r.label)).toEqual(["Account", "Coach", "Directory", "Package", "Access"]);
    expect(sum.lost).toContain("Check-ins");
    expect(sum.warnings.join(" ")).toMatch(/keeps charging/);
    expect(sum.notes.join(" ")).toMatch(/2 booked sessions stay booked/);
  });

  it("coach to coach transfer says who loses and who gets access", () => {
    const s = state({ tier: "coaching", coachId: JARRETT });
    const sum = summarizeChange(s, { ...initialTarget(s), coachId: SHAINA });
    expect(sum.rows).toEqual([
      { label: "Coach", from: "Jarrett Simard", to: "Shaina Sagar" },
      { label: "Directory", from: "Jarrett's clients", to: "Shaina's clients" },
    ]);
    expect(sum.notes.join(" ")).toMatch(/Jarrett loses access; Shaina gets their full history/);
  });

  it("unassigned coaching client is allowed and flagged", () => {
    const s = state({ tier: "coaching", coachId: JARRETT });
    const sum = summarizeChange(s, { ...initialTarget(s), coachId: null });
    expect(sum.rows).toContainEqual({ label: "Directory", from: "Jarrett's clients", to: "Clients · Unassigned" });
    expect(sum.warnings.join(" ")).toMatch(/only admins/);
  });

  it("package change lists what's gained and lost; a live subscription keeps its price", () => {
    const s = state({ tier: "coaching", coachId: SHAINA, packageId: COMPLETE, enrollmentId: "e1", billing: { label: "Current", liveCharges: [{ name: "Complete Online Coaching", nextCharge: null }], endingCharges: [], owedCents: 0, upcomingSessions: 0 } });
    const sum = summarizeChange(s, { ...initialTarget(s), packageId: NUTRITION });
    expect(sum.rows).toContainEqual({ label: "Package", from: "Complete Online Coaching", to: "Nutrition Coaching" });
    expect(sum.lost).toContain("Check-ins");
    expect(sum.warnings.join(" ")).toMatch(/keeps its current price/);
  });

  it("complimentary or paid outside: access only, nothing about billing changes", () => {
    const s = state({ tier: "coaching", coachId: SHAINA });
    const comp = summarizeChange(s, { ...initialTarget(s), access: "complimentary" });
    expect(comp.rows).toEqual([{ label: "Access", from: "Follows billing", to: "Complimentary (nothing billed)" }]);
    const ext = summarizeChange(s, { ...initialTarget(s), access: "external" });
    expect(ext.rows[0].to).toBe("Paid outside JF Effect");
  });

  it("no edits means nothing to confirm", () => {
    const s = state({ tier: "coaching", coachId: SHAINA });
    expect(summarizeChange(s, initialTarget(s)).changed).toBe(false);
  });

  it("a label toggled back to what the records show goes back to automatic", () => {
    const s = state({ labels: { revision: null, settings: { overrides: {}, primary: null }, detected: ["personal_training"] } });
    const off = toggleLabel(s, {}, "personal_training", false);
    expect(off).toEqual({ personal_training: false });
    expect(toggleLabel(s, off, "personal_training", true)).toEqual({});
  });

  it("persisted check compares what was asked with what's stored", () => {
    const asked = { ...initialTarget(state()), tier: "coaching" as const, coachId: SHAINA };
    expect(persistedMismatch(state({ tier: "coaching", coachId: SHAINA }), asked)).toBeNull();
    expect(persistedMismatch(state({ tier: "self_serve", coachId: SHAINA }), asked)).toBe("account type");
    expect(persistedMismatch(state({ tier: "coaching", coachId: JARRETT }), asked)).toBe("coach");
  });
});
