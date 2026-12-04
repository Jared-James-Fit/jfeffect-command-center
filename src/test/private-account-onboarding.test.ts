import { describe, expect, it } from "vitest";
import { accessContact, onboardingSummary } from "@/lib/account-onboarding";
import { shouldPersistQueryKey } from "@/lib/query-persister";

describe("prepared account access", () => {
  it("uses one valid delivery channel and always requires team email", () => {
    expect(accessContact("client", "", "204 555-0142")).toBe("sms");
    expect(accessContact("member", "athlete@example.com", "204 555-0142")).toBe("email");
    expect(accessContact("coach", "", "204 555-0142")).toBeNull();
    expect(accessContact("staff", "invalid", "204 555-0142")).toBeNull();
    expect(accessContact("member", "invalid", "0142")).toBeNull();
  });

  it("derives the next action from activation, invitation and contact", () => {
    const base = { kind: "client", active: false, pending: false } as const;
    expect(onboardingSummary(base)).toEqual({ status: "Not invited", action: "Set up access" });
    expect(onboardingSummary({ ...base, email: "athlete@example.com" })).toEqual({
      status: "Not invited",
      action: "Send invitation",
    });
    expect(onboardingSummary({ ...base, pending: true, phone: "204 555-0142" })).toEqual({
      status: "Invite pending",
      action: "Resend invitation",
    });
    expect(onboardingSummary({ ...base, active: true, pending: true })).toEqual({
      status: "Active",
      action: "Manage account",
    });
  });

  it("keeps invitation credentials and status out of the persistent cache", () => {
    expect(shouldPersistQueryKey(["account-invitation", "token"])).toBe(false);
    expect(shouldPersistQueryKey(["account-onboarding", "client", "id"])).toBe(false);
  });
});
