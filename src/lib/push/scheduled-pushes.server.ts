// Server-only: the hourly push "tick" (run from the secret-guarded hourly
// hook). Three jobs, each built to stay quiet unless it matters:
//   1. release pushes that were held during quiet hours
//   2. one morning game plan per person (8am local, only if something's due)
//   3. monthly recap ready (the 1st, 9am local, only if they played)
//   4. Cleo's weekly recap for Premium members (Monday 9am local, premium/weekly-recap.server.ts)
//   5. Crew items waiting for review that nobody was told about (crew-reports.server.ts)
//   6. the weekly business summary for admins (Monday 9am Winnipeg, bi/weekly-push.server.ts)
//   7. account headshots: due reminders on the admin's schedule, evidence past retention (headshots.server.ts)
import { digestLines, weighInDue } from "@/lib/checkin-coordination/plan";
import type { SupabaseClient } from "@supabase/supabase-js";
import { localDateISO, localHour as scheduleHour } from "@/lib/schedule-time";
import { CLIENT_VIEW_HOME } from "@/lib/client-home";
import { deliverQueuedPushes, localDate, localHour, sendWebPushToUser } from "@/lib/push/push.server";

const DEFAULT_TZ = "America/Winnipeg";
export const REMINDER_HOUR = 8;
export const RECAP_HOUR = 9;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function addDays(iso: string, n: number) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** "1 lift video" / "3 lift videos". */
export function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Joins digest lines into one short, content-free body. */
export function digestBody(parts: Array<string | null | undefined | false>): string | null {
  const p = parts.filter(Boolean) as string[];
  return p.length ? p.join(" · ") : null;
}

