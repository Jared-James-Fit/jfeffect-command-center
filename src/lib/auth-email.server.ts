/**
 * Supabase Auth "Send Email" hook, for when the database runs on our own
 * Supabase project instead of Lovable Cloud.
 *
 * On Lovable Cloud, sign-in emails (sign-up, invite, recovery, email change,
 * reauthentication) reach us through Lovable Email's signed webhook
 * (/lovable/email/auth/webhook). On our own project, Supabase Auth calls this
 * hook instead, signed with Standard Webhooks. Both render the same templates
 * and queue onto the same `auth_emails` queue, so the emails look identical
 * and go out through the same sender (Resend).
 *
 * The Lovable route is left untouched until the backend move; it is deleted
 * after cutover.
 */

import type { ComponentType } from "react";
import { emailEnvelope } from "@/lib/email-identity";
import { scannerSafeAuthLink } from "@/lib/scanner-safe-auth-link";

const SITE_NAME = "JF Effect";
const SITE_URL = "https://jfeffect.com";
/** Standard Webhooks' default tolerance either side of now. */
const TOLERANCE_SECONDS = 5 * 60;

export const AUTH_EMAIL_SUBJECTS: Record<string, string> = {
  signup: "Confirm your email",
  invite: "You've been invited",
  magiclink: "Your login link",
  recovery: "Reset Your JF Effect Password",
  email_change: "Confirm your new email",
  reauthentication: "Your verification code",
};

