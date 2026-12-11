import { describe, expect, it, vi } from "vitest";
import { hasCoachChat } from "@/lib/coach-chat-access";
import { isLapsedMemberPath } from "@/lib/service-tier";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

describe("coach chat continuity", () => {
  const none = new Map<string, unknown>();
  it("keeps a self-serve (handling) athlete's existing chat", () => {
    const athlete = { id: "r", service_tier: "self_serve" };
    expect(hasCoachChat(athlete, new Map([["r", {}]]), none)).toBe(true);
    expect(hasCoachChat(athlete, none, new Map([["r", {}]]))).toBe(true);
  });
  it("leaves a self-serve member with no history on Support / personal DMs", () => {
    expect(hasCoachChat({ id: "m", service_tier: "self_serve" }, none, none)).toBe(false);
  });
  it("coaching accounts always have one, whatever happens to the assignment", () => {
    expect(hasCoachChat({ id: "c", service_tier: "coaching" }, none, none)).toBe(true);
  });
});

describe("Messages without an app membership grant", () => {
  const free = { status: "Active", subscription_status: "Free", stripe_subscription_id: null };

  it("lets an active Free account open its inbox and keeps other app paths gated", () => {
    expect(isLapsedMemberPath("/portal/messages", free)).toBe(true);
    expect(isLapsedMemberPath("/portal/messages/", free)).toBe(true);
    expect(isLapsedMemberPath("/portal/workouts", free)).toBe(false);
    expect(isLapsedMemberPath("/portal/membership", free)).toBe(true);
  });

  it("honors active handling independently of membership on the Messages route", () => {
    const expired = { ...free, status: "Expired", subscription_status: "Cancelled", stripe_subscription_id: "sub_paid" };
    expect(isLapsedMemberPath("/portal/messages", expired, true)).toBe(true);
    expect(isLapsedMemberPath("/portal/messages/", expired, true)).toBe(true);
    expect(isLapsedMemberPath("/portal/messages", expired, false)).toBe(false);
    expect(isLapsedMemberPath("/portal/messages-archive", expired, true)).toBe(false);
    expect(isLapsedMemberPath("/portal/workouts", expired, true)).toBe(false);
    expect(isLapsedMemberPath("/portal/messages", { ...expired, manual_access_disabled: true }, true)).toBe(false);
  });

  it.each([
    null,
    { ...free, manual_access_disabled: true },
    { ...free, status: "Expired" },
    { ...free, access_end_date: "2000-01-01" },
    { ...free, subscription_status: "Hold Plan" },
    { ...free, subscription_status: "Active", stripe_subscription_id: "sub_paid" },
  ])("preserves the membership restriction for %j", (member) => {
    expect(isLapsedMemberPath("/portal/messages", member)).toBe(false);
  });
});
