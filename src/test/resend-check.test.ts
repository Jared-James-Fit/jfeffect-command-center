import { describe, expect, it } from "vitest";
import { checkResend, sendResendTest } from "@/lib/email/resend-check.server";

describe("Resend check", () => {
  it("counts what Resend sent from support@jfeffect.com, and its delivery events", async () => {
    const fetchImpl = (async () =>
      Response.json({
        data: [
          { from: "JF Effect Coaching <support@jfeffect.com>", created_at: "2026-12-10 15:35:00", last_event: "delivered" },
          { from: "support@jfeffect.com", created_at: "2026-12-10 11:03:00", last_event: "delivered" },
          { from: "Someone <noreply@elsewhere.com>", created_at: "2026-12-09 10:00:00", last_event: "bounced" },
        ],
      })) as typeof fetch;
    expect(await checkResend("re_key", fetchImpl)).toEqual({
      keySet: true, listed: 3, fromSupport: 2, fromOther: 1,
      events: { delivered: 2, bounced: 1 }, newest: "2026-12-10 15:35:00", oldest: "2026-12-09 10:00:00",
    });
  });

  it("says so when there's no key or Resend refuses", async () => {
    expect(await checkResend(undefined)).toMatchObject({ keySet: false, error: expect.stringContaining("not set") });
    const refused = (async () => new Response('{"name":"restricted_api_key"}', { status: 401 })) as typeof fetch;
    expect(await checkResend("re_key", refused)).toMatchObject({ keySet: true, error: expect.stringContaining("401") });
  });

  it("sends one test email through Resend, support@ to support@, once per run", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
      return Response.json({ id: "email_123" });
    }) as typeof fetch;
    expect(await sendResendTest("re_key", "42", fetchImpl)).toEqual({ sent: true, id: "email_123", from: "JF Effect <support@jfeffect.com>", to: "support@jfeffect.com" });
    expect(calls[0].url).toBe("https://api.resend.com/emails");
    expect(calls[0].body).toMatchObject({ from: "JF Effect <support@jfeffect.com>", to: ["support@jfeffect.com"] });
    expect(calls[0].headers["Idempotency-Key"]).toBe("email-check-42");
    expect(await sendResendTest(undefined, "42")).toMatchObject({ sent: false, error: expect.stringContaining("not set") });
  });
});