async function loadTemplate(emailType: string) {
  switch (emailType) {
    case "signup":
      return (await import("@/lib/email-templates/signup")).SignupEmail;
    case "invite":
      return (await import("@/lib/email-templates/invite")).InviteEmail;
    case "magiclink":
      return (await import("@/lib/email-templates/magic-link")).MagicLinkEmail;
    case "recovery":
      return (await import("@/lib/email-templates/recovery")).RecoveryEmail;
    case "email_change":
      return (await import("@/lib/email-templates/email-change")).EmailChangeEmail;
    case "reauthentication":
      return (await import("@/lib/email-templates/reauthentication")).ReauthenticationEmail;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Standard Webhooks signature (https://www.standardwebhooks.com/)
// ---------------------------------------------------------------------------

export type SignatureResult = "ok" | "bad_secret" | "missing_headers" | "stale" | "bad_signature";

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> | null {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes: ArrayBuffer): string {
  let bin = "";
  for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b);
  return btoa(bin);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Supabase shows the hook secret as `v1,whsec_<base64>`. */
export function hookSecretBytes(secret: string | undefined | null): Uint8Array<ArrayBuffer> | null {
  if (!secret) return null;
  const raw = secret
    .trim()
    .replace(/^v1,/, "")
    .replace(/^whsec_/, "");
  const bytes = base64ToBytes(raw);
  return bytes && bytes.length >= 16 ? bytes : null;
}

export async function signStandardWebhook(
  secret: Uint8Array<ArrayBuffer>,
  id: string,
  timestamp: string,
  body: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  );
  return `v1,${bytesToBase64(mac)}`;
}

export async function verifyStandardWebhook(
  secret: string | undefined | null,
  headers: Headers,
  body: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<SignatureResult> {
  const key = hookSecretBytes(secret);
  if (!key) return "bad_secret";
  const id = headers.get("webhook-id");
  const ts = headers.get("webhook-timestamp");
  const sigs = headers.get("webhook-signature");
  if (!id || !ts || !sigs) return "missing_headers";
  const t = Number(ts);
  if (!Number.isInteger(t) || Math.abs(nowSeconds - t) > TOLERANCE_SECONDS) return "stale";
  const expected = await signStandardWebhook(key, id, ts, body);
  for (const candidate of sigs.split(" ")) {
    if (timingSafeEqual(candidate.trim(), expected)) return "ok";
  }
  return "bad_signature";
}

// ---------------------------------------------------------------------------
// Payload → emails
// ---------------------------------------------------------------------------

export interface SupabaseEmailHookPayload {
  user?: { id?: string; email?: string | null; new_email?: string | null } | null;
  email_data?: {
    token?: string | null;
    token_hash?: string | null;
    redirect_to?: string | null;
    email_action_type?: string | null;
    site_url?: string | null;
    token_new?: string | null;
    token_hash_new?: string | null;
  } | null;
}

export interface AuthEmail {
  to: string;
  emailType: string;
  /** Supabase's own verify link, before the scanner-safe rewrite. Null for code-only emails. */
  verifyUrl: string | null;
  tokenHash: string | null;
  token: string | null;
  redirectTo: string | null;
  oldEmail: string | null;
  newEmail: string | null;
}

/** Supabase's own optional security notices: acknowledged, never sent (none are enabled). */
export function isSecurityNotice(type: string): boolean {
  return type.endsWith("_notification");
}

function verifyLink(
  supabaseUrl: string,
  tokenHash: string | null | undefined,
  type: string,
  redirectTo: string | null | undefined,
): string | null {
  if (!tokenHash) return null;
  const u = new URL("/auth/v1/verify", supabaseUrl);
  u.searchParams.set("token", tokenHash);
  u.searchParams.set("type", type);
  if (redirectTo) u.searchParams.set("redirect_to", redirectTo);
  return u.toString();
}

/**
 * The emails one hook call asks for. Email change with Secure Email Change on
 * is two emails, and Supabase's field names are historical: the CURRENT address
 * gets `token` + `token_hash_new`, the NEW address gets `token_new` +
 * `token_hash`. With it off, one email to the new address with `token` +
 * `token_hash`.
 */
export function emailsForHook(
  payload: SupabaseEmailHookPayload,
  supabaseUrl: string,
): AuthEmail[] | { error: string } {
  const user = payload.user ?? {};
  const d = payload.email_data ?? {};
  const type = String(d.email_action_type ?? "").toLowerCase();
  const current = user.email ?? null;
  const next = user.new_email ?? null;
  const redirectTo = d.redirect_to ?? null;
  if (!type) return { error: "missing email_action_type" };

  if (type === "email_change") {
    if (!next) return { error: "email_change without new_email" };
    const base = { emailType: type, redirectTo, oldEmail: current, newEmail: next };
    if (d.token_hash_new) {
      const out: AuthEmail[] = [];
      if (current) {
        out.push({
          ...base,
          to: current,
          token: d.token ?? null,
          tokenHash: d.token_hash_new,
          verifyUrl: verifyLink(supabaseUrl, d.token_hash_new, type, redirectTo),
        });
      }
      out.push({
        ...base,
        to: next,
        token: d.token_new ?? null,
        tokenHash: d.token_hash ?? null,
        verifyUrl: verifyLink(supabaseUrl, d.token_hash, type, redirectTo),
      });
      return out;
    }
    return [
      {
        ...base,
        to: next,
        token: d.token ?? null,
        tokenHash: d.token_hash ?? null,
        verifyUrl: verifyLink(supabaseUrl, d.token_hash, type, redirectTo),
      },
    ];
  }

  if (!current) return { error: "missing user email" };
  return [
    {
      to: current,
      emailType: type,
      token: d.token ?? null,
      tokenHash: d.token_hash ?? null,
      redirectTo,
      oldEmail: null,
      newEmail: null,
      verifyUrl:
        type === "reauthentication"
          ? null
          : verifyLink(supabaseUrl, d.token_hash, type, redirectTo),
    },
  ];
}

// ---------------------------------------------------------------------------
// Render + queue
// ---------------------------------------------------------------------------

export async function renderAuthEmail(
  email: AuthEmail,
): Promise<{ subject: string; html: string; text: string } | null> {
  const Template = await loadTemplate(email.emailType);
  if (!Template) return null;
  const safe = scannerSafeAuthLink({
    url: email.verifyUrl,
    tokenHash: email.tokenHash,
    actionType: email.emailType,
    redirectTo: email.redirectTo,
    siteUrl: SITE_URL,
  });
  const props = {
    siteName: SITE_NAME,
    siteUrl: SITE_URL,
    recipient: email.to,
    confirmationUrl: safe ?? email.verifyUrl ?? SITE_URL,
    token: email.token ?? "",
    email: email.to,
    oldEmail: email.oldEmail ?? email.to,
    newEmail: email.newEmail ?? email.to,
  };
  const React = await import("react");
  const { render } = await import("@react-email/components");
  const element = React.createElement(Template as ComponentType<typeof props>, props);
  return {
    subject: AUTH_EMAIL_SUBJECTS[email.emailType] ?? "Notification",
    html: await render(element),
    text: await render(element, { plainText: true }),
  };
}

/** The two calls this needs from a service-role Supabase client. */
export interface AuthEmailStore {
  from(table: "email_send_log"): {
    insert(row: Record<string, unknown>): PromiseLike<{ error: unknown }>;
  };
  rpc(
    fn: "enqueue_email",
    args: { queue_name: string; payload: Record<string, unknown> },
  ): PromiseLike<{ error: unknown }>;
}

function hookError(status: number, message: string): Response {
  return Response.json({ error: { http_code: status, message } }, { status });
}

/**
 * Handles one Supabase Send Email hook call. Returns 200 `{}` once every email
 * is queued; any other answer makes Supabase fail the auth action, so a
 * sign-up or reset never silently loses its email.
 */
export async function handleSendEmailHook(
  request: Request,
  deps: {
    secret: string | undefined;
    supabaseUrl: string | undefined;
    store: () => AuthEmailStore | Promise<AuthEmailStore>;
    nowSeconds?: number;
  },
): Promise<Response> {
  const body = await request.text();
  const sig = await verifyStandardWebhook(deps.secret, request.headers, body, deps.nowSeconds);
  if (sig === "bad_secret") {
    console.error("auth-email hook: SEND_EMAIL_HOOK_SECRET missing or malformed");
    return hookError(500, "Server configuration error");
  }
  if (sig !== "ok") return hookError(401, "Invalid signature");
  if (!deps.supabaseUrl) return hookError(500, "Server configuration error");

  let payload: SupabaseEmailHookPayload;
  try {
    payload = JSON.parse(body) as SupabaseEmailHookPayload;
  } catch {
    return hookError(400, "Invalid payload");
  }
  const type = String(payload.email_data?.email_action_type ?? "").toLowerCase();
  if (isSecurityNotice(type)) return Response.json({});

  const emails = emailsForHook(payload, deps.supabaseUrl);
  if ("error" in emails) return hookError(400, emails.error);

  const store = await deps.store();
  for (const email of emails) {
    const rendered = await renderAuthEmail(email);
    if (!rendered) return hookError(400, `Unknown email type: ${email.emailType}`);
    const messageId = crypto.randomUUID();
    await store.from("email_send_log").insert({
      message_id: messageId,
      template_name: email.emailType,
      recipient_email: email.to,
      status: "pending",
    });
    const { error } = await store.rpc("enqueue_email", {
      queue_name: "auth_emails",
      payload: {
        run_id: request.headers.get("webhook-id") ?? messageId,
        message_id: messageId,
        to: email.to,
        ...emailEnvelope("account"),
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        purpose: "transactional",
        label: email.emailType,
        queued_at: new Date().toISOString(),
      },
    });
    if (error) {
      console.error("auth-email hook: enqueue failed", { emailType: email.emailType });
      await store.from("email_send_log").insert({
        message_id: messageId,
        template_name: email.emailType,
        recipient_email: email.to,
        status: "failed",
        error_message: "Failed to enqueue email",
      });
      return hookError(500, "Failed to enqueue email");
    }
  }
  return Response.json({});
}