export async function runPushTick(admin: SupabaseClient, now = new Date()) {
  const db = admin as any;
  const queue = await deliverQueuedPushes(admin);
  // Crew items waiting for review that nobody was told about yet (word-filter flags; a report whose push didn't go)
  try {
    const { notifyWaitingCrewReports } = await import("@/lib/push/crew-reports.server");
    await notifyWaitingCrewReports(admin, now);
  } catch (e) {
    console.warn("[push-tick] crew reports failed", e);
  }
  // Account headshots: reminders that are due (a sensible local hour, never mid-workout) and evidence past retention
  let headshots: { reminders: number; purged: number; expired: number } | null = null;
  try {
    const { runHeadshotTick } = await import("@/lib/headshots/headshots.server");
    headshots = await runHeadshotTick(admin, now);
  } catch (e) {
    console.warn("[push-tick] headshots failed", e);
  }
  // Cleo's weekly recap for Premium members (Monday 9am local; nobody until Premium is granted)
  let cleoRecaps = 0;
  try {
    const { runWeeklyRecaps } = await import("@/lib/premium/weekly-recap.server");
    cleoRecaps = (await runWeeklyRecaps(admin, now)).written;
  } catch (e) {
    console.warn("[push-tick] cleo recaps failed", e);
  }

  // The weekly business summary for admins (Monday 9am in the business's clock)
  let biWeekly = 0;
  try {
    const { runWeeklyBusinessSummary } = await import("@/lib/bi/weekly-push.server");
    biWeekly = (await runWeeklyBusinessSummary(admin, now)).sent;
  } catch (e) {
    console.warn("[push-tick] weekly business summary failed", e);
  }

  // Only people with at least one active device.
  const { data: subs } = await db.from("push_subscriptions").select("user_id").eq("enabled", true);
  const userIds = [...new Set(((subs ?? []) as any[]).map((s) => s.user_id).filter(Boolean))] as string[];
  if (!userIds.length) return { queue, digests: 0, recaps: 0, cleoRecaps, biWeekly, headshots };

  const [{ data: prefs }, { data: roles }, { data: clients }] = await Promise.all([
    db.from("push_notification_preferences").select("user_id, timezone").in("user_id", userIds),
    db.from("user_roles").select("user_id, role").in("user_id", userIds),
    db.from("clients").select("id,user_id,timezone,archived,archived_at,deactivated_at,portal_access_disabled,service_tier,status").in("user_id", userIds),
  ]);
  const tzPref = new Map(((prefs ?? []) as any[]).map((p) => [p.user_id, p.timezone]));
  const staffRole = new Map<string, string>();
  ((roles ?? []) as any[]).forEach((r) => {
    if (r.role === "admin" || (r.role === "coach" && staffRole.get(r.user_id) !== "admin")) staffRole.set(r.user_id, r.role);
  });
  const clientByUser = new Map(((clients ?? []) as any[]).filter((c) => !c.archived).map((c) => [c.user_id, c]));

  let digests = 0;
  let recaps = 0;
  let leagueUsers: Set<string> | null = null;

  for (const uid of userIds) {
    const client = clientByUser.get(uid);
    const tz = tzPref.get(uid) || client?.timezone || DEFAULT_TZ;
    const hour = localHour(tz, now);
    const today = localDate(tz, now);

    if (!staffRole.has(uid) && client?.service_tier === "coaching"
      && !client.archived_at && !client.deactivated_at && !client.portal_access_disabled
      && !/^(archived|deactivated|deleted|pending deletion|paused)$/i.test(client.status ?? "")
      && scheduleHour(now, client.timezone || tz) === REMINDER_HOUR) {
      await weeklyCheckinPush(admin, client, now).catch((error) => {
        console.warn("[push-tick] weekly check-in push failed", error?.message);
      });
    }

    // ---- Morning game plan ----
    if (hour === REMINDER_HOUR) {
      const role = staffRole.get(uid);
      const msg = role
        ? await staffDigest(db, uid, role, today)
        : client
          ? await clientDigest(db, client.id, today)
          : null;
      if (msg) {
        const r = await sendWebPushToUser(admin, uid, {
          title: msg.title,
          body: msg.body,
          url: msg.url,
          tag: "daily-digest",
          data: { kind: "daily_digest" },
        }, { category: "reminders", eventKey: `digest:${uid}:${today}`, priority: "normal" });
        if (r.sent > 0) digests++;
      }
    }

    // ---- Monthly recap ready ----
    if (client && hour === RECAP_HOUR && today.endsWith("-01")) {
      const prevMonth = `${addDays(today, -1).slice(0, 7)}-01`;
      if (!leagueUsers) leagueUsers = await leagueParticipants(db, prevMonth);
      if (leagueUsers.has(uid)) {
        const monthName = MONTHS[Number(prevMonth.slice(5, 7)) - 1];
        const r = await sendWebPushToUser(admin, uid, {
          title: `Your ${monthName} Recap is Ready 🎬`,
          body: "See your rank, points and records — then share it.",
          url: CLIENT_VIEW_HOME,
          tag: `recap:${prevMonth}`,
          data: { kind: "league_recap", month: prevMonth },
        }, { category: "wins", eventKey: `recap:${uid}:${prevMonth}`, priority: "normal" });
        if (r.sent > 0) recaps++;
      }
    }
  }
  return { queue, digests, recaps, cleoRecaps, biWeekly, headshots };
}

async function leagueParticipants(db: any, month: string): Promise<Set<string>> {
  const { data } = await db.rpc("league_month_scores", { _month: month, _now: new Date().toISOString() });
  return new Set(((data ?? []) as any[]).filter((r) => r.qualified || Number(r.total_points) > 0).map((r) => r.user_id));
}

async function weeklyCheckinPush(admin: SupabaseClient, client: { id: string; user_id: string; timezone: string | null }, now: Date) {
  const db = admin as any;
  const { data: occurrences } = await db.from("client_task_occurrences")
    .select("id,due_local_date,client_tz").eq("client_id", client.id).eq("task_type", "weekly_checkin")
    .not("status", "in", "(completed,skipped)").order("due_at_utc").limit(4);
  const due = occurrences?.find((o: any) => {
    const today = localDateISO(now, o.client_tz || client.timezone);
    return today === addDays(o.due_local_date, -2) || today === o.due_local_date;
  });
  if (!due) return;
  const { data: card } = await db.from("messenger_checkins").select("id,client_id,occurrence_id,created_at,request_message_id")
    .eq("occurrence_id", due.id).eq("status", "pending").maybeSingle();
  if (!card?.request_message_id) return;
  const today = localDateISO(now, due.client_tz || client.timezone);
  const { loadYourWeek, hasWeeklyCoaching, onCheckinVacation } = await import("@/lib/checkin-coordination/your-week.server");
  if (!await hasWeeklyCoaching(db, client.id) || await onCheckinVacation(db, client.id, today)) return;
  const deadline = today === due.due_local_date;
  const recap = await loadYourWeek(db, card, now);
  const hook = recap.kind === "training" ? "Your training highlights are ready" : "Your week is ready to review";
  await sendWebPushToUser(admin, client.user_id, {
    title: deadline ? "Your Week is due today" : "Your Week",
    body: hook,
    url: `/portal/messages?msg=${card.request_message_id}`,
    tag: `coach-week:${due.id}`,
    data: { kind: "weekly_checkin", occurrenceId: due.id },
  }, {
    category: "check_ins", eventKey: `coach-week:${due.id}:${deadline ? "deadline" : "available"}`, priority: "normal",
  });
}

