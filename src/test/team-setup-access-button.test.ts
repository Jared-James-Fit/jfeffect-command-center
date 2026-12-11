import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { onboardingSummary } from "@/lib/account-onboarding";

// The owner found a coach created without a login (Not invited) with no way in from the
// team list: View as needs the coach's own login, so the next step sits where it will be.
describe("a coach not yet in shows the next step where View as will be", () => {
  const dir = readFileSync("src/components/account/team-directory.tsx", "utf8");

  it("the row shows the access action for a coach without an active login, opening their profile", () => {
    expect(dir).toMatch(/canManage && !canViewCoach && !pending && coachAccess && coachAccess\.status !== "Active" && coach && \(/);
    expect(dir).toContain("onClick={() => openCoach(coach.id)} data-team-setup-access");
    expect(dir).toContain("{coachAccess.action}");
  });

  it("the action says what to do: set up access without a contact, else send or resend", () => {
    expect(onboardingSummary({ kind: "coach", email: null, active: false, pending: false }).action).toBe("Set up access");
    expect(onboardingSummary({ kind: "coach", email: "coach@example.com", active: false, pending: false }).action).toBe("Send invitation");
    expect(onboardingSummary({ kind: "coach", email: "coach@example.com", active: false, pending: true }).action).toBe("Resend invitation");
  });
});
