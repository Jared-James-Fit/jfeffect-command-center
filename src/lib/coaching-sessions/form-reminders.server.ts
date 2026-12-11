/**
 * Server-only: reminders for forms linked to a meeting (the hourly
 * `meeting-suggestions-tick`, docs/COACHING_SESSIONS.md "Calls & Meetings").
 *
 * One push to the client, about a day before the meeting, while a form sent
 * from it isn't in yet. Never for a form the day-before message already
 * carries (the automatic pre-call questions), never once one went, never
 * while the coach has reminders off (coach_meeting_settings.form_reminders)
 * or the link's own reminders are off, and never a text. Several forms for
 * one meeting are one push. The decision is `formReminderDue` (pure, tested
 * in src/test/meetings-forms.test.ts); the rest only reads, claims and sends.
 */
import type { LinkStatus } from "./meeting-forms";
import { CALLS_MEETINGS_RELEASED } from "./release";

type Db = any;

/** The window a day-before reminder goes in (hours before the meeting; the sweep runs hourly). */
export const REMIND_FROM_HOURS = 3;
export const REMIND_TO_HOURS = 26;
/** A form sent this recently needs no nudge yet. */
export const REMIND_AFTER_SENT_HOURS = 6;

export type FormReminderInput = {
  status: LinkStatus;
  kind: string;
  source: string;
  remindersEnabled: boolean;
  /** The coach's own setting (coach_meeting_settings.form_reminders; on when they have none). */
  coachReminders: boolean;
  reminderCount: number;
  sentAt: string | null;
  meetingStatus: string;
  scheduledAt: string | null;
  /** The day-before message already put this form in their chat (the automatic pre-call questions). */
  carriedByDayBefore: boolean;
  /** The form reminds them itself (a meet checklist's own reminders), so this one stays quiet. */
  ownReminders?: boolean;
  hasApp: boolean;
  now: Date;
};

export type FormReminderDecision = { due: true; partial: boolean; hoursOut: number } | { due: false; reason: string };

/** Whether this linked form gets its one reminder now (pure). */
export function formReminderDue(x: FormReminderInput): FormReminderDecision {
  if (x.kind !== "sent" || x.source !== "native") return { due: false, reason: "not_sent_from_meeting" };
  if (x.status !== "not_started" && x.status !== "partial") return { due: false, reason: "answered" };
  if (!x.remindersEnabled) return { due: false, reason: "link_off" };
  if (!x.coachReminders) return { due: false, reason: "coach_off" };
  if (!x.hasApp) return { due: false, reason: "no_app" };
  if (x.reminderCount > 0) return { due: false, reason: "already_reminded" };
  if (x.carriedByDayBefore) return { due: false, reason: "day_before_message" };
  if (x.ownReminders) return { due: false, reason: "own_reminders" };
  if (x.meetingStatus !== "preparing" && x.meetingStatus !== "ready") return { due: false, reason: "meeting_not_ahead" };
  const at = x.scheduledAt ? Date.parse(x.scheduledAt) : NaN;
  if (!Number.isFinite(at)) return { due: false, reason: "no_time" };
  const hoursOut = (at - x.now.getTime()) / 3_600_000;
  if (hoursOut < REMIND_FROM_HOURS || hoursOut > REMIND_TO_HOURS) return { due: false, reason: "outside_window" };
  const sent = x.sentAt ? Date.parse(x.sentAt) : NaN;
  if (!Number.isFinite(sent)) return { due: false, reason: "not_sent" };
  if ((x.now.getTime() - sent) / 3_600_000 < REMIND_AFTER_SENT_HOURS) return { due: false, reason: "just_sent" };
  return { due: true, partial: x.status === "partial", hoursOut };
}

/** "today" / "tomorrow" / "on Friday", on the client's own clock. */
export function meetingDayWord(scheduledAt: string, now: Date, tz: string | null | undefined): string {
  const zone = tz || "America/Winnipeg";
  const day = (d: Date) => {
    try {
      return d.toLocaleDateString("en-CA", { timeZone: zone });
    } catch {
      return d.toLocaleDateString("en-CA", { timeZone: "America/Winnipeg" });
    }
  };
  const at = new Date(scheduledAt);
  const today = day(now);
  const that = day(at);
  if (that === today) return "later today";
  const tomorrow = day(new Date(now.getTime() + 86_400_000));
  if (that === tomorrow) return "tomorrow";
  try {
    return `on ${at.toLocaleDateString("en-US", { weekday: "long", timeZone: zone })}`;
  } catch {
    return "soon";
  }
}

/** The push's words (the lockscreen says what, never the questions or answers). */
export function formReminderWords(x: { count: number; partial: boolean; day: string; title?: string | null }): { title: string; body: string } {
  const what = x.count > 1 ? `${x.count} short forms are` : x.title ? `“${x.title}” is` : "A short form is";
  const body = x.partial && x.count === 1
    ? `You started a form for our call ${x.day}. Finish it when you have a minute so we can make the most of it.`
    : `${what} waiting before our call ${x.day}. It helps us make the most of our time.`;
  return { title: "Before our call", body };
}

/**
 * The sweep: every link sent from a meeting that's a few hours to a day away,
 * statuses read fresh (the forms loader), then one push per meeting.
 */
