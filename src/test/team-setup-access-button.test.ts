import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { onboardingSummary, setupBehindPreview } from "@/lib/account-onboarding";

// The owner found a coach created without a login (Not invited) with no way in from the
// team list. Now View as opens on a preview login, and the next step sits beside it.
describe("a coach not yet in: View as now, setup beside it", () => {
  const dir = readFileSync("src/components/account/team-directory.tsx", "utf8");

  it("View as shows for an Active coach with or without a login of their own", () => {
    expect(dir).toContain('const canViewCoach = canViewRoster && !roles.some(r=>r==="admin"||r==="finance"||r==="media_manager");');
    expect(dir).toContain("onClick={() => void viewCoach(coach.id, !coach.user_id)}");
  });

  it("the row also offers the access action for a coach not yet in, opening their profile", () => {
    expect(dir).toMatch(/canManage && !pending && coachAccess && coachAccess\.status !== "Active" && coach && \(/);
    expect(dir).toContain("onClick={() => openCoach(coach.id)} data-team-setup-access");
    expect(dir).toContain("{coachAccess.action}");
  });

  it("a preview login reads as the setup it stands in front of", () => {
    expect(dir).toContain("const m = previewing ? undefined : member;");
    expect(setupBehindPreview({ testLogin: { userId: "u", email: "e", recipientEmail: null, preview: true, restore: { key: "k" } } }))
      .toEqual({ key: "k" });
    const test = { testLogin: { userId: "u", email: "e", recipientEmail: null } };
    expect(setupBehindPreview(test)).toBe(test);
    expect(setupBehindPreview(null)).toBeNull();
  });

  it("the action says what to do: set up access without a contact, else send or resend", () => {
    expect(onboardingSummary({ kind: "coach", email: null, active: false, pending: false }).action).toBe("Set up access");
    expect(onboardingSummary({ kind: "coach", email: "coach@example.com", active: false, pending: false }).action).toBe("Send invitation");
    expect(onboardingSummary({ kind: "coach", email: "coach@example.com", active: false, pending: true }).action).toBe("Resend invitation");
  });
});
