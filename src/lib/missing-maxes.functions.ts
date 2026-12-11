import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

function b64url(s: string) {
  return Buffer.from(s, "utf8").toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const Input = z.object({
  clientId: z.string().uuid(),
  templateName: z.string().trim().min(1).max(200).optional(),
});

/**
 * Sends an email + push to the admin notifying that a client is missing their
 * 1RM / Training Max. Also logs a support_alerts row so it surfaces in the
 * admin support inbox. All channels are best-effort: a failure on one does
 * not abort the others.
 */
export const notifyMissingMaxesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => Input.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;

    // Authorize: admin OR assigned coach
    const { data: roles } = await supabase.from("user_roles").select("role").eq("user_id", userId);
    const isAdmin = (roles ?? []).some((r: any) => r.role === "admin");
    if (!isAdmin) {
      const { data: ok } = await supabase.rpc("is_assigned_coach", { _client_id: data.clientId });
      if (!ok) throw new Error("Not authorized for this client");
    }

    const { data: client } = await supabase
      .from("clients").select("id, full_name").eq("id", data.clientId).maybeSingle();
    if (!client) throw new Error("Client not found");
    const clientName = client.full_name || "Unnamed client";

    const subject = `Action needed: ${clientName} missing 1RM / Training Max`;
    const bodyLines = [
      `Heads up — ${clientName} does not have a 1RM or Training Max on file yet.`,
      "",
      data.templateName
        ? `A program ("${data.templateName}") was just assigned without their maxes set.`
        : `A program was just assigned without their maxes set.`,
      "",
      `Please add their maxes so percentage-based prescriptions render correctly.`,
      "",
      `— JF Effect Command Center`,
    ];
    const body = bodyLines.join("\n");
    const channels: string[] = [];
    const errors: string[] = [];

    // Best-effort: support alert row
    try {
      await supabase.from("support_alerts").insert({
        client_id: data.clientId,
        coach_id: userId,
        error_type: "missing_client_maxes",
        error_message: subject,
        details: { template_name: data.templateName ?? null, client_name: clientName },
      });
      channels.push("inbox");
    } catch (e: any) {
      errors.push(`inbox: ${e?.message ?? e}`);
    }

    // Best-effort: email via configured sender
    try {
      const { data: emailSettings } = await supabase
        .from("email_sender_settings").select("*").eq("singleton", true).maybeSingle();
      const LOVABLE_API_KEY = process.env.LOVABLE_API_KEY;
      const to = emailSettings?.reply_to_email;
      if (to && emailSettings) {
        const from = `${emailSettings.sender_name} <${emailSettings.sender_email}>`;
        const RESEND_KEY = process.env.RESEND_API_KEY;
        if (RESEND_KEY) {
          const { sendResendText } = await import("@/lib/email/resend.server");
          await sendResendText({ to, from, replyTo: to, subject, text: body }, { apiKey: RESEND_KEY });
          channels.push("email");
        } else if (emailSettings.provider === "gmail") {
          const GMAIL_KEY = process.env.GOOGLE_MAIL_API_KEY;
          if (LOVABLE_API_KEY && GMAIL_KEY) {
            const raw = [
              `From: ${from}`, `To: ${to}`, `Reply-To: ${to}`,
              `Subject: ${subject}`,
              `Content-Type: text/plain; charset="UTF-8"`,
              ``, body,
            ].join("\r\n");
            const res = await fetch("https://connector-gateway.lovable.dev/google_mail/gmail/v1/users/me/messages/send", {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${LOVABLE_API_KEY}`, "X-Connection-Api-Key": GMAIL_KEY },
              body: JSON.stringify({ raw: b64url(raw) }),
            });
            if (!res.ok) throw new Error(`Gmail ${res.status}`);
            channels.push("email");
          } else {
            errors.push("email: Gmail connector not linked");
          }
        }
      } else {
        errors.push("email: no admin email configured");
      }
    } catch (e: any) {
      errors.push(`email: ${e?.message ?? e}`);
    }

    // Best-effort: a push to every admin (a text to the Admin notify phone
    // until texts were switched off in Dec 2026), once per client a day.
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { sendWebPushToUser } = await import("@/lib/push/push.server");
      const { data: admins } = await supabaseAdmin.from("user_roles").select("user_id").eq("role", "admin");
      const eventKey = `missing_maxes:${data.clientId}:${new Date().toISOString().slice(0, 10)}`;
      let pushed = 0;
      for (const a of (admins ?? []) as Array<{ user_id: string }>) {
        const r = await sendWebPushToUser(supabaseAdmin as any, a.user_id, {
          title: "Missing 1RM / Training Max",
          body: `${clientName} is missing their maxes. Tap to add them in their profile.`,
          url: `/admin/clients/${data.clientId}`,
          tag: eventKey,
        }, { eventKey, priority: "urgent" });
        pushed += r.sent;
      }
      if (pushed > 0) channels.push("push");
    } catch (e: any) {
      errors.push(`push: ${e?.message ?? e}`);
    }

    return { ok: true, channels, errors };
  });