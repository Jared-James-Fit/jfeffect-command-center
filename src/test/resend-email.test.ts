import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  RESEND_API,
  ResendError,
  resendBody,
  resendFrom,
  sendResendEmail,
} from "@/lib/email/resend.server";

const base = {
  to: "client@example.com",
  from: "JF Effect Coaching <noreply@jfeffect.com>",
  reply_to: "coaching@jfeffect.com",
  subject: "Welcome",
  html: "<p>Hi</p>",
  text: "Hi",
  purpose: "transactional",
  label: "membership-approved",
  idempotency_key: "membership-approved:abc",
  message_id: "m-1",
};

describe("Resend email sender", () => {
  it("sends from support@jfeffect.com and keeps the department's display name", () => {
    expect(resendFrom("JF Effect Coaching <noreply@jfeffect.com>")).toBe(
      "JF Effect Coaching <support@jfeffect.com>",
    );
    expect(resendFrom('"JF Effect" <noreply@jfeffect.com>')).toBe(
      "JF Effect <support@jfeffect.com>",
    );
    expect(resendFrom("noreply@jfeffect.com")).toBe("support@jfeffect.com");
  });

  it("keeps Reply-To, tags the template and adds one-click unsubscribe only with a token", () => {
    const plain = resendBody(base);
    expect(plain).toMatchObject({
      to: ["client@example.com"],
      reply_to: "coaching@jfeffect.com",
      subject: "Welcome",
    });
    expect(plain.headers).toBeUndefined();
    expect(plain.tags).toEqual([
      { name: "purpose", value: "transactional" },
      { name: "template", value: "membership-approved" },
    ]);
    const withToken = resendBody({ ...base, unsubscribe_token: "t 1" });
    expect(withToken.headers).toEqual({
      "List-Unsubscribe": "<https://jfeffect.com/email/unsubscribe?token=t%201>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });

  it("posts with the idempotency key so a retried batch never sends twice", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ id: "re_1" }), { status: 200 }),
    );
    await expect(
      sendResendEmail(base, { apiKey: "k", fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).resolves.toEqual({ id: "re_1" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(RESEND_API);
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe(
      "membership-approved:abc",
    );
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer k");
  });

  it("reports 429 with Retry-After and 403 in the shape the queue worker reads", async () => {
    const limited = vi.fn(
      async () => new Response("slow down", { status: 429, headers: { "retry-after": "30" } }),
    );
    const err = await sendResendEmail(base, {
      apiKey: "k",
      fetchImpl: limited as unknown as typeof fetch,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(ResendError);
    expect(err).toMatchObject({ status: 429, retryAfterSeconds: 30 });
    const forbidden = vi.fn(async () => new Response("domain not verified", { status: 403 }));
    await expect(
      sendResendEmail(base, { apiKey: "k", fetchImpl: forbidden as unknown as typeof fetch }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("the queue worker uses Resend when RESEND_API_KEY is set and Lovable otherwise", () => {
    const worker = readFileSync("src/routes/lovable/email/queue/process.ts", "utf8");
    expect(worker).toContain("const resendKey = process.env.RESEND_API_KEY");
    expect(worker).toContain("if (resendKey) {");
    expect(worker).toContain("} else await sendLovableEmail(");
  });
});