export async function runMeetingFormReminders(sb: Db, now: Date = new Date()) {
  const out = { considered: 0, sent: 0, skipped: 0, errors: 0 };
  if (!CALLS_MEETINGS_RELEASED) return { ...out, deferred: true };
  const from = new Date(now.getTime() + REMIND_FROM_HOURS * 3_600_000).toISOString();
  const to = new Date(now.getTime() + REMIND_TO_HOURS * 3_600_000).toISOString();
  const { data: sessions, error } = await sb
    .from("coaching_sessions")
    .select("id, client_id, status, scheduled_at, coach_user_id, questionnaire, pt_session_id")
    .in("status", ["preparing", "ready"])
    .gte("scheduled_at", from)
    .lte("scheduled_at", to)
    .limit(200);
  if (error) throw new Error(error.message);
  const list = (sessions ?? []) as any[];
  if (!list.length) return out;
  const { data: open } = await sb
    .from("coaching_session_forms")
    .select("id, session_id")
    .in("session_id", list.map((s) => s.id))
    .eq("kind", "sent")
    .eq("source", "native")
    .eq("reminders_enabled", true)
    .eq("reminder_count", 0)
    .in("status", ["sent", "in_progress"]);
  const withForms = new Set(((open ?? []) as any[]).map((r) => r.session_id));
  const due = list.filter((s) => withForms.has(s.id));
  if (!due.length) return out;

  const clientIds = [...new Set(due.map((s) => s.client_id))];
  const { data: clients } = await sb.from("clients").select("id, user_id, archived, timezone, assigned_coach_id").in("id", clientIds);
  const clientBy = new Map(((clients ?? []) as any[]).map((c) => [c.id, c]));
  // the coach's own setting: the meeting's coach (by login), else the client's assigned coach
  const coachUsers = [...new Set(due.map((s) => s.coach_user_id).filter(Boolean))];
  const coachIds = [...new Set(((clients ?? []) as any[]).map((c) => c.assigned_coach_id).filter(Boolean))];
  const [{ data: byUser }, { data: byId }] = await Promise.all([
    coachUsers.length ? sb.from("coaches").select("id, user_id").in("user_id", coachUsers) : Promise.resolve({ data: [] }),
    coachIds.length ? sb.from("coaches").select("id, user_id").in("id", coachIds) : Promise.resolve({ data: [] }),
  ]);
  const coachIdOfUser = new Map(((byUser ?? []) as any[]).map((c) => [c.user_id, c.id]));
  const allCoachIds = [...new Set([...((byUser ?? []) as any[]), ...((byId ?? []) as any[])].map((c) => c.id))];
  const { data: settings } = allCoachIds.length
    ? await sb.from("coach_meeting_settings").select("coach_id, form_reminders").in("coach_id", allCoachIds)
    : { data: [] };
  const remindersOff = new Set(((settings ?? []) as any[]).filter((r) => r.form_reminders === false).map((r) => r.coach_id));
  const clientUsers = ((clients ?? []) as any[]).map((c) => c.user_id).filter(Boolean);
  const { data: prefs } = clientUsers.length
    ? await sb.from("push_notification_preferences").select("user_id, timezone").in("user_id", clientUsers)
    : { data: [] };
  const tzBy = new Map(((prefs ?? []) as any[]).filter((p) => p.timezone).map((p) => [p.user_id, p.timezone as string]));

  const { syncMeetingForms } = await import("./forms.ops.server");
  const { sendWebPushToUser } = await import("@/lib/push/push.server");
  const { logSessionEvent } = await import("./sessions.server");
  for (const s of due) {
    const client = clientBy.get(s.client_id);
    if (!client || client.archived) continue;
    try {
      const coachId = (s.coach_user_id && coachIdOfUser.get(s.coach_user_id)) || client.assigned_coach_id || null;
      const { links } = await syncMeetingForms(sb, s);
      const ready: any[] = [];
      for (const l of links) {
        if (l.status === "cancelled") continue;
        out.considered++;
        const d = formReminderDue({
          status: l.status,
          kind: l.kind,
          source: l.source,
          remindersEnabled: l.remindersEnabled,
          coachReminders: !(coachId && remindersOff.has(coachId)),
          reminderCount: l.reminderCount,
          sentAt: l.sentAt,
          meetingStatus: s.status,
          scheduledAt: s.scheduled_at,
          carriedByDayBefore: l.isPreCall && !!s.questionnaire?.auto,
          ownReminders: l.formType === "meet_checklist",
          hasApp: !!client.user_id,
          now,
        });
        if (d.due) ready.push({ link: l, partial: d.partial });
        else out.skipped++;
      }
      if (!ready.length) continue;
      // claimed first, one link at a time: a second sweep finds them reminded and sends nothing
      const claimed: any[] = [];
      const nowIso = now.toISOString();
      for (const r of ready) {
        const { data: got } = await sb
          .from("coaching_session_forms")
          .update({ reminder_count: 1, last_reminded_at: nowIso })
          .eq("id", r.link.id)
          .eq("reminder_count", 0)
          .select("id");
        if (got?.length) claimed.push(r);
      }
      if (!claimed.length) continue;
      const words = formReminderWords({
        count: claimed.length,
        partial: claimed.length === 1 && claimed[0].partial,
        day: meetingDayWord(s.scheduled_at, now, tzBy.get(client.user_id) || client.timezone),
        title: claimed.length === 1 ? claimed[0].link.title : null,
      });
      const first = claimed[0].link;
      const res = await sendWebPushToUser(
        sb,
        client.user_id,
        { title: words.title, body: words.body, url: first.formId ? `/portal/check-ins/${first.formId}` : "/portal/messages", tag: `meeting-forms:${s.id}` },
        { category: "reminders", eventKey: `meeting_form:${s.id}:day_before` },
      );
      if (res.sent > 0) out.sent++;
      else out.skipped++;
      await logSessionEvent(sb, {
        sessionId: s.id,
        clientId: s.client_id,
        actor: "system",
        action: "form_reminded",
        detail: { links: claimed.map((r) => r.link.id), sent: res.sent > 0 },
      });
    } catch (e: any) {
      out.errors++;
      console.error("[meeting-form-reminders]", s.id, e?.message ?? e);
    }
  }
  return out;
}
