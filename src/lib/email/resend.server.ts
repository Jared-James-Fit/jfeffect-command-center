/**
 * App email through the founder's Resend account (jfeffect.com, verified 2026-11-23),
 * replacing Lovable Emails (docs/migration/phase-2-plan.md). The queue worker
 * (/lovable/email/queue/process) sends every queued message here once
 * RESEND_API_KEY is set; until then it keeps using Lovable.
 *
 * Errors carry `status` and `retryAfterSeconds`, the shape the queue worker's
 * rate-limit and forbidden checks already read.
 */

export const RESEND_API = "https://api.resend.com/emails";

/** The address every app email is sent from on Resend. Display names and Reply-To stay per department. */
export const RESEND_FROM_ADDRESS = "support@jfeffect.com";

/** One-click unsubscribe (RFC 8058); src/routes/email/unsubscribe.ts answers GET and POST. */
export const UNSUBSCRIBE_URL = "https://jfeffect.com/email/unsubscribe";

export type QueuedEmail = {
  to: string;
  from: string;
  reply_to?: string;
  subject: string;
  html?: string;
  text?: string;
  purpose?: string;
  label?: string;
  idempotency_key?: string;
  unsubscribe_token?: string;
  message_id?: string;
};

export class ResendError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterSeconds: number | null,
  ) {
    super(message);
    this.name = "ResendError";
  }
}

/** `JF Effect Coaching <noreply@jfeffect.com>` → `JF Effect Coaching <support@jfeffect.com>`. */
export function resendFrom(from: string): string {
  const name = /^\s*"?([^"<]*?)"?\s*<[^>]+>\s*$/.exec(from)?.[1]?.trim();
  return name ? `${name} <${RESEND_FROM_ADDRESS}>` : RESEND_FROM_ADDRESS;
}

/** The request body Resend's send endpoint takes. */
export function resendBody(email: QueuedEmail): Record<string, unknown> {
  const headers: Record<string, string> = {};
  if (email.unsubscribe_token) {
    headers["List-Unsubscribe"] =
      `<${UNSUBSCRIBE_URL}?token=${encodeURIComponent(email.unsubscribe_token)}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  const tag = (v: string | undefined) => (v ?? "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 256);
  const tags = [
    email.purpose ? { name: "purpose", value: tag(email.purpose) } : null,
    email.label ? { name: "template", value: tag(email.label) } : null,
  ].filter(Boolean);
  return {
    from: resendFrom(email.from),
    to: [email.to],
    subject: email.subject,
    ...(email.html ? { html: email.html } : {}),
    ...(email.text ? { text: email.text } : {}),
    ...(email.reply_to ? { reply_to: email.reply_to } : {}),
    ...(Object.keys(headers).length ? { headers } : {}),
    ...(tags.length ? { tags } : {}),
  };
}

/** Sends one queued email. Resend drops a repeat of the same idempotency key, so a retried batch never sends twice. */
export async function sendResendEmail(
  email: QueuedEmail,
  opts: { apiKey: string; fetchImpl?: typeof fetch },
): Promise<{ id: string | null }> {
  const key = email.idempotency_key || email.message_id;
  const res = await (opts.fetchImpl ?? fetch)(RESEND_API, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${opts.apiKey}`,
      "Content-Type": "application/json",
      ...(key ? { "Idempotency-Key": key.slice(0, 256) } : {}),
    },
    body: JSON.stringify(resendBody(email)),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 500);
    const retry = Number(res.headers.get("retry-after"));
    throw new ResendError(
      `Resend ${res.status}: ${text}`,
      res.status,
      Number.isFinite(retry) && retry > 0 ? retry : null,
    );
  }
  const j = (await res.json().catch(() => ({}))) as { id?: string };
  return { id: j.id ?? null };
}

/**
 * A plain-text email straight to Resend: admin alerts, sender tests and the
 * like. RESEND_API_KEY is the account's own key, so it never goes to
 * Lovable's connector gateway. From keeps the display name; the address is
 * the verified support@.
 */
export async function sendResendText(
  msg: {
    to: string;
    from: string;
    subject: string;
    text: string;
    replyTo?: string | null;
    idempotencyKey?: string | null;
  },
  opts: { apiKey: string; fetchImpl?: typeof fetch },
): Promise<{ id: string | null }> {
  const res = await (opts.fetchImpl ?? fetch)(RESEND_API, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${opts.apiKey}`,
      "Content-Type": "application/json",
      ...(msg.idempotencyKey ? { "Idempotency-Key": msg.idempotencyKey.slice(0, 256) } : {}),
    },
    body: JSON.stringify({
      from: resendFrom(msg.from),
      to: [msg.to],
      ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
      subject: msg.subject,
      text: msg.text,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 300);
    throw new ResendError(`Resend ${res.status}: ${text}`, res.status, null);
  }
  const j = (await res.json().catch(() => ({}))) as { id?: string };
  return { id: j.id ?? null };
}
