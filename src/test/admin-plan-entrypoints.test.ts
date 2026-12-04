import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("admin plan management entry points", () => {
  it("shows one expanded plan card before the payment history and app membership", () => {
    const profile = read("src/route-pages/_authenticated/admin/clients.$id.tsx");
    const billing = profile.slice(profile.indexOf('<TabsContent value="purchases"'), profile.indexOf('<TabsContent value="files"'));
    expect(billing.indexOf("<ClientPlanCard")).toBeGreaterThan(-1);
    expect(billing.indexOf("<ClientPlanCard")).toBeLessThan(billing.indexOf("<ClientBillingPanel"));
    expect(billing.indexOf("<ClientPlanCard")).toBeLessThan(billing.indexOf("<MembershipWorkspaceSection"));
    expect(read("src/components/admin/client-billing-panel.tsx")).not.toContain("<ClientPlanCard");
    const card = read("src/components/plans/client-plan-card.tsx");
    expect(card).toContain("const [open, setOpen] = useState(true)");
    expect(card).toContain("v.canChange && v.canSchedule");
    expect(card).toContain("<ScheduledPlanActions view={v}");
  });
  it("offers a direct billing shortcut in both admin menus without adding row buttons", () => {
    const profile = read("src/route-pages/_authenticated/admin/clients.$id.tsx");
    expect(profile).toContain('onSelect={() => setTab("purchases")} data-header-manage-plan');
    expect(read("src/components/clients/client-row.tsx")).toContain("showBilling={isAdmin && !viewOnly}");
    const menu = read("src/components/clients/quick-actions.tsx");
    expect(menu).toContain("showBilling &&");
    expect(menu).toContain('clientId={r.id} tab="billing"');
  });
});
