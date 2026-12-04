import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const source = readFileSync("src/components/messages/messenger-checkin-card.tsx", "utf8");
const wizard = source.slice(source.indexOf("function CheckinWizard"), source.indexOf("function choiceClass"));

describe("Messenger Your Week sheet", () => {
  it("uses an accessible shared sheet with swipe dismissal", () => {
    expect(wizard).toContain("swipeToClose");
    expect(wizard).toContain("<SheetTitle>");
    expect(wizard).toContain("<SheetDescription>");
    expect(wizard).toContain("Week complete");
  });

  it("has one primary check-in action and lets the client bypass the recap", () => {
    expect(wizard.match(/Send to coach/g)).toHaveLength(1);
    expect(wizard).toContain("core.map(render)");
    expect(source).toContain("Go straight to check-in");
  });
});
