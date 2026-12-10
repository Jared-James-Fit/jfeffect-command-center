/**
 * Server-only: a notice to a client by push and email (what session texts and
 * reminders became in Dec 2026, when texts were switched off).
 *
 * One key per event per recipient, as the text's key was: the push is sent at
 * most once for it (push_notification_dedupe), the email at most once
 * (notification_dedupe). The push honours the person's notification settings;
 * the email honours the suppression list (sendTemplateEmail). Never throws.
 *
 * NEVER import at module scope from `*.functions.ts` or the browser.
 */
import type { PushPayload } from "@/lib/push/push.server";
import type { ClientNoticeProps } from "@/lib/email-templates/client-notice";

type Db = any;

export type ClientNotice = {
  key: string;
  /** Their login; no push without one. Pass null to skip the push (e.g. turned off in their settings). */
  userId: string | null | undefined;
  /** Their email; no email without one. */
  email: string | null | undefined;
  push: PushPayload;
  email_data: ClientNoticeProps;
};

export type ClientNoticeResult = { pushed: boolean; emailed: boolean; emailFailed: boolean };

export async function notifyClientByPushAndEmail(admin: Db, n: ClientNotice): Promise<ClientNoticeResult> {
  const out: ClientNoticeResult = { pushed: false, emailed: false, emailFailed: false };
  if (n.userId) {
    try {
      const { sendWebPushToUser } = await import("@/lib/push/push.server");
      const r = await sendWebPushToUser(admin, n.userId, n.push, { eventKey: n.key, priority: "urgent" });
      out.pushed = r.sent > 0;
    } catch (e: any) {
      console.warn("[client-notice] push failed", e?.message ?? e);
    }
  }
  const to = (n.email ?? "").trim();
  if (to.includes("@")) {
    const { sendTemplateEmail } = await import("@/lib/transactional-email.server");
    const r = await sendTemplateEmail(admin, {
      template: "client-notice",
      to,
      data: n.email_data as Record<string, unknown>,
      idempotencyKey: n.key,
    });
    out.emailed = r.sent;
    out.emailFailed = !r.sent && r.reason === "failed";
  }
  return out;
}
