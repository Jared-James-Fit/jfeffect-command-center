import { describe, expect, it } from "vitest";
import { hasCoachChat } from "@/lib/coach-chat-access";

describe("coach chat continuity", () => {
  const none = new Map<string, unknown>();
  it("keeps a self-serve (handling) athlete's existing chat", () => {
    const rebecca = { id: "r", service_tier: "self_serve" };
    expect(hasCoachChat(rebecca, new Map([["r", {}]]), none)).toBe(true);
    expect(hasCoachChat(rebecca, none, new Map([["r", {}]]))).toBe(true);
  });
  it("leaves a self-serve member with no history on Support / personal DMs", () => {
    expect(hasCoachChat({ id: "m", service_tier: "self_serve" }, none, none)).toBe(false);
  });
  it("coaching accounts always have one, whatever happens to the assignment", () => {
    expect(hasCoachChat({ id: "c", service_tier: "coaching" }, none, none)).toBe(true);
  });
});
