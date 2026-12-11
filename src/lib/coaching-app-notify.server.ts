/**
 * Server-only helper: notify configured admin recipients when a new
 * coaching application is submitted or a coaching call is booked.
 *
 * Email only since texts were switched off (Dec 2026): the push for these
 * already goes to staff elsewhere (a booking: booking.server.ts notifyCoaches,
 * "New booking" to every admin; a new application: the `lead_ready` app event,
 * app-events.server.ts). The recipients' SMS choices are kept but unused.
 * Honors recipient `paused` and `priority_only` flags.
 *
 * Email recipients are recorded in communication_log as `queued` —
 * a follow-up wires Lovable Emails templates for actual dispatch.
 */


function b64url(s: string) {
  return Buffer.from(s, "utf8").toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sendEmailViaProvider(supabaseAdmin: any, to: string, subject: string, body: string) {
  const { data: settings } = await supabaseAdmin
    .from("email_sender_settings").select("*").eq("singleton", true).maybeSingle();
  if (!settings) throw new Error("Email sender not configured");
  const from = `${settings.sender_name} <${settings.sender_email}>`;
  const replyTo = settings.reply_to_email;
  const LOVABLE_API_KEY = process.env.LOVABLE_API_KEY;
  // The account's own Resend key, when set, sends every provider's mail.
  const RESEND_KEY = process.env.RESEND_API_KEY;
  if (RESEND_KEY) {
    const { sendResendText } = await import("@/lib/email/resend.server");
    await sendResendText({ to, from, replyTo, subject, text: body }, { apiKey: RESEND_KEY });
    return;
  }

  if (settings.provider === "gmail") {
    const GMAIL_KEY = process.env.GOOGLE_MAIL_API_KEY;
    if (!LOVABLE_API_KEY || !GMAIL_KEY) throw new Error("Gmail connector not linked");
    const raw = [
      `From: ${from}`, `To: ${to}`, `Reply-To: ${replyTo}`,
      `Subject: ${subject}`, `Content-Type: text/plain; charset="UTF-8"`, ``, body,
    ].join("\r\n");
    const res = await fetch("https://connector-gateway.lovable.dev/google_mail/gmail/v1/users/me/messages/send", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${LOVABLE_API_KEY}`, "X-Connection-Api-Key": GMAIL_KEY },
      body: JSON.stringify({ raw: b64url(raw) }),
    });
    if (!res.ok) throw new Error(`Gmail send failed (${res.status})`);
    return;
  }
  throw new Error(`Provider ${settings.provider} not supported`);
}

type NotifyContext = {
  kind: "coaching_app_submit" | "coaching_app_booked";
  event_key: string;
  priority: boolean;
  emailSubject: string;
  emailBody: string;
};

export async function notifyCoachingAppRecipients(supabaseAdmin: any, ctx: NotifyContext) {
  const wantEmail = ctx.kind === "coaching_app_submit" ? "receive_application_email" : "receive_booking_email";

  const { data: recipients } = await supabaseAdmin
    .from("coaching_app_notification_recipients")
    .select("*").eq("paused", false);

  const matched = (recipients ?? []).filter((r: any) => {
    if (r.priority_only && !ctx.priority) return false;
    return r[wantEmail];
  });

  let emailQueued = 0;

  for (const r of matched) {
    if (r[wantEmail] && r.email) {
      const dedupeKey = `${ctx.kind}:${ctx.event_key}:email:${r.id}`;
      const { data: existing } = await supabaseAdmin
        .from("communication_log").select("id")
        .eq("source", dedupeKey).limit(1).maybeSingle();
      if (existing) continue;
      try {
        await sendEmailViaProvider(supabaseAdmin, r.email, ctx.emailSubject, ctx.emailBody);
        emailQueued++;
        try {
          await supabaseAdmin.from("communication_log").insert({
            channel: "email", recipient: r.email,
            subject: ctx.emailSubject, body: ctx.emailBody,
            status: "sent", source: dedupeKey,
          });
        } catch { /* schema variance */ }
      } catch (e: any) {
        try {
          await supabaseAdmin.from("communication_log").insert({
            channel: "email", recipient: r.email,
            subject: ctx.emailSubject, body: ctx.emailBody,
            status: "failed", source: dedupeKey,
          });
        } catch { /* schema variance */ }
      }
    }
  }
  return { recipients_matched: matched.length, email_queued: emailQueued };
}

/** Internal: one test text to a recipient (Settings → coaching-app recipients → Send test). */
export async function sendOneTestSms(supabaseAdmin: any, to: string, body: string) {
  const { sendSms, requireSent } = await import("@/lib/sms-gateway.server");
  const r = requireSent(await sendSms(supabaseAdmin, { category: "test", to, body }));
  return { sid: r.sid };
}

/** Send a confirmation email to the applicant. Idempotent via communication_log.source. */
export async function sendApplicantConfirmationEmail(
  supabaseAdmin: any,
  args: {
    to: string;
    firstName: string;
    applicationId: string;
    submittedAtStr: string;
    sourcePage: string;
    mainGoal: string;
  },
) {
  const dedupeKey = `applicant_confirmation:${args.applicationId}`;
  const { data: existing } = await supabaseAdmin
    .from("communication_log").select("id")
    .eq("source", dedupeKey).limit(1).maybeSingle();
  if (existing) return { skipped: true };

  // Branded template on the verified notify.jfeffect.com sender (Reply-To coaching@).
  const { sendTemplateEmail } = await import("@/lib/transactional-email.server");
  const subject = "Your JF Effect coaching application is in";
  const result = await sendTemplateEmail(supabaseAdmin, {
    template: "application-received",
    to: args.to,
    idempotencyKey: dedupeKey,
    data: {
      first_name: args.firstName,
      submitted_at: args.submittedAtStr,
      main_goal: args.mainGoal,
      reference: args.applicationId,
    },
  });
  const status = result.sent ? "sent" : result.reason === "already_sent" ? null : "failed";
  if (status) {
    try {
      await supabaseAdmin.from("communication_log").insert({
        channel: "email", recipient: args.to,
        subject, body: `template:application-received${result.sent ? "" : ` (${result.reason})`}`,
        status, source: dedupeKey,
      });
    } catch { /* schema variance */ }
  }
  if (!result.sent && result.reason === "failed") {
    throw new Error(result.error || "Applicant confirmation email failed");
  }
  return result.sent ? { sent: true } : { skipped: true, reason: result.reason };
}

/* ─────────────────────────────────────────────────────────────
 * NEW COACHING APPLICATIONS ONLY — fixed recipient allowlist.
 *
 * Recipients come from src/lib/application-recipients.ts and are never
 * derived from users, admins, coaches, client phone numbers, or the
 * configurable recipient table. Booking alerts are untouched and keep
 * using notifyCoachingAppRecipients above. Email only since texts were
 * switched off (Dec 2026); staff get the push from the `lead_ready` app
 * event once the lead's read is written.
 *
 * Every send is idempotent (communication_log.source dedupe keys) and
 * every failure is logged instead of thrown, so a notification problem can
 * never roll back a saved application or CRM record.
 * ───────────────────────────────────────────────────────────── */
export async function notifyNewApplicationFixedRecipients(
  supabaseAdmin: any,
  ctx: { event_key: string; emailSubject: string; emailBody: string },
) {
  const { applicationAlertRecipients } = await import("./application-recipients");
  const { emails } = applicationAlertRecipients();
  const result = { email_sent: 0, email_skipped: 0, email_failed: 0 };

  for (const to of emails) {
    const dedupeKey = `application_alert:${ctx.event_key}:email:${to}`;
    try {
      const { data: existing } = await supabaseAdmin
        .from("communication_log").select("id").eq("source", dedupeKey).limit(1).maybeSingle();
      if (existing) { result.email_skipped++; continue; }
      await sendEmailViaProvider(supabaseAdmin, to, ctx.emailSubject, ctx.emailBody);
      result.email_sent++;
      try {
        await supabaseAdmin.from("communication_log").insert({
          channel: "email", recipient: to, subject: ctx.emailSubject,
          body: ctx.emailBody, status: "sent", source: dedupeKey,
        });
      } catch { /* schema variance */ }
    } catch (e: any) {
      result.email_failed++;
      console.warn("[application-alert] email failed", to, e?.message ?? e);
      try {
        await supabaseAdmin.from("communication_log").insert({
          channel: "email", recipient: to, subject: ctx.emailSubject,
          body: ctx.emailBody, status: "failed", source: dedupeKey,
        });
      } catch { /* schema variance */ }
    }
  }

  return result;
}
