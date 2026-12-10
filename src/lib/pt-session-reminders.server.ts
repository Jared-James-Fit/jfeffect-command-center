// Server-only: the evening-before session reminder and the last-minute change
// notice, by push and email (texts until Dec 2026). Timing rules live in
// pt-session-reminders.ts (pure, tested); both go through
// notifyClientByPushAndEmail (client-notice.server.ts).
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  changeTextDecision,
  reminderDecision,
  relativeDayWord,
  shortLocation,
  type ReminderSession,
} from "@/lib/pt-session-reminders";
import { appOrigin } from "@/lib/pt-session-gcal.server";
import { notifyClientByPushAndEmail } from "@/lib/client-notice.server";
import { readSlotPrefs } from "@/lib/reminders/session-reminders";
import { fmtClock, fmtDayLabel } from "@/lib/schedule-time";

type Admin = SupabaseClient<any, any, any>;

const LOOKAHEAD_MS = 36 * 60 * 60 * 1000;

function sessionName(title: string | null | undefined): string {
  return (title ?? "").trim() || "Your session";
}

/** Whether they turned off the day-before session reminder (Settings → Notifications), as the push reminders honour. */
async function dayBeforeOff(admin: Admin, userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false;
  const { data } = await admin.from("push_notification_preferences").select("session_reminders").eq("user_id", userId).maybeSingle();
  return readSlotPrefs((data as any)?.session_reminders).day === false;
}

/** Whether a push to this client's login would reach a phone (an enabled, healthy subscription). */
export async function clientPushReachable(admin: Admin, clientId: string): Promise<boolean> {
  const { data: c } = await admin.from("clients").select("user_id").eq("id", clientId).maybeSingle();
  const userId = (c as any)?.user_id;
  if (!userId) return false;
  const { data: prefs } = await admin.from("push_notification_preferences").select("master_enabled, messages").eq("user_id", userId).maybeSingle();
  if ((prefs as any)?.master_enabled === false || (prefs as any)?.messages === false) return false;
  const { count } = await admin
    .from("push_subscriptions")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("enabled", true)
    .lt("failure_count", 3);
  return (count ?? 0) > 0;
}

export type ReminderRunResult = { considered: number; sent: number; skipped: number; failed: number; reason?: string };

export async function runPtSessionReminders(admin: Admin, now: Date = new Date()): Promise<ReminderRunResult> {
  const result: ReminderRunResult = { considered: 0, sent: 0, skipped: 0, failed: 0 };

  const { data: rows, error } = await admin
    .from("pt_sessions")
    .select("id, client_id, title, status, reminders_enabled, visible_to_client, reminder_24h_sent_at, starts_at, session_date, timezone, time_set_at, location")
    .eq("status", "Scheduled")
    .is("reminder_24h_sent_at", null)
    .gt("starts_at", now.toISOString())
    .lt("starts_at", new Date(now.getTime() + LOOKAHEAD_MS).toISOString())
    .order("starts_at", { ascending: true })
    .limit(200);
  if (error) throw new Error(error.message);

  const due = ((rows ?? []) as any[]).filter((r) => reminderDecision(r as ReminderSession, now).action === "send");
  result.considered = (rows ?? []).length;
  if (!due.length) return result;

  // A failed read stops the run before anything is claimed: claiming and then
  // skipping as "no_client" would lose those evening-before reminders for good.
  const { data: clientRows, error: clientsErr } = await admin
    .from("clients")
    .select("id, user_id, email, first_name, full_name")
    .in("id", Array.from(new Set(due.map((r) => r.client_id).filter(Boolean))));
  if (clientsErr) throw new Error(clientsErr.message);
  const clientById = new Map(((clientRows ?? []) as any[]).map((c) => [c.id, c]));
  const url = `${appOrigin()}/portal/calendar`;

  for (const candidate of due) {
    // No client (a block of time, not someone's session): nothing to send, and
    // nothing to claim or log every tick.
    const c = candidate.client_id ? clientById.get(candidate.client_id) : null;
    if (!c) {
      await admin.from("pt_sessions").update({ reminder_24h_sent_at: now.toISOString() } as any).eq("id", candidate.id).is("reminder_24h_sent_at", null);
      result.skipped++;
      continue;
    }
    // Claim first: two overlapping runs can never text the same session twice.
    // The claim returns the row as it is now, so a move made since the read
    // above is what goes in the text (and a just-cancelled session is skipped).
    const { data: claimed } = await admin
      .from("pt_sessions")
      .update({ reminder_24h_sent_at: now.toISOString() } as any)
      .eq("id", candidate.id)
      .eq("status", "Scheduled")
      .is("reminder_24h_sent_at", null)
      .select("id, client_id, title, starts_at, timezone, location");
    const s = (claimed as any[] | null)?.[0];
    if (!s) continue;
    if (new Date(s.starts_at).getTime() !== new Date(candidate.starts_at).getTime()) {
      // Moved between the read and the claim: let the next tick decide afresh.
      await admin.from("pt_sessions").update({ reminder_24h_sent_at: null } as any).eq("id", s.id);
      continue;
    }

    const start = new Date(s.starts_at);
    const word = relativeDayWord(start, now, s.timezone);
    const day = fmtDayLabel(start, s.timezone);
    const time = fmtClock(start, s.timezone);
    const title = sessionName(s.title);
    const where = shortLocation(s.location);
    // The key names the time: a session moved after its reminder gets one for the new time.
    const r = await notifyClientByPushAndEmail(admin, {
      key: `session_reminder:${s.id}:${start.toISOString()}`,
      userId: (await dayBeforeOff(admin, c.user_id)) ? null : c.user_id,
      email: c.email,
      // the same tag as the push reminders (session-reminders.server.ts): one notification on the phone, never a stack
      push: { title: `${title} ${word ?? `on ${day}`} at ${time}`, body: [where, "Need to move it? Tap to see it."].filter(Boolean).join(" · "), url: "/portal/calendar", tag: `rem:pt_session:${s.id}` },
      email_data: {
        first_name: c.first_name ?? c.full_name?.split(" ")[0],
        headline: `Reminder: ${title} ${word ? `${word} (${day})` : `on ${day}`} at ${time}`,
        body: "Need to move it? Open your schedule in the app.",
        rows: [["When", `${day} at ${time}`], ...(where ? [["Where", where] as [string, string]] : [])],
        url,
        button_label: "See your schedule",
      },
    });
    if (r.pushed || r.emailed) result.sent++;
    else if (r.emailFailed) result.failed++;
    else result.skipped++;
  }
  return result;
}

