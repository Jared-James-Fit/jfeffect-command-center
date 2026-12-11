import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const TestInput = z.object({
  to: z.string().email(),
  subject: z.string().min(1).max(200).default("JF Effect — Test email"),
  body: z.string().min(1).max(5000).default("This is a test email from the JF Effect command center."),
});


export const sendTestEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => TestInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // admin gate
    const { data: role } = await supabase
      .from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle();
    if (!role) throw new Error("Admin only");

    const { data: settings, error: sErr } = await supabase
      .from("email_sender_settings").select("*").eq("singleton", true).maybeSingle();
    if (sErr) throw new Error(sErr.message);
    if (!settings) throw new Error("Email sender settings not configured");

    const from = `${settings.sender_name} <${settings.sender_email}>`;
    const replyTo = settings.reply_to_email;
    const subject = data.subject;
    const body = data.body;

    const updateStatus = async (status: string, result: string) => {
      await supabase
        .from("email_sender_settings")
        .update({ status, last_test_at: new Date().toISOString(), last_test_result: result })
        .eq("singleton", true);
    };

    try {
      // The account's own Resend key, when set, sends whatever provider is chosen.
      const RESEND_KEY = process.env.RESEND_API_KEY;
      if (RESEND_KEY) {
        const { sendResendText } = await import("@/lib/email/resend.server");
        await sendResendText(
          { to: data.to, from, replyTo, subject, text: body },
          { apiKey: RESEND_KEY },
        );
        await updateStatus("Connected · Resend", "ok");
        return { ok: true, provider: "resend" };
      }

      


      throw new Error("Email can't be sent: RESEND_API_KEY isn't set on the Worker.");
    } catch (e: any) {
      await updateStatus("Error", e?.message ?? String(e));
      throw e;
    }
  });

const PurchaseInput = z.object({ purchaseId: z.string().uuid() });

export const sendPurchaseConfirmation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => PurchaseInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { data: p, error } = await supabase
      .from("purchase_records")
      .select("*, clients(full_name, email)")
      .eq("id", data.purchaseId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!p) throw new Error("Purchase not found");
    const clientEmail = (p as any).clients?.email;
    if (!clientEmail) throw new Error("Client has no email on file");

    const name = (p as any).clients?.full_name ?? "there";
    const amount = p.full_payable_amount ?? p.amount_due_today ?? 0;
    const subject = `Purchase confirmation — ${p.offer_name}`;
    const body = [
      `Hi ${name},`,
      ``,
      `Thanks for your purchase of "${p.offer_name}".`,
      `Amount: ${p.currency ?? "USD"} ${Number(amount).toLocaleString()}`,
      `Payment status: ${p.payment_status}`,
      ``,
      `Reply to this email with any questions.`,
      ``,
      `— Coach Jared`,
    ].join("\n");

    return await sendTestEmail({ data: { to: clientEmail, subject, body } });
  });