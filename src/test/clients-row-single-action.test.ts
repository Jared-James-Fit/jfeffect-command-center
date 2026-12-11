import { describe, expect, it } from "vitest";
import fs from "node:fs";

describe("Clients list row: one consistent primary action", () => {
  const row = fs.readFileSync("src/components/clients/client-row.tsx", "utf8");

  it("always shows Open profile and a labelled View as; payment/review shortcuts live in the status badges", () => {
    expect(row).toContain(">Open profile</ClientNameLink>");
    expect(row).toContain("View as");
    expect(row).not.toContain("data-row-message");
    expect(row).toContain("data-row-workout");
    const menu = fs.readFileSync("src/components/clients/quick-actions.tsx", "utf8");
    const members = fs.readFileSync("src/components/members/members-directory.tsx", "utf8");
    expect(menu).toContain("data-menu-message");
    expect(menu.indexOf("{showMessage && <AccountMessageMenuItem")).toBeLessThan(menu.indexOf("Mark check-in reviewed"));
    expect(members).not.toContain("data-row-message");
    expect(members.indexOf("{canMessageAccount(r) && <AccountMessageMenuItem")).toBeGreaterThan(-1);
    expect(members.indexOf("{canMessageAccount(r) && <AccountMessageMenuItem")).toBeLessThan(members.indexOf("<MemberMenuItems r={r} onDetails={onDetails}"));
    expect(row).not.toContain("View Profile");
    expect(row).not.toContain("Set Up Payment");
    expect(row).not.toContain('"payment"');
    expect(row).not.toContain("primaryActionTarget");
  });
});
