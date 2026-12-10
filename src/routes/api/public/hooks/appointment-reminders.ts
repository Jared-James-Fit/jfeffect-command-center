import { createFileRoute } from "@tanstack/react-router";

/**
 * The schedule tick (pg_cron, every 5 minutes): appointment reminders, PT
 * session evening-before reminders, call and session push reminders, and the PT
 * session -> Google Calendar sync. Reminders that were texts until Dec 2026 go
 * by push and email (client-notice.server.ts).
 * The name is historical; the cron job already points here.
 */
export const Route = createFileRoute("/api/public/hooks/appointment-reminders")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // ---------- Shared hook auth (worker secret or Vault cron secret) ----------
        if (!(await authorizeWorker(request))) return new Response("unauthorized", { status: 401 });

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const now = new Date().toISOString();
        const { data: due } = await supabaseAdmin
          .from("appointment_reminders")
          .select("*, appointment:appointments(*, host_coach:coaches!appointments_host_coach_id_fkey(id, full_name, user_id), client:clients(id, full_name, first_name, user_id, email))")
          .eq("status", "pending")
          .lte("scheduled_for", now)
          .limit(100);

        const { notifyClientByPushAndEmail } = await import("@/lib/client-notice.server");
        const { sendWebPushToUser } = await import("@/lib/push/push.server");
        const { appOrigin } = await import("@/lib/pt-session-gcal.server");

        let sent = 0, failed = 0, skipped = 0;
        for (const r of due ?? []) {
          const appt = (r as any).appointment;
          // Never send a reminder for an appointment that has already started
          // (e.g. reminders that came due while this job was down).
          // sms_reminders_enabled is the appointment's "send reminders" switch (named when they were texts).
          const alreadyStarted = appt?.starts_at && new Date(appt.starts_at).getTime() <= Date.now();
          if (!appt || alreadyStarted || appt.status === "Cancelled" || !appt.sms_reminders_enabled) {
            await supabaseAdmin.from("appointment_reminders").update({ status: "skipped" }).eq("id", r.id).eq("status", "pending");
            skipped++; continue;
          }
          // The key holds across overlapping runs: one push and one email per reminder row.
          const key = `appointment_reminder:${r.id}`;
          // The same tag as the push reminders (session-reminders.server.ts): one notification on the phone, never a stack.
          const tag = `rem:appointment:${appt.id}`;
          const line = buildBody(appt, r.audience);
          let reached = false, emailFailed = false;
          if (r.audience === "attendee") {
            const res = await notifyClientByPushAndEmail(supabaseAdmin, {
              key,
              userId: appt.client?.user_id,
              email: appt.client?.email || appt.external_email,
              push: { title: "Reminder", body: `${line}.`, url: appt.meet_link || "/portal/calendar", tag },
              email_data: {
                first_name: appt.client?.first_name || String(appt.client?.full_name || appt.external_name || "").split(" ")[0],
                headline: `Reminder: ${line}`,
                rows: appt.meet_link ? [["Join", appt.meet_link]] : appt.location ? [["Location", appt.location]] : [],
                // someone who booked from a link may have no app login: the Meet link, else no button
                url: appt.meet_link || (appt.client?.user_id ? `${appOrigin()}/portal/calendar` : undefined),
                button_label: appt.meet_link ? "Join the call" : "See your schedule",
              },
            });
            reached = res.pushed || res.emailed;
            emailFailed = res.emailFailed;
          } else if (appt.host_coach?.user_id) {
            // The coach's own reminder: a push (staff alerts are push only).
            const res = await sendWebPushToUser(supabaseAdmin as any, appt.host_coach.user_id, { title: "Reminder", body: `${line}.`, url: "/admin/calendar?tab=upcoming", tag }, { eventKey: key, priority: "urgent" });
            reached = res.sent > 0;
          }
          // Settle the row whatever happened (a retry could double a push that did go).
          const { data: claimed } = await supabaseAdmin
            .from("appointment_reminders")
            .update(reached ? { status: "sent", sent_at: new Date().toISOString() } : { status: emailFailed ? "failed" : "skipped", error: emailFailed ? "email_failed" : "not_reached" })
            .eq("id", r.id)
            .eq("status", "pending")
            .select("id");
          if (!claimed?.length) continue; // the other run settled it
          if (reached) sent++;
          else if (emailFailed) failed++;
          else skipped++;
        }
        // The same 5-minute tick runs the PT session side of the schedule:
        // evening-before reminders, then the Google Calendar mirror. Each part is
        // independent; one failing never stops the others.
        let sessionReminders: unknown = null;
        let googleSync: unknown = null;
        try {
          const { runPtSessionReminders } = await import("@/lib/pt-session-reminders.server");
          sessionReminders = await runPtSessionReminders(supabaseAdmin as any);
        } catch (e: any) {
          sessionReminders = { error: String(e?.message ?? e) };
        }
        // Calls' day-before message (confirm, and only-useful preparation
        // questions) goes first, so the push reminders below skip their own
        // day-before push for those calls: one notification, never two.
        let meetingAutomation: unknown = null;
        try {
          const { runMeetingAutomation } = await import("@/lib/coaching-sessions/automation.server");
          meetingAutomation = await runMeetingAutomation(supabaseAdmin as any);
        } catch (e: any) {
          meetingAutomation = { error: String(e?.message ?? e) };
        }
        // Push reminders for calls and sessions (client and coach) and the coach's
        // "tomorrow" summary: session-reminders.ts, each sent once by its key.
        let pushReminders: unknown = null;
        try {
          const { runSessionReminders } = await import("@/lib/reminders/session-reminders.server");
          pushReminders = await runSessionReminders(supabaseAdmin as any);
        } catch (e: any) {
          pushReminders = { error: String(e?.message ?? e) };
        }
        try {
          const { syncPtSessionsToGoogle } = await import("@/lib/pt-session-gcal.server");
          googleSync = await syncPtSessionsToGoogle(supabaseAdmin as any);
        } catch (e: any) {
          googleSync = { error: String(e?.message ?? e) };
        }
        return Response.json({ sent, failed, skipped, total: (due ?? []).length, sessionReminders, meetingAutomation, pushReminders, googleSync });
      },
    },
  },
});

/** "Your Discovery Call with Jared Smith on Thu, Oct 15, 7:00 PM" (no link: the push opens it, the email has a button). */
function buildBody(appt: any, audience: "attendee" | "host"): string {
  const when = new Date(appt.starts_at).toLocaleString("en-US", {
    timeZone: appt.timezone || "America/New_York",
    weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  const coachName = appt.host_coach?.full_name || "your coach";
  const clientName = appt.client?.full_name || appt.external_name || "your client";
  return `Your ${appt.appointment_type} with ${audience === "attendee" ? coachName : clientName} on ${when}`;
}

/** Shared hook auth: worker secret (env) or the Vault-held cron secret. */
async function authorizeWorker(request: Request): Promise<boolean> {
  const { authorizeHookRequest } = await import("@/lib/hook-auth.server");
  return authorizeHookRequest(request);
}