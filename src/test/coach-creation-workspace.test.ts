import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const coaches = readFileSync("src/route-pages/_authenticated/admin/coaches.index.tsx", "utf8");
const form = readFileSync("src/components/account/add-team-account-dialog.tsx", "utf8");
const staff = readFileSync("src/route-pages/_authenticated/admin/staff.tsx", "utf8");
const team = readFileSync("src/routes/_authenticated/admin/team.tsx", "utf8");

describe("coach creation in the Team workspace", () => {
  it("renders the same existing creation dialog in the embedded People tab", () => {
    expect(coaches).toContain('{embedded && <div className="flex justify-end">{addCoachAction}</div>}');
    expect(coaches).toContain('<AddTeamAccountDialog kind="coach"');
    expect(form).toContain('useState(false)');
    expect(form).toContain('const create = useServerFn(prepareAccount)');
    expect(form).toContain('await sendInvitation({ kind, id: result.id }, sendNow)');
    expect(form).toContain('void openAccount(result)');
  });
  it("opens the coach dialog directly from the staff dialog and consumes the intent", () => {
    expect(staff).toContain('search: { tab: "people", addCoach: true }');
    expect(team).toContain('raw.addCoach === true');
    expect(team).toContain('openAddCoach={addCoach} onAddCoachHandled={clearAddCoach}');
    expect(coaches).toContain('if (role === "admin" && openAddCoach)');
    expect(coaches).toContain('onAddCoachHandled?.()');
    expect(team).toContain('search: { tab: "people" }, replace: true');
  });
});