async function clientDigest(db: any, clientId: string, today: string) {
  const { NUTRITION_REQUEST_FORM_ID } = await import("@/lib/nutrition-request");
  const since14 = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const [{ data: sched }, { data: pending }, { data: asked }, { data: meet }, { data: cl }] = await Promise.all([
    db.from("pl_scheduled_workouts").select("id, source_day_id").eq("client_id", clientId).eq("scheduled_date", today),
    db.from("messenger_checkins").select("id")
      .eq("client_id", clientId).eq("status", "pending").is("occurrence_id", null)
      .gte("created_at", new Date(Date.now() - 4 * 86_400_000).toISOString()).limit(1),
    // the Nutrition Update rides on the same push: one line, never its own reminder
    db.from("messages").select("created_at").eq("client_id", clientId).gte("created_at", since14)
      .contains("attachments", JSON.stringify([{ kind: "form_request", form_id: NUTRITION_REQUEST_FORM_ID }]))
      .order("created_at", { ascending: false }).limit(1),
    db.from("pl_preps").select("event_date, weight_class, archived").eq("client_id", clientId).gte("event_date", today).order("event_date").limit(1),
    db.from("clients").select("user_id").eq("id", clientId).maybeSingle(),
  ]);
  let nutritionPending = false;
  const askedAt = (asked ?? [])[0]?.created_at as string | undefined;
  if (askedAt) {
    const { data: answered } = await db.from("nf_submissions").select("id").eq("client_id", clientId)
      .eq("form_id", NUTRITION_REQUEST_FORM_ID).neq("status", "in_progress").gte("submitted_at", askedAt).limit(1);
    nutritionPending = !(answered ?? []).length;
  }
  // meet week: a weigh-in line when nothing's been logged today or yesterday
  let weighIn = false;
  const m = ((meet ?? []) as any[]).find((p) => !p.archived) ?? null;
  if (m && cl?.user_id) {
    const { data: bw } = await db.from("progress_bodyweight").select("logged_date").eq("user_id", cl.user_id)
      .order("logged_date", { ascending: false }).limit(1);
    weighIn = weighInDue({ today, meetDate: m.event_date ?? null, weightClass: m.weight_class ?? null, lastWeighIn: (bw ?? [])[0]?.logged_date ?? null });
  }

  let workoutLine: string | null = null;
  const schedRows = (sched ?? []) as any[];
  if (schedRows.length) {
    const { data: done } = await db.from("pl_day_completions").select("scheduled_workout_id")
      .eq("client_id", clientId).in("scheduled_workout_id", schedRows.map((s) => s.id)).not("completed_at", "is", null);
    const doneIds = new Set(((done ?? []) as any[]).map((d) => d.scheduled_workout_id));
    const open = schedRows.filter((s) => !doneIds.has(s.id));
    if (open.length) {
      const { data: day } = await db.from("pl_days").select("title").eq("id", open[0].source_day_id).maybeSingle();
      const title = String(day?.title ?? "").trim().slice(0, 40);
      workoutLine = title ? `Today: ${title}` : "You've got a workout today";
    }
  }
  const body = digestBody(digestLines({ workout: workoutLine, checkinPending: (pending ?? []).length > 0, nutritionPending, weighInDue: weighIn }));
  if (!body) return null;
  return {
    title: "Today's Game Plan 💪",
    body: body.charAt(0).toUpperCase() + body.slice(1),
    url: workoutLine ? "/portal/workouts" : (pending ?? []).length || nutritionPending ? "/portal/messages" : weighIn ? "/portal/progress?action=weight" : "/portal/messages",
  };
}