export type ChangeTextResult = {
  /** A push or an email went (texts until Dec 2026). */
  notified: boolean;
  reason?: "not_last_minute" | "push_reaches_them" | "no_client" | "not_reached" | "failed";
};

/**
 * Tell the client by push and email that a session moved or was cancelled,
 * when the chat message (which pushes) may not reach them in time: see
 * changeTextDecision. The name is historical (it was a text).
 */
export async function textSessionChange(
  admin: Admin,
  sessionId: string,
  kind: "moved" | "cancelled",
  now: Date = new Date(),
  /** For moves: where it was. Moving tomorrow's session to next week is still urgent news. */
  previousStartsAt?: string | null,
  opts: { clientAsked?: boolean } = {},
): Promise<ChangeTextResult> {
  const { data: s } = await admin
    .from("pt_sessions")
    .select("id, client_id, title, starts_at, timezone, location, visible_to_client")
    .eq("id", sessionId)
    .maybeSingle();
  if (!s) throw new Error("Session not found.");
  const clientId = (s as any).client_id as string | null;
  if (!clientId) return { notified: false, reason: "no_client" };
  const pushReachable = await clientPushReachable(admin, clientId);
  const decision = changeTextDecision({
    startsAt: new Date((s as any).starts_at),
    previousStartsAt: previousStartsAt ? new Date(previousStartsAt) : null,
    now,
    pushReachable,
    clientAsked: opts.clientAsked,
  });
  if (!decision.text) return { notified: false, reason: decision.reason };
  const { data: c } = await admin
    .from("clients")
    .select("id, user_id, email, first_name, full_name")
    .eq("id", clientId)
    .maybeSingle();
  if (!c) return { notified: false, reason: "no_client" };
  const tz = (s as any).timezone;
  const start = new Date((s as any).starts_at);
  const when = `${fmtDayLabel(start, tz)} at ${fmtClock(start, tz)}`;
  const title = String((s as any).title ?? "").trim() || "session";
  const where = kind === "moved" ? shortLocation((s as any).location) : "";
  const headline = kind === "cancelled" ? `Your ${title} on ${when} is cancelled` : `Your ${title} moved to ${when}`;
  // One notice per change: the same session, kind and time never goes twice
  // (a double tap, or Undo then the same move again).
  const r = await notifyClientByPushAndEmail(admin, {
    key: `session_change:${sessionId}:${kind}:${start.toISOString()}`,
    userId: (c as any).user_id,
    email: (c as any).email,
    push: { title: kind === "cancelled" ? "Session cancelled" : "Session moved", body: `${headline}.${where ? ` ${where}.` : ""}`, url: "/portal/calendar", tag: `rem:pt_session:${sessionId}` },
    email_data: {
      first_name: (c as any).first_name ?? (c as any).full_name?.split(" ")[0],
      headline,
      body: kind === "cancelled" ? "Your schedule in the app is up to date." : "Your schedule in the app shows the new time.",
      rows: where ? [["Where", where]] : [],
      url: `${appOrigin()}/portal/calendar`,
      button_label: "See your schedule",
    },
  });
  if (r.pushed || r.emailed) return { notified: true };
  return { notified: false, reason: r.emailFailed ? "failed" : "not_reached" };
}
