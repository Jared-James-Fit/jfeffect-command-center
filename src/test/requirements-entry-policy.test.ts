import { describe, it, expect } from "vitest";
import { accessibleEntryForms, dueEntryForms, isAgreementAccountAccess } from "@/lib/requirements/entry-policy";
import type { MyRequirement } from "@/lib/requirements/views";

const rule = { kind: "client", source: "native_form", live: true, enforcement: "gate", blocking: true, status: "outstanding", sourceId: "f" } as MyRequirement;
const form = { id: "f", kind: "native", recurrence: "none", active: true, archived: false };
describe("entry requirements", () => {
  it("only gates explicitly required available one-time native forms", () => {
    expect(accessibleEntryForms([rule], [form])).toEqual([rule]);
    for (const f of [{...form, active:false}, {...form, archived:true}, {...form, recurrence:"weekly"}, {...form, kind:"external"}]) expect(accessibleEntryForms([rule], [f])).toEqual([]);
    expect(accessibleEntryForms([rule], [])).toEqual([]);
  });
  it("never gates reminders, completed forms, team items or forms already sent for review", () => {
    for (const r of [{...rule, enforcement:"remind"}, {...rule, status:"complete"}, {...rule, status:"awaiting_review"}, {...rule, kind:"team"}, {...rule, blocking:false}]) expect(dueEntryForms([r as MyRequirement])).toEqual([]);
  });
  it("keeps self-service account management accessible, not the rest of the portal", () => {
    for (const path of ["/portal/account", "/portal/support", "/portal/plan", "/portal/membership", "/portal/purchases/123"]) expect(isAgreementAccountAccess(path)).toBe(true);
    for (const path of ["/portal", "/portal/workouts", "/portal/programs", "/portal/nutrition-targets"]) expect(isAgreementAccountAccess(path)).toBe(false);
  });
});