async function staffDigest(db: any, uid: string, role: string, today: string) {
  let scope: string[] | null = null; // null = every client (admin)
  const { data: coach } = await db.from("coaches").select("id").eq("user_id", uid).maybeSingle();
  if (role !== "admin") {
    if (!coach) return null;
    const { data: mine } = await db.from("clients").select("id").eq("assigned_coach_id", coach.id).eq("archived", false);
    scope = ((mine ?? []) as any[]).map((c) => c.id);
    if (!scope.length) return null;
  }
  const inScope = (q: any) => (scope ? q.in("client_id", scope) : q);
  const now = new Date();
  const since7 = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const since3 = new Date(now.getTime() - 3 * 86_400_000).toISOString();

  const [{ data: due }, { data: plans }, { count: videos }, { count: reviews }, { data: blocks }, { data: onboarding }, { data: failed }, { data: msgs }, { count: weeklyReviews }, { data: missed }] = await Promise.all([
    inScope(db.from("nutrition_targets").select("client_id")
      .eq("status", "Active").not("end_date", "is", null).lte("end_date", addDays(today, 3))),
    inScope(db.from("nutrition_ai_plans").select("client_id").eq("status", "ready").is("applied_at", null)),
    inScope(db.from("lift_videos").select("id", { count: "exact", head: true }).eq("status", "New Upload")),
    inScope(db.from("submission_reviews").select("id", { count: "exact", head: true })
      .in("review_status", ["submitted", "needs_review", "draft_ready", "coach_editing"])),
    inScope(db.from("pl_blocks").select("client_id, end_date").eq("archived", false).gte("end_date", today)).limit(2000),
    (scope ? db.from("clients").select("id").in("id", scope) : db.from("clients").select("id").eq("archived", false))
      .eq("status", "New Client").lt("created_at", since3).limit(500),
    inScope(db.from("purchase_records").select("client_id").is("archived_at", null)
      .in("payment_status", ["Payment Failed", "Past Due", "Overdue"])).limit(500),
    inScope(db.from("messages").select("client_id, sender_role, created_at").eq("is_internal_note", false)
      .gte("created_at", since7).order("created_at", { ascending: false })).limit(2000),
    inScope(db.from("messenger_checkins").select("id", { count: "exact", head: true }).eq("task_type", "weekly_checkin")
      .eq("status", "completed").is("reviewed_at", null).gte("submitted_at", since7)),
    inScope(db.from("autopilot_decisions").select("client_id").eq("trigger", "scheduled")
      .eq("week_of", addDays(today, -7)).neq("status", "superseded").contains("settings", { repeated_miss: true })).limit(200),
  ]);
  const lastByClient = new Map<string, { sender_role: string | null; created_at: string }>();
  for (const m of (msgs ?? []) as any[]) if (!lastByClient.has(m.client_id)) lastByClient.set(m.client_id, m);

  // today's sessions and calls, for the coach's own diary
  let todayLine: string | null = null;
  if (coach?.id) {
    const { coachDayItems } = await import("@/lib/reminders/session-reminders.server");
    const { daySummary } = await import("@/lib/reminders/session-reminders");
    const { fmtClock } = await import("@/lib/schedule-time");
    const { data: pref } = await db.from("push_notification_preferences").select("timezone").eq("user_id", uid).maybeSingle();
    const tz = pref?.timezone || DEFAULT_TZ;
    todayLine = daySummary(await coachDayItems(db, coach.id, tz, today), (iso) => fmtClock(new Date(iso), tz))?.line ?? null;
  }

  const { coachDigest, programsEndingCount, unansweredCount } = await import("@/lib/reminders/coach-digest");
  return coachDigest({
    today: todayLine,
    checkInsToReview: (reviews ?? 0) + (weeklyReviews ?? 0),
    repeatedMisses: new Set((missed ?? []).map((r: any) => r.client_id)).size,
    programsEnding: programsEndingCount((blocks ?? []) as any[], today),
    onboardingIncomplete: ((onboarding ?? []) as any[]).length,
    failedPayments: new Set(((failed ?? []) as any[]).map((r) => r.client_id)).size,
    unansweredMessages: unansweredCount(lastByClient.values(), now),
    nutritionDue: new Set(((due ?? []) as any[]).map((r) => r.client_id)).size,
    nutritionPlansToApply: new Set(((plans ?? []) as any[]).map((r) => r.client_id)).size,
    liftVideos: videos ?? 0,
  });
}
