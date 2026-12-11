import { describe, expect, it, vi } from "vitest";
import { memberPortalDestination } from "@/lib/member-portal-route";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

const base = {
  member: { status: "Active", subscription_status: "Free", stripe_subscription_id: null },
  hasHandling: false,
  hasHandlingAccess: false,
  scopeReady: true,
};

describe("member and preview portal destinations", () => {
  it.each(["/portal", "/portal/", "/portal/workouts", "/portal/community"])("requires actual core membership access at %s", (pathname) => {
    expect(memberPortalDestination({ ...base, pathname, lapsed: true })).toBe("billing");
    expect(memberPortalDestination({ ...base, pathname, lapsed: false })).toBe("show");
  });
  it("keeps the active Free inbox open without the core grant", () => {
    expect(memberPortalDestination({ ...base, pathname: "/portal/messages", lapsed: true, scopeReady: false })).toBe("show");
  });
  it("sends a self-serve member away from coaching screens even with the core grant", () => {
    expect(memberPortalDestination({ ...base, pathname: "/portal/check-ins", lapsed: false })).toBe("home");
  });
  it("waits on the handling read only where it can change the answer", () => {
    for (const pathname of ["/portal", "/portal/competition", "/portal/goals-setup"]) {
      expect(memberPortalDestination({ ...base, pathname, lapsed: true, scopeReady: false })).toBe("scope");
      expect(memberPortalDestination({ ...base, pathname, lapsed: true, hasHandling: true })).toBe("show");
    }
    expect(memberPortalDestination({ ...base, pathname: "/portal/workouts", lapsed: true, scopeReady: false })).toBe("billing");
    expect(memberPortalDestination({ ...base, pathname: "/portal/membership", lapsed: true, scopeReady: false })).toBe("show");
  });
  it("keeps a disabled account out of the handling inbox", () => {
    expect(memberPortalDestination({
      ...base, pathname: "/portal/messages", member: { ...base.member, manual_access_disabled: true },
      lapsed: true, hasHandling: true, hasHandlingAccess: true,
    })).toBe("billing");
  });
});
