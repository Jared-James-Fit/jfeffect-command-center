import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {formPurpose,formDeliveryLabel,formDeliveryMatches} from "@/lib/form-library";
const read=(p:string)=>readFileSync(p,"utf8");
describe("Forms oversight",()=>{
  it("uses protected setup types and configured delivery, not titles or new assignments",()=>{
    expect(formPurpose({form_type:"setup_goals"})).toBe("core");
    expect(formPurpose({form_type:"setup_competition"})).toBe("service");
    expect(formPurpose({form_type:"check_in"})).toBe("other");
    expect(formDeliveryLabel({form_type:"setup_goals"})).toBe("Account setup");
    expect(formDeliveryLabel({recurrence:"weekly"})).toContain("weekly");
    expect(formDeliveryLabel({auto_assign_new_clients:true})).toContain("Auto-share");
    expect(formDeliveryLabel({visibility:"all_active_clients"})).toBe("Available to active clients");
    expect(formDeliveryMatches({recurrence:"none"},"automatic")).toBe(false);
    expect(formDeliveryMatches({recurrence:"weekly"},"automatic")).toBe(true);
    expect(formDeliveryMatches({form_type:"setup_goals"},"manual")).toBe(false);
  });
  it("reads canonical obligations from the one requirements engine, only after staff authorization, and never writes",()=>{
    // The older screens' adapter (Forms library counts, a client's Forms card, Cleo) is a thin
    // read over the requirements engine: who is asking first, then the people they may see.
    const adapter=read("src/lib/staff-form-requirements.server.ts");
    const fns=read("src/lib/staff-form-requirements.functions.ts");
    expect(adapter).toContain('await import("@/lib/requirements/requirements.server")');
    expect(adapter).toContain("whoIsAsking");
    expect(adapter).toContain("listPeople");
    expect(adapter.indexOf("whoIsAsking(context)")).toBeGreaterThan(-1);
    expect(adapter.indexOf('throw new Error("Forbidden")')).toBeGreaterThan(adapter.indexOf("whoIsAsking(context)"));
    expect(adapter.indexOf("listPeople(caller")).toBeGreaterThan(adapter.indexOf('throw new Error("Forbidden")'));
    expect(adapter+fns).not.toMatch(/\.insert\(|\.upsert\(|\.update\(|\.delete\(/);
    // What the obligations are is decided in one place.
    const load=read("src/lib/requirements/load.server.ts");
    expect(load).toContain("accountSetupRequirements");
    expect(load).toContain("isGoalsSetupComplete");
    expect(load).toContain("loadHandlingSetup");
    const engine=read("src/lib/requirements/engine.ts");
    expect(engine).toContain("memberAgreementSatisfied");
    expect(engine).toContain("resolveAgreementState");
    // A coach only ever sees their own clients.
    expect(read("src/lib/requirements/requirements.server.ts")).toContain("coached_client_ids");
    expect(read("src/lib/cleo-tools.server.ts")).toContain("readStaffFormRequirements");
    // The staff evidence read is pinned to the client's own login, after the staff check.
    expect(fns).toContain('eq("user_id",target.user_id)');
    expect(fns.indexOf("assertStaffReader(caller)")).toBeGreaterThan(-1);
    expect(fns.indexOf("assertStaffReader(caller)")).toBeLessThan(fns.indexOf("supabaseAdmin"));
  });
  it("keeps existing response viewers and profile form management",()=>{
    const library=read("src/route-pages/_authenticated/admin/native-forms.tsx");
    const profile=read("src/components/forms/client-forms-overview.tsx");
    expect(library).toContain("useFormLibraryStats");
    expect(library).toContain("RequirementCount");
    expect(read("src/components/forms/agreement-form-row.tsx")).toContain("Historical records");
    expect(profile).toContain("AccountFormRequirements");
    expect(profile).toContain("FormResponsesSheet");
    expect(profile).toContain("FormPickerSheet");
    expect(profile).toContain("Completed submissions");
  });
  it("a client's Forms card shows their requirements and account file from the requirements engine",()=>{
    const wrapper=read("src/components/forms/staff-form-requirements.tsx");
    const card=read("src/components/requirements/client-requirements-card.tsx");
    expect(wrapper).toContain("<ClientRequirementsCard clientId={clientId} onOpenSetup={onOpenSetup} />");
    expect(card).toContain('["requirement-people", user?.id, who.clientId]');
    expect(card).toContain("<PersonRequirements");
    expect(card).toContain("<AccountRecordsList");
    expect(card).toContain("listPersonAccountRecords");
    expect(card).toContain('new Set(["setup_goals", "setup_competition", "handling_terms"])');
    expect(card).toContain("No login yet: agreements apply once they sign in.");
    expect(card).toContain("Agreements and requirements");
  });
});
