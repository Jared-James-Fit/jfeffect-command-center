import { describe, expect, it } from "vitest";
import fs from "node:fs";

describe("Clients list row: one consistent primary action", () => {
  const row = fs.readFileSync("src/components/clients/client-row.tsx", "utf8");

  it("always shows Open profile and a labelled View as; payment/review shortcuts live in the status badges", () => {
    expect(row).toContain(">Open profile</ClientNameLink>");
    expect(row).toContain("View as");
    expect(row).toContain("data-row-message");
    expect(row).toContain("hideMessage={canMessage}");
    expect(row).not.toContain("View Profile");
    expect(row).not.toContain("Set Up Payment");
    expect(row).not.toContain('"payment"');
    expect(row).not.toContain("primaryActionTarget");
  });
});
