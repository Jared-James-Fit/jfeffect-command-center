import { PAIN_RULES } from "@/lib/pain/rules";
import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { ensureNextOccurrence } from "@/lib/action-centre.functions";
import { casualize } from "@/lib/coach-voice";
import { isCoachConsentMessage } from "@/lib/ai-consent/consent";
import { internalCheckinReply } from "@/lib/autopilot/internal-reply";
import { CHECKIN_TEXT_STYLE, prepareCheckinReply, replyKindFor, replyLengthRule } from "@/lib/autopilot/reply";
import { voicePromptForClient } from "@/lib/coach-voice.functions";
import { requestWindow } from "@/lib/checkin-coordination/your-week";
import { localDateISO, localHour } from "@/lib/schedule-time";
import { PROGRAM_CONTEXT_RULES, programContextText, publicProgramContext } from "@/lib/program-context";

export type MessengerCheckinTaskType = "weekly_checkin";

export type MessengerCheckinAnalysis = {
  /** Set on the stand-in written when the recap model didn't answer (`fallbackAnalysis`). */
  fallback?: boolean;
  source?: "in_app";
  reply_source?: "in_app" | null;
  summary: string;
  wins: string[];
  focus: string[];
  goals: string[];
  red_flags: string[];
  coach_notes: string[];
  suggested_response: string;
  urgency: "low" | "normal" | "high" | "urgent";
};

const taskSchema = z.enum(["weekly_checkin"]);

const ANSWER_LABELS: Record<MessengerCheckinTaskType, Record<string, string>> = {
  weekly_checkin: {
    week_rating: "Overall week",
    recovery_rating: "Recovery",
    weekly_note: "Weekly note",
    training_rating: "Training rating (1–5)",
    nutrition_rating: "Nutrition consistency rating (1–5)",
    recovery_flags: "Recovery / issues",
    pain_details: "Pain / injury details",
    digestion_symptoms: "Digestion: what's going on",
    digestion_timing: "Digestion: when",
    digestion_severity: "Digestion: how bad (1–5)",
    hunger_level: "Hunger (1–5)",
    cardio_issue: "Cardio: what happened",
    water_issue: "Water: what's getting in the way",
    win: "Biggest win",
    help: "Help or changes needed",
    next_week_goal: "Main goal for next week",
  },
};

const TASK_META: Record<MessengerCheckinTaskType, { title: string; body: string }> = {
  weekly_checkin: {
    title: "Weekly Check-In",
    body: "Your week is ready. See what you logged and send your coach a quick update.",
  },
};

function localDateInTimeZone(tz: string): string {
  return localDateISO(new Date(), tz);
}

/**
 * Duplicate-send guard for automated requests (manual coach requests have no
 * occurrence and are never blocked). Weekly: at most one per 4 days. Keep in sync with the SQL guard in
 * enqueue_due_messenger_checkins().
 */
export function automatedRequestAlreadySent(
  taskType: MessengerCheckinTaskType,
  today: string,
  priorRequestLocalDates: string[],
): boolean {
  return priorRequestLocalDates.some((d) => {
    const diff = dayDiff(d, today);
    return diff >= 0 && diff < 4;
  });
}

function localDateOf(iso: string, tz: string): string {
  return localDateISO(new Date(iso), tz);
}

function dayDiff(fromIso: string, toIso: string): number {
  const a = Date.parse(fromIso + "T00:00:00Z");
  const b = Date.parse(toIso + "T00:00:00Z");
  return Math.round((b - a) / 86_400_000);
}

async function adminClient(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

async function resolveClientAccess(
  supabase: any,
  userId: string,
  clientId: string,
): Promise<"admin" | "coach" | "client"> {
  const { data: isAdmin } = await supabase.rpc("has_role", {
    _user_id: userId,
    _role: "admin",
  });
  if (isAdmin === true) return "admin";

  const { data: client } = await supabase
    .from("clients")
    .select("id,user_id,assigned_coach_id")
    .eq("id", clientId)
    .maybeSingle();
  if (!client) throw new Error("Client not found.");
  if (client.user_id === userId) return "client";

  if (client.assigned_coach_id) {
    const { data: coach } = await supabase
      .from("coaches")
      .select("user_id")
      .eq("id", client.assigned_coach_id)
      .maybeSingle();
    if (coach?.user_id === userId) return "coach";
  }
  throw new Error("You do not have access to this check-in.");
}

async function automationSenderId(sb: any, clientId: string): Promise<string | null> {
  const { data: client } = await sb
    .from("clients")
    .select("assigned_coach_id")
    .eq("id", clientId)
    .maybeSingle();
  if (client?.assigned_coach_id) {
    const { data: coach } = await sb
      .from("coaches")
      .select("user_id")
      .eq("id", client.assigned_coach_id)
      .maybeSingle();
    if (coach?.user_id) return coach.user_id;
  }
  const { data: adminRole } = await sb
    .from("user_roles")
    .select("user_id")
    .eq("role", "admin")
    .limit(1)
    .maybeSingle();
  return adminRole?.user_id ?? null;
}

async function createRequest(
  sb: any,
  input: {
    clientId: string;
    taskType: MessengerCheckinTaskType;
    occurrenceId?: string | null;
    senderId?: string | null;
    note?: string | null;
  },
) {
  async function readOccurrenceCard() {
    const { data, error } = await sb.from("messenger_checkins")
      .select("id,request_message_id,status").eq("client_id", input.clientId)
      .eq("occurrence_id", input.occurrenceId).maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  }

  let checkin = input.occurrenceId ? await readOccurrenceCard() : null;
  const recovering = !!checkin;
  if (!checkin) {
    const { data, error } = await sb.from("messenger_checkins").insert({
      client_id: input.clientId,
      occurrence_id: input.occurrenceId ?? null,
      task_type: input.taskType,
      status: "pending",
      ai_status: "pending",
    }).select("id,request_message_id,status").single();
    if (error && (!input.occurrenceId || error.code !== "23505")) throw new Error(error.message);
    checkin = data ?? await readOccurrenceCard();
  }
  if (!checkin) throw new Error("Could not open the weekly check-in request.");
  if (checkin.request_message_id || checkin.status !== "pending") return checkin;

  const senderId = input.senderId ?? (await automationSenderId(sb, input.clientId));
  const meta = TASK_META[input.taskType];
  const requestBody = input.note?.trim()
    ? `${meta.body}\n\n${input.note.trim()}`
    : meta.body;
  const attachment = { kind: "checkin_request", checkin_submission_id: checkin.id };
  // PostgREST expects JSON text for JSONB array containment. A JS array becomes a Postgres array literal.
  const attachmentFilter = JSON.stringify([attachment]);
  const now = new Date().toISOString();
  const fields = {
    client_id: input.clientId,
    sender_id: senderId,
    sender_role: "admin",
    body: requestBody,
    attachments: [{
      ...attachment,
      type: "file",
      url: "",
      checkin_occurrence_id: input.occurrenceId ?? null,
      checkin_task_type: input.taskType,
      request_title: meta.title,
    }],
    message_type: "Check-In",
    is_internal_note: false,
    delivery_status: "sent",
    is_automated: !!input.occurrenceId && !input.senderId,
    sent_at: now,
    read_by_admin_at: now,
  };

  let message: { id: string } | null = null;
  if (recovering) {
    const { data, error } = await sb.from("messages").select("id").eq("client_id", input.clientId)
      .contains("attachments", attachmentFilter).eq("delivery_status", "sent").limit(1).maybeSingle();
    if (error) throw new Error(error.message);
    message = data;
  }
  if (!message && input.occurrenceId) {
    // The occurrence's unique check-in and stable message ID make recovery
    // safe even if two surfaces see the same unlinked request.
    const { error } = await sb.from("messages").upsert(
      { ...fields, id: input.occurrenceId }, { onConflict: "id", ignoreDuplicates: true },
    );
    if (error) throw new Error(error.message);
    const { data, error: confirmError } = await sb.from("messages").select("id")
      .eq("id", input.occurrenceId).eq("client_id", input.clientId)
      .contains("attachments", attachmentFilter).eq("delivery_status", "sent").maybeSingle();
    if (confirmError) throw new Error(confirmError.message);
    message = data;
  } else if (!message) {
    const { data, error } = await sb.from("messages").insert(fields).select("id").single();
    if (error) {
      await sb.from("messenger_checkins").delete().eq("id", checkin.id);
      throw new Error(error.message);
    }
    message = data;
  }
  if (!message) throw new Error("Could not confirm the Messenger request.");

  const { error: linkError } = await sb.from("messenger_checkins").update({
    request_message_id: message.id, updated_at: now,
  }).eq("id", checkin.id).is("request_message_id", null);
  if (linkError) throw new Error(linkError.message);

  return { ...checkin, request_message_id: message.id };
}

/** Server-only: used by the admin Requests tracker to re-send a check-in. */
export { createRequest as createMessengerCheckinRequest };

export const ensureDueMessengerCheckins = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { clientId?: string }) =>
    z.object({ clientId: z.string().uuid().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    let clientId = data.clientId;
    if (!clientId) {
      const { data: client } = await context.supabase
        .from("clients")
        .select("id")
        .eq("user_id", context.userId)
        .maybeSingle();
      clientId = client?.id;
    }
    if (!clientId) return { ok: false as const, created: 0 };
    // check-ins come from a coach: none for a JF member
    const { data: tierRow } = await context.supabase.from("clients").select("service_tier, archived, archived_at, deactivated_at, portal_access_disabled, status")
      .eq("id", clientId).maybeSingle();
    if (!tierRow || tierRow.service_tier !== "coaching" || tierRow.archived || tierRow.archived_at
      || tierRow.deactivated_at || tierRow.portal_access_disabled
      || /^(archived|deactivated|deleted|pending deletion|paused)$/i.test(tierRow.status ?? "")) {
      return { ok: false as const, created: 0 };
    }

    const actor = await resolveClientAccess(context.supabase, context.userId, clientId);
    if (actor !== "client" && actor !== "admin" && actor !== "coach") {
      return { ok: false as const, created: 0 };
    }

    const sb = await adminClient();
    const { data: occurrences } = await sb
      .from("client_task_occurrences")
      .select("id,task_type,due_local_date,client_tz,status")
      .eq("client_id", clientId)
      .in("task_type", ["weekly_checkin"])
      .not("status", "in", "(completed,skipped)")
      .order("due_at_utc", { ascending: true })
      .limit(8);

    const { hasWeeklyCoaching, onCheckinVacation } = await import("@/lib/checkin-coordination/your-week.server");
    let created = 0;
    let weeklyAllowed: boolean | undefined;
    for (const occ of occurrences ?? []) {
      const taskType = occ.task_type as MessengerCheckinTaskType;
      const today = localDateInTimeZone(occ.client_tz || "UTC");
      // Never backfill old/overdue requests. Weekly check-ins are due Sunday
      // night but surface on Friday so clients have the full weekend to submit.
      const dueNow = requestWindow(occ.due_local_date, today, localHour(new Date(), occ.client_tz || "UTC"));
      if (!dueNow) continue;
      weeklyAllowed ??= await hasWeeklyCoaching(sb, clientId);
      if (!weeklyAllowed || await onCheckinVacation(sb, clientId, today)) continue;

      const { data: existing } = await sb
        .from("messenger_checkins")
        .select("id,status,request_message_id")
        .eq("occurrence_id", occ.id)
        .maybeSingle();
      if (existing?.request_message_id || (existing && existing.status !== "pending")) continue;

      const { data: prior } = await sb
        .from("messenger_checkins")
        .select("created_at")
        .eq("client_id", clientId)
        .eq("task_type", taskType)
        .neq("status", "superseded")
        .not("request_message_id", "is", null)
        .gte("created_at", new Date(Date.now() - 40 * 86_400_000).toISOString());
      const priorDates = (prior ?? []).map((p: any) =>
        localDateOf(p.created_at, occ.client_tz || "UTC"),
      );
      if (automatedRequestAlreadySent(taskType, today, priorDates)) continue;

      await createRequest(sb, {
        clientId,
        taskType,
        occurrenceId: occ.id,
      });
      created++;
    }
    return { ok: true as const, created };
  });

export const sendMessengerCheckinRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: {
    clientId: string;
    taskType: MessengerCheckinTaskType;
    note?: string | null;
  }) =>
    z.object({
      clientId: z.string().uuid(),
      taskType: taskSchema,
      note: z.string().max(500).nullish(),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const actor = await resolveClientAccess(context.supabase, context.userId, data.clientId);
    if (actor === "client") throw new Error("Coach access required.");
    const sb = await adminClient();
    const created = await createRequest(sb, {
      clientId: data.clientId,
      taskType: data.taskType,
      senderId: context.userId,
      note: data.note ?? null,
    });
    const { notifyAppEvent } = await import("@/lib/push/app-events.server");
    await notifyAppEvent(sb, "checkin_requested", {
      clientId: data.clientId,
      sourceId: created.id,
      actorUserId: context.userId,
    });
    return created;
  });

function coachRecap(row: any) {
  // Consent failures from older clients have a local recap, without another model call.
  if (row.status === "completed" && row.ai_status === "failed" && isCoachConsentMessage(row.ai_error)) {
    return inAppRecap(row.task_type, row.answers ?? {});
  }
  return { ai_analysis: row.ai_analysis, ai_status: row.ai_status, ai_error: row.ai_error };
}

const checkinRead = z.object({
  submissionId: z.string().uuid(),
  linkedWorkClientId: z.string().uuid().optional(),
  linkedWorkMessageId: z.string().uuid().optional(),
}).refine((input) => !!input.linkedWorkClientId === !!input.linkedWorkMessageId, {
  message: "Work check-ins must be opened from their message.",
});

async function readWorkCheckin(
  context: Parameters<typeof import("./linked-inbox.server").linkedStaffFor>[0],
  clientId: string,
  messageId: string,
  submissionId: string,
) {
  const { linkedCoachingWork } = await import("./coaching-work-access.server");
  const { assertWorkChat } = await import("./linked-inbox.server");
  const { db } = await linkedCoachingWork(context);
  const client = await assertWorkChat(db, clientId);
  const [message, checkin] = await Promise.all([
    db.from("messages").select("attachments,sender_role,sender_id")
      .eq("id", messageId).eq("client_id", clientId).eq("is_internal_note", false)
      .is("deleted_at", null).in("delivery_status", ["sent", "sending"]).maybeSingle(),
    db.from("messenger_checkins")
      .select("id,client_id,task_type,request_message_id,status,submitted_at,answers,reviewed_at,reviewed_via,ai_status,ai_analysis,ai_error")
      .eq("id", submissionId).eq("client_id", clientId).eq("task_type", "weekly_checkin").maybeSingle(),
  ]);
  if (message.error || checkin.error) throw new Error("Could not load the check-in.");
  const row = checkin.data;
  const card = message.data;
  const unavailable = "This check-in is unavailable in this conversation.";
  if (!row || !card || !Array.isArray(card.attachments)) throw new Error(unavailable);

  // Historic submissions often have their own message UUID. The attachment binds them to this
  // response. Requests have a back-reference recorded when the coach's card was sent.
  const attached = card.attachments.some((attachment: any) => {
    if (attachment?.checkin_submission_id !== row.id ||
        (attachment.checkin_task_type && attachment.checkin_task_type !== row.task_type)) return false;
    if (attachment.kind === "checkin_request") {
      return card.sender_role === "admin" && row.request_message_id === messageId;
    }
    return attachment.kind === "checkin_submission" && row.status === "completed" &&
      card.sender_role === "client" && !!client.user_id && card.sender_id === client.user_id;
  });
  if (!attached) throw new Error(unavailable);

  const completed = row.status === "completed";
  const recap = coachRecap(row);
  const analysis = completed ? recap.ai_analysis : null;
  return {
    id: row.id, client_id: row.client_id, status: row.status, submitted_at: row.submitted_at,
    reviewed_at: row.reviewed_at, reviewed_via: row.reviewed_via, answers: completed ? row.answers : {},
    ai_status: completed ? recap.ai_status : null,
    ai_analysis: analysis ? {
      summary: analysis.summary, fallback: analysis.fallback, source: analysis.source, reply_source: analysis.reply_source,
      wins: analysis.wins, focus: analysis.focus, goals: analysis.goals, red_flags: analysis.red_flags,
      suggested_response: analysis.suggested_response,
    } : null,
  };
}

export const getMessengerCheckin = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: z.input<typeof checkinRead>) => checkinRead.parse(d))
  .handler(async ({ data, context }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    if (data.linkedWorkClientId && data.linkedWorkMessageId) {
      return readWorkCheckin(context, data.linkedWorkClientId, data.linkedWorkMessageId, data.submissionId);
    }
    const { data: row, error } = await context.supabase
      .from("messenger_checkins")
      .select("*")
      .eq("id", data.submissionId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) throw new Error("Check-in not found.");
    const actor = await resolveClientAccess(context.supabase, context.userId, row.client_id);
    if (actor === "client") {
      const { id, client_id, status, answers, submitted_at } = row;
      return { id, client_id, status, answers, submitted_at, ai_analysis: null, ai_status: null };
    }
    return { ...row, ...coachRecap(row) };
  });

export const getMessengerYourWeek = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { submissionId: string }) => z.object({ submissionId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase.from("messenger_checkins")
      .select("client_id,occurrence_id,created_at").eq("id", data.submissionId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) return null;
    await resolveClientAccess(context.supabase, context.userId, row.client_id);
    const { loadYourWeek } = await import("@/lib/checkin-coordination/your-week.server");
    return loadYourWeek(context.supabase, row);
  });

function isoDateAdd(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function isoWeekMonday(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.getUTCDay(); // Sun=0 ... Sat=6
  const offset = (day + 6) % 7;
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}

function normalizeWeight(value: number, unit: string, targetUnit: string): number {
  if (unit === targetUnit) return value;
  return unit === "kg" ? value * 2.2046226 : value / 2.2046226;
}

async function buildContextSnapshot(
  sb: any,
  clientId: string,
  opts?: { dueLocalDate?: string | null; clientTz?: string | null; anchorAt?: string | null },
) {
  const { data: client, error: clientError } = await sb
    .from("clients")
    .select("id,user_id,full_name,preferred_weight_unit,timezone,committed_training_days,committed_training_frequency")
    .eq("id", clientId)
    .maybeSingle();
  if (clientError) throw new Error(clientError.message);
  if (!client?.user_id) return { client_name: client?.full_name ?? null };

  // Weekly check-ins summarize the scheduled training period ending on the
  // check-in due date. A rolling 7-day completion count can leak a prior
  // Sunday's workout into a Saturday check-in and overstate adherence.
  const tz = opts?.clientTz || client.timezone || "UTC";
  const contextDate = localDateInTimeZone(tz);
  const anchor = opts?.anchorAt ? new Date(opts.anchorAt) : null;
  const periodEnd = opts?.dueLocalDate || (anchor && Number.isFinite(anchor.getTime()) ? localDateISO(anchor, tz) : contextDate);
  const periodStart = isoWeekMonday(periodEnd);
  const periodThrough = contextDate < periodEnd ? contextDate : periodEnd;

  // Redo is historical, not a rolling window relative to when the coach clicks.
  const bwEnd = periodThrough;
  const bwStart = isoDateAdd(bwEnd, -13);
  const currentBwStart = isoDateAdd(bwEnd, -6);
  const previousBwEnd = isoDateAdd(bwEnd, -7);

  const [
    { data: bw, error: bwError },
    { data: completions, error: completionsError },
    { data: canonicalScheduled, error: scheduleError },
  ] = await Promise.all([
    sb
      .from("progress_bodyweight")
      .select("logged_date,weight_value,weight_unit")
      .eq("user_id", client.user_id)
      .gte("logged_date", bwStart)
      .lte("logged_date", bwEnd)
      .order("logged_date", { ascending: true }),
    sb
      .from("pl_day_completions")
      .select("id,day_id,scheduled_workout_id,completed_at")
      .eq("client_id", clientId)
      .gte("completed_at", `${isoDateAdd(periodStart, -7)}T00:00:00Z`)
      .lte("completed_at", `${isoDateAdd(periodEnd, 7)}T23:59:59Z`),
    sb
      .from("pl_scheduled_workouts")
      .select("id,source_day_id,scheduled_date")
      .eq("client_id", clientId)
      .gte("scheduled_date", periodStart)
      .lte("scheduled_date", periodThrough)
      .order("scheduled_date", { ascending: true }),
  ]);

  for (const error of [bwError, completionsError, scheduleError]) {
    if (error) throw new Error(error.message);
  }

  // An old check-in may be corrected much later. Read its actual instance IDs
  // regardless of when the completion was entered, rather than losing those
  // records to the bounded timestamp query above.
  const canonicalIds = (canonicalScheduled ?? []).map((r: any) => r.id);
  const linked = canonicalIds.length
    ? await sb.from("pl_day_completions")
        .select("id,day_id,scheduled_workout_id,completed_at")
        .eq("client_id", clientId)
        .in("scheduled_workout_id", canonicalIds)
        .not("completed_at", "is", null)
    : { data: [], error: null };
  if (linked.error) throw new Error(linked.error.message);
  const completionRows = Array.from(new Map<string, any>(
    [...(completions ?? []), ...(linked.data ?? [])].map((r: any) => [r.id, r]),
  ).values());
  const scheduledIds = Array.from(new Set(
    completionRows.map((r: any) => r.scheduled_workout_id).filter(Boolean),
  ));
  const dayIds = Array.from(new Set(
    completionRows.map((r: any) => r.day_id).filter(Boolean),
  ));

  const [{ data: completionSchedules, error: completionScheduleError }, { data: completionDays, error: completionDayError }] = await Promise.all([
    scheduledIds.length
      ? sb.from("pl_scheduled_workouts").select("id,scheduled_date").in("id", scheduledIds)
      : Promise.resolve({ data: [], error: null }),
    dayIds.length
      ? sb.from("pl_days").select("id,scheduled_date").in("id", dayIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  for (const error of [completionScheduleError, completionDayError]) {
    if (error) throw new Error(error.message);
  }

  const scheduledDateById = new Map<string, string>(
    (completionSchedules ?? []).map((r: any) => [r.id, r.scheduled_date] as [string, string]),
  );
  const dayDateById = new Map<string, string>(
    (completionDays ?? []).map((r: any) => [r.id, r.scheduled_date] as [string, string]),
  );

  const completedKeys = new Set<string>();
  const completedDates = new Set<string>();
  const canonicalByDay = new Map<string, any[]>();
  for (const scheduled of canonicalScheduled ?? []) {
    const list = canonicalByDay.get(scheduled.source_day_id) ?? [];
    list.push(scheduled);
    canonicalByDay.set(scheduled.source_day_id, list);
  }
  for (const row of completionRows) {
    if (!row.completed_at) continue;
    const scheduledDate = row.scheduled_workout_id
      ? scheduledDateById.get(row.scheduled_workout_id)
      : dayDateById.get(row.day_id) || localDateISO(new Date(row.completed_at), tz);
    if (!scheduledDate || scheduledDate < periodStart || scheduledDate > periodThrough) continue;
    // Count one workout only once even if both a canonical completion and an
    // old unlinked day-completion record refer to it. Never guess between
    // multiple instances or count a partial/in-progress log as finished.
    const matching = row.scheduled_workout_id ? [] : (canonicalByDay.get(row.day_id) ?? [])
      .filter((s: any) => s.scheduled_date === scheduledDate);
    const key = row.scheduled_workout_id ? `sw:${row.scheduled_workout_id}`
      : matching.length === 1 ? `sw:${matching[0].id}` : `day:${row.day_id}`;
    completedKeys.add(key);
    completedDates.add(scheduledDate);
  }

  let plannedKeys = new Set<string>((canonicalScheduled ?? []).map((r: any) => `sw:${r.id}`));
  let plannedWorkouts = plannedKeys.size;
  let scheduleSource: "canonical" | "legacy" | "committed-frequency" | "none" =
    plannedWorkouts > 0 ? "canonical" : "none";

  // Include standalone training blocks as well as competition prep blocks.
  // The client_id is canonical and does not require an active meet prep.
  if (plannedWorkouts === 0) {
    const { data: blocks, error: blocksError } = await sb
      .from("pl_blocks")
      .select("id")
      .eq("client_id", clientId)
      .eq("client_visible", true);
    if (blocksError) throw new Error(blocksError.message);
    const blockIds = (blocks ?? []).map((r: any) => r.id);
    if (blockIds.length) {
        const { data: weeks, error: weeksError } = await sb
          .from("pl_weeks")
          .select("id")
          .in("block_id", blockIds);
        if (weeksError) throw new Error(weeksError.message);
        const weekIds = (weeks ?? []).map((r: any) => r.id);

        if (weekIds.length) {
          const { data: days, error: daysError } = await sb
            .from("pl_days")
            .select("id,scheduled_date")
            .in("week_id", weekIds)
            .eq("archived", false)
            .is("deleted_at", null)
            .gte("scheduled_date", periodStart)
            .lte("scheduled_date", periodThrough);
          if (daysError) throw new Error(daysError.message);
          plannedKeys = new Set<string>((days ?? []).map((r: any) => `day:${r.id}`));
          plannedWorkouts = plannedKeys.size;
          if (plannedWorkouts > 0) {
            scheduleSource = "legacy";
            // A coach can correct an old workout after its check-in was sent.
            // Re-read the exact historical prescriptions without a log-date cutoff.
            const legacy = await sb.from("pl_day_completions")
              .select("id,day_id,completed_at,scheduled_workout_id")
              .eq("client_id", clientId)
              .in("day_id", (days ?? []).map((r: any) => r.id))
              .is("scheduled_workout_id", null)
              .not("completed_at", "is", null);
            if (legacy.error) throw new Error(legacy.error.message);
            const dates = new Map<string, string>((days ?? []).map((d: any) => [d.id, d.scheduled_date]));
            for (const done of legacy.data ?? []) {
              if (!done.completed_at || !dates.has(done.day_id)) continue;
              completedKeys.add(`day:${done.day_id}`);
              completedDates.add(dates.get(done.day_id)!);
            }
          }
        }
      }
  }

  // Last-resort context only. We never use this to overwrite a real schedule.
  if (periodThrough === periodEnd && plannedWorkouts === 0 && Number(client.committed_training_frequency) > 0) {
    plannedWorkouts = Number(client.committed_training_frequency);
    scheduleSource = "committed-frequency";
  }

  // Adherence is the intersection of the planned and completed identities,
  // not two unrelated counts that happen to match. Extras never cover a miss.
  const verifiedSchedule = scheduleSource === "canonical" || scheduleSource === "legacy";
  const completedPlanned = verifiedSchedule
    ? [...plannedKeys].filter((key) => completedKeys.has(key)).length
    : completedKeys.size;

  const weights = (bw ?? []).map((r: any) => ({
    date: r.logged_date,
    value: Number(r.weight_value),
    unit: r.weight_unit,
  }));
  const latest = weights.length ? weights[weights.length - 1] : null;
  const targetUnit = latest?.unit || client.preferred_weight_unit || "lb";

  function averageFor(from: string, to: string): number | null {
    const vals = weights
      .filter((w: any) => w.date >= from && w.date <= to)
      .map((w: any) => normalizeWeight(w.value, w.unit, targetUnit))
      .filter((v: number) => Number.isFinite(v));
    if (!vals.length) return null;
    return Number((vals.reduce((a: number, b: number) => a + b, 0) / vals.length).toFixed(1));
  }

  const currentAvg = averageFor(currentBwStart, bwEnd);
  const previousAvg = averageFor(bwStart, previousBwEnd);
  const avgChange =
    currentAvg != null && previousAvg != null
      ? Number((currentAvg - previousAvg).toFixed(1))
      : null;

  return {
    client_name: client.full_name ?? null,
    checkin_period_start: periodStart,
    checkin_period_end: periodEnd,
    checkin_data_through: periodThrough,
    planned_workouts_this_checkin_period: plannedWorkouts || null,
    completed_workouts_this_checkin_period: completedPlanned,
    additional_completed_workouts_this_checkin_period: verifiedSchedule ? completedKeys.size - completedPlanned : null,
    workout_adherence_this_checkin_period:
      plannedWorkouts > 0 ? `${completedPlanned}/${plannedWorkouts}` : null,
    completed_workout_dates_this_checkin_period: Array.from(completedDates).sort(),
    workout_schedule_source: scheduleSource,
    committed_training_days: client.committed_training_days ?? null,
    committed_training_frequency: client.committed_training_frequency ?? null,
    bodyweight_latest: latest,
    bodyweight_7d_average: currentAvg,
    bodyweight_previous_7d_average: previousAvg,
    bodyweight_7d_average_change: avgChange,
    bodyweight_unit: targetUnit,
  };
}

/** Read the original check-in's dated records again, without re-running any
 * assessments, nutrition updates or coaching actions. Server only. */
export async function refreshCheckinContextSnapshot(sb: any, row: any) {
  const { data: occurrence, error } = row.occurrence_id
    ? await sb.from("client_task_occurrences").select("due_local_date,client_tz")
        .eq("id", row.occurrence_id).eq("client_id", row.client_id).maybeSingle()
    : { data: null, error: null };
  if (error) throw new Error(error.message);
  return buildContextSnapshot(sb, row.client_id, {
    dueLocalDate: occurrence?.due_local_date ?? null,
    clientTz: occurrence?.client_tz ?? null,
    anchorAt: row.created_at ?? row.submitted_at ?? null,
  });
}

function answerText(taskType: MessengerCheckinTaskType, answers: Record<string, unknown>): string {
  const labels = ANSWER_LABELS[taskType];
  return Object.entries(answers)
    .filter(([, v]) => v !== null && v !== undefined && v !== "" && (!Array.isArray(v) || v.length > 0))
    .map(([k, v]) => `${labels[k] ?? k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`)
    .join("\n");
}

/** The stand-in recap's summary (older stand-ins carry only this, no `fallback` flag). */
export const FALLBACK_RECAP_SUMMARY = "Client check-in received. Review the answers below before replying.";

/** The stand-in kept while there's no AI recap (flagged, or an older one by its summary). */
export function isStandInRecap(a: any): boolean {
  if (!a || typeof a !== "object") return false;
  return a.fallback === true || String(a.summary ?? "").startsWith(FALLBACK_RECAP_SUMMARY);
}

function fallbackAnalysis(
  taskType: MessengerCheckinTaskType,
  answers: Record<string, any>,
): MessengerCheckinAnalysis {
  const wins: string[] = [];
  const focus: string[] = [];
  const redFlags: string[] = [];
  const goals: string[] = [];

  if (answers.win) wins.push(String(answers.win));
  const ratingPairs =
    taskType === "weekly_checkin"
      ? [
          ["Training", Number(answers.training_rating)],
          ["Nutrition", Number(answers.nutrition_rating)],
        ] as const
      : [
          ["Nutrition", Number(answers.nutrition_rating)],
          ["Training energy", Number(answers.training_energy)],
        ] as const;
  for (const [label, value] of ratingPairs) {
    if (!Number.isInteger(value) || value < 1 || value > 5) continue;
    if (value >= 4) wins.push(`${label} was strong.`);
    if (value <= 2) focus.push(`${label} needs attention.`);
  }
  const flags = Array.isArray(answers.recovery_flags) ? answers.recovery_flags : [];
  for (const f of flags) {
    if (f !== "All good") focus.push(String(f));
  }
  if (flags.includes("Pain / injury")) {
    redFlags.push(answers.pain_details ? `Pain / injury: ${answers.pain_details}` : "Pain / injury reported.");
  }
  const goal = answers.next_week_goal || answers.goal;
  if (goal) goals.push(String(goal));
  const help = answers.help || answers.hardest || answers.food_changes || answers.weekly_note;
  if (answers.recovery_rating === "Struggling") focus.push("Recovery needs attention.");
  if (help) focus.push(String(help));

  return {
    // the recap model didn't answer: a stand-in built from their answers (never a reply to send as it is)
    fallback: true,
    summary: FALLBACK_RECAP_SUMMARY,
    wins: wins.slice(0, 3),
    focus: Array.from(new Set(focus)).slice(0, 4),
    goals: goals.slice(0, 3),
    red_flags: redFlags,
    coach_notes: [],
    // never a reply: a templated "good update…" read as the AI's and could be sent as it is
    suggested_response: "",
    urgency: redFlags.length ? "high" : "normal",
  };
}

/** Private recap and editable reply grounded in the submitted answers. */
export function inAppRecap(taskType: MessengerCheckinTaskType, answers: Record<string, unknown>, current?: string) {
  const analysis = fallbackAnalysis(taskType, answers);
  return {
    ai_status: "ready" as const,
    ai_error: null,
    ai_analysis: {
      ...analysis,
      fallback: false,
      source: "in_app",
      summary: "Check-in recap from submitted answers.",
      suggested_response: internalCheckinReply({ answers, current }),
    } satisfies MessengerCheckinAnalysis,
  };
}

/** Why a recap couldn't be written, in the coach's words (never the raw API body). */
export type RecapFailure = { kind: string; words: string };

/**
 * A model's recap, or why there isn't one. Every field the card leads with must be the model's
 * own: an answer missing its summary or its reply is a failed recap, never one filled in from
 * the stand-in (a part-template reply once passed for an AI one). Pure.
 */
export function readRecapAnswer(text: string): { analysis: Omit<MessengerCheckinAnalysis, "fallback"> } | { failure: "answer" } {
  const stripped = (text ?? "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  let parsed: any = null;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    const match = stripped.match(/\{[\s\S]*\}/);
    if (match) {
      try { parsed = JSON.parse(match[0]); } catch {}
    }
  }
  const summary = typeof parsed?.summary === "string" ? parsed.summary.trim() : "";
  const reply = typeof parsed?.suggested_response === "string" ? parsed.suggested_response.trim() : "";
  if (!parsed || typeof parsed !== "object" || !summary || !reply) return { failure: "answer" };
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String).filter((x) => x.trim()).slice(0, 5) : []);
  return {
    analysis: {
      summary,
      wins: list(parsed.wins),
      focus: list(parsed.focus),
      goals: list(parsed.goals),
      red_flags: list(parsed.red_flags),
      coach_notes: list(parsed.coach_notes),
      suggested_response: casualize(reply),
      urgency: ["low", "normal", "high", "urgent"].includes(parsed.urgency) ? parsed.urgency : "normal",
    },
  };
}

async function generateAnalysis(
  sb: any,
  taskType: MessengerCheckinTaskType,
  answers: Record<string, unknown>,
  contextSnapshot: Record<string, unknown>,
  clientId: string,
  programText = "",
  weightText = "",
  painText = "",
  autopilotText = "",
): Promise<{ analysis: MessengerCheckinAnalysis; failure: RecapFailure | null; model: string | null; usage?: { input: number | null; output: number | null } }> {
  const fallback = fallbackAnalysis(taskType, answers as any);
  const { classifyAiError, aiFailureWords } = await import("@/lib/ai/ai-errors");
  try {
    const [{ data: globalCfg }, voice, lifeText] = await Promise.all([
      sb.from("global_ai_config").select("*").limit(1).maybeSingle(),
      // Jared's voice for this client (Admin → My Voice), with his private relationship to them as tone only.
      voicePromptForClient(sb, clientId),
      // their own work & lifestyle profile (client-facing only: the suggested reply is sent to them)
      clientId ? import("@/lib/client-context/load.server").then((m) => m.clientContextText(sb, clientId, "client_facing")).catch(() => null) : Promise.resolve(null),
    ]);
    const { askRoute } = await import("@/lib/ai/route-call.server");

    const system = [
      "You help a strength and nutrition coach review a client check-in.",
      "Use only the supplied answers and app context. Do not invent facts.",
      "Workout counts in APP CONTEXT are authoritative. Never infer a workout count from a 1–5 rating or from qualitative text like 'all my workouts'.",
      "Absent ratings or flags are unknown. A symptom selected without details is still a client-reported concern.",
      "Summarize only checkin_period_start through checkin_data_through (or checkin_period_end if no through date). Do not treat later scheduled sessions as missed.",
      "If planned_workouts_this_checkin_period and completed_workouts_this_checkin_period are present, use those exact numbers. Never substitute committed_training_frequency for a real scheduled count.",
      "A training_rating of 5 means the client rated training 5/5; it does NOT mean five workouts.",
      "bodyweight_latest versus bodyweight_7d_average is not a trend. Only call weight up/down if bodyweight_7d_average_change is explicitly present.",
      "Be concise and practical. Do not diagnose medical conditions.",
      "A red flag means something the coach should notice or ask about, not a medical diagnosis.",
      "Pain/injury, unusually poor recovery, very low sleep/energy, major adherence problems, or a direct request for help should be surfaced clearly.",
      "The suggested response acknowledges one meaningful win or concern, gives the most useful next step and addresses important safety concerns or requests for help. Keep other metrics in the coach-facing recap.",
      replyLengthRule(taskType === "weekly_checkin" ? "weekly" : "quick"),
      autopilotText ? "AUTOPILOT ASSESSMENT is the coach's decision for this week, made from the same records: the reply agrees with it, never promises a change it doesn't make, and describes pending review in the sending coach\u0027s first person (e.g. I\u0027ll review it before making any changes)." : "",
      globalCfg?.brand_voice ? `BRAND VOICE: ${globalCfg.brand_voice}` : "",
      globalCfg?.tone ? `TONE: ${globalCfg.tone}` : "",
      programText ? PROGRAM_CONTEXT_RULES : "",
      weightText
        ? "WEIGHT MANAGEMENT is computed from their records: use its numbers for bodyweight, cardio, water and digestion, never your own. Don't promise a calorie, cardio or water change: say I'll take a look before making any changes (every change needs approval). Never suggest dehydration, water loading, sodium tricks or a crash cut. Digestion it flags for a doctor goes in red_flags."
        : "",
      painText ? PAIN_RULES : "",
      painText
        ? "Pain in the suggested response: only when PAIN HISTORY shows something worth saying (recurring, worse, limiting, severe or a warning sign), in a sentence or two, specific to the place and what it came up on, the way the coach talks; nothing for a one-off mild soreness. Anything flagged for the coach also goes in coach_notes."
        : "",
      voice,
      CHECKIN_TEXT_STYLE,
      "Return ONLY JSON matching:",
      '{"summary":string,"wins":string[],"focus":string[],"goals":string[],"red_flags":string[],"coach_notes":string[],"suggested_response":string,"urgency":"low"|"normal"|"high"|"urgent"}',
    ].filter(Boolean).join("\n\n");

    // The program goes in as readable lines, not inside the JSON dump.
    const { program: _program, ...appContext } = contextSnapshot as Record<string, unknown>;
    const prompt = [
      `CHECK-IN TYPE: ${TASK_META[taskType].title}`,
      "",
      "CLIENT ANSWERS:",
      answerText(taskType, answers),
      "",
      "APP CONTEXT (supporting context only):",
      JSON.stringify(appContext),
      "",
      ...(programText ? ["PROGRAM CONTEXT:", programText, ""] : []),
      ...(weightText ? [weightText, ""] : []),
      ...(painText ? [painText, ""] : []),
      ...(lifeText ? [lifeText, ""] : []),
      ...(autopilotText ? [autopilotText, ""] : []),
      "Produce a coach-facing recap and suggested reply.",
    ].join("\n");

    // the coach_write route (routing.ts): GPT-5 mini, then GPT-5.5, on the OpenAI key
    let lastModel: string | null = null;
    let inputTokens = 0, outputTokens = 0;
    let hasInput = false, hasOutput = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await askRoute("coach_write", {
        system,
        prompt: attempt ? prompt + "\n\nThe previous output was not a usable short first-person text. Return the grounded recap with a concise client-facing reply, no report labels or lists. Preserve important safety concerns and blank lines." : prompt,
        timeoutMs: 45_000, tag: "checkin_recap",
      }, { sb, scope: { clientId }, openaiOnly: true });
      lastModel = result.model;
      if (result.usage?.input != null) { inputTokens += result.usage.input; hasInput = true; }
      if (result.usage?.output != null) { outputTokens += result.usage.output; hasOutput = true; }
      const read = readRecapAnswer(result.text ?? "");
      if ("failure" in read) continue;
      const kind = replyKindFor({
        taskType,
        redFlags: read.analysis.red_flags.length,
        protectedDecision: /PROTECTED|INTERVENE/.test(autopilotText),
        helpAsked: !!String((answers as any).help ?? "").trim(),
      });
      const suggested_response = prepareCheckinReply(read.analysis.suggested_response, kind);
      if (!suggested_response) continue;
      return { analysis: { ...read.analysis, suggested_response }, failure: null, model: result.model, usage: { input: hasInput ? inputTokens : null, output: hasOutput ? outputTokens : null } };
    }
    return { analysis: fallback, failure: { kind: "answer", words: aiFailureWords("answer") }, model: lastModel, usage: { input: hasInput ? inputTokens : null, output: hasOutput ? outputTokens : null } };
  } catch (e) {
    const { aiFallbackReason } = await import("@/lib/ai-consent/execution.server");
    if (aiFallbackReason(e)) throw e;
    const kind = classifyAiError(e);
    return { analysis: fallback, failure: { kind, words: aiFailureWords(kind) }, model: null };
  }
}

export const submitMessengerCheckin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { submissionId: string; answers: Record<string, unknown> }) =>
    z.object({
      submissionId: z.string().uuid(),
      answers: z.record(z.string(), z.unknown()),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const sb = await adminClient();
    const { data: row, error } = await sb
      .from("messenger_checkins")
      .select("*")
      .eq("id", data.submissionId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) throw new Error("Check-in not found.");

    const actor = await resolveClientAccess(context.supabase, context.userId, row.client_id);
    if (actor !== "client") throw new Error("This check-in must be submitted by the client.");
    const alreadySubmitted = row.status === "completed";
    if (row.status === "superseded") {
      throw new Error("This check-in was replaced by a newer one — use the latest check-in in your chat.");
    }

    const taskType = row.task_type as MessengerCheckinTaskType;
    const { data: occurrence } = row.occurrence_id
      ? await sb.from("client_task_occurrences").select("*").eq("id", row.occurrence_id).maybeSingle()
      : { data: null };
    const analysis = fallbackAnalysis(taskType, data.answers);
    const submittedAt = new Date().toISOString();
    let saved = row;
    let first = false;
    if (!alreadySubmitted) {
      const { data: updated, error: saveError } = await sb.from("messenger_checkins")
        .update({
          answers: data.answers,
          ai_analysis: analysis,
          ai_status: "pending",
          ai_error: null,
          status: "completed",
          submitted_at: submittedAt,
          updated_at: submittedAt,
        })
        .eq("id", row.id)
        .eq("status", "pending")
        .select("id, client_id, status, answers, submitted_at, nutrition_submission_id")
        .maybeSingle();
      if (saveError) throw new Error(saveError.message);
      first = !!updated;
      saved = updated;
      if (!saved) {
        const { data: persisted, error: readError } = await sb.from("messenger_checkins")
          .select("id, client_id, status, answers, submitted_at, nutrition_submission_id")
          .eq("id", row.id).maybeSingle();
        if (readError) throw new Error(readError.message);
        saved = persisted;
      }
    }
    if (saved?.status !== "completed" || !saved.submitted_at) {
      throw new Error("This check-in is no longer open. Open the latest check-in in Messenger.");
    }
    const now = saved.submitted_at;
    const answers = saved.answers ?? {};

    // Older submissions can have a different message ID. A new one uses the
    // check-in's UUID so that an interrupted request or concurrent retry can
    // confirm the same message without inserting another copy.
    const attachment = { kind: "checkin_submission", checkin_submission_id: row.id };
    const attachmentFilter = JSON.stringify([attachment]);
    const { data: priorMessage, error: readMessageError } = !first
      ? await sb.from("messages").select("id").eq("client_id", row.client_id)
        .contains("attachments", attachmentFilter).limit(1).maybeSingle()
      : { data: null, error: null };
    if (readMessageError) throw new Error(readMessageError.message);
    const meta = TASK_META[taskType];
    const message = priorMessage ?? await (async () => {
      const { error: messageError } = await sb.from("messages").upsert({
        id: row.id,
        client_id: row.client_id,
        sender_id: context.userId,
        sender_role: "client",
        body: `${meta.title} complete`,
        attachments: [{ ...attachment, type: "file", url: "", checkin_task_type: taskType, request_title: meta.title }],
        message_type: "Check-In",
        is_internal_note: false,
        delivery_status: "sent",
        sent_at: now,
        read_by_client_at: now,
      }, { onConflict: "id", ignoreDuplicates: true });
      if (messageError) throw new Error(messageError.message);
      const { data: confirmed, error: confirmError } = await sb.from("messages").select("id")
        .eq("id", row.id).eq("client_id", row.client_id).eq("delivery_status", "sent")
        .contains("attachments", attachmentFilter).maybeSingle();
      if (confirmError || !confirmed) throw new Error("Your answers were saved. Try sending the update to your coach again.");
      return confirmed;
    })();

    // A check-in sent by hand counts as this week's: it completes the open weekly occurrence
    // due within 3 days either side, so the automated one never follows it.
    let weekOccurrence = occurrence;
    if (!weekOccurrence && taskType === "weekly_checkin") {
      const { data: cl } = await sb.from("clients").select("timezone").eq("id", row.client_id).maybeSingle();
      const today = localDateISO(new Date(now), cl?.timezone);
      const { data: open } = await sb
        .from("client_task_occurrences")
        .select("*")
        .eq("client_id", row.client_id)
        .eq("task_type", "weekly_checkin")
        .not("status", "in", "(completed,skipped)")
        .gte("due_local_date", isoDateAdd(today, -3))
        .lte("due_local_date", isoDateAdd(today, 3))
        .order("due_local_date", { ascending: true })
        .limit(1)
        .maybeSingle();
      weekOccurrence = open ?? null;
    }
    if (weekOccurrence && (
      !["completed", "skipped"].includes(weekOccurrence.status) ||
      (row.occurrence_id && ["missed_never_sent", "superseded_unsubmitted"].includes(weekOccurrence.payload_ref?.skip_reason))
    )) {
      const occurrence = weekOccurrence;
      const { error: completeError } = await sb
        .from("client_task_occurrences")
        .update({
          status: "completed",
          completed_at: now,
          completed_by: context.userId,
          payload_ref: {
            ...(occurrence.payload_ref ?? {}),
            messenger_checkin_id: row.id,
          },
        })
        .eq("id", occurrence.id)
        .eq("status", occurrence.status);
      if (completeError) throw new Error(completeError.message);
      try {
        // Seed from just after this occurrence's due time, not from "now".
        // Otherwise an early Friday submission can recreate another check-in
        // for the same Sunday.
        const seedAfter = occurrence?.due_at_utc
          ? new Date(new Date(occurrence.due_at_utc).getTime() + 1000)
          : new Date();
        await ensureNextOccurrence(sb, row.client_id, taskType, seedAfter);
      } catch {
        // Home bootstrap is an idempotent fallback if next-occurrence seeding fails.
      }
    }

    // what they typed under "where does it hurt" goes into the one pain history (pain_reports,
    // read by recovery, the coach's sheet, Cleo and programming) through the same reader as the
    // review's voice. Best effort: a check-in never fails because of it, and its text stays readable.
    if (first && taskType === "weekly_checkin") {
      try {
        const { checkinPainReports } = await import("@/lib/pain/checkin-pain");
        const { reportsForOlderSchema } = await import("@/lib/pain/report");
        const reports = checkinPainReports(answers.pain_details as string | undefined);
        if (reports.length) {
          let { error: painError } = await sb.rpc("pain_reports_save" as any, { _feedback_id: null, _checkin_id: row.id, _reports: reports } as any);
          if (painError && ["23514", "23502"].includes((painError as any).code)) {
            const older = reportsForOlderSchema(reports);
            if (older.length) ({ error: painError } = await sb.rpc("pain_reports_save" as any, { _feedback_id: null, _checkin_id: row.id, _reports: older } as any));
          }
          if (painError) console.warn("[checkin-pain] not saved", { message: (painError as any).message });
        }
      } catch (e: any) {
        console.warn("[checkin-pain] skipped", { message: e?.message });
      }
    }

    let nutritionSubmissionId: string | null = saved.nutrition_submission_id ?? null;
    if (first) {
      try {
        const { foldNutritionUpdate } = await import("@/lib/checkin-coordination/nutrition-fold.server");
        nutritionSubmissionId = await foldNutritionUpdate(sb, row, answers);
        const { applyCheckinProfileAnswer } = await import("@/lib/checkin-coordination/plan.server");
        await applyCheckinProfileAnswer(sb, row, answers);
      } catch (e: any) {
        console.warn("[checkin] optional follow-up not saved", e?.message);
      }
      try {
        // The confirmed client message owns needs-response status. Only raise
        // priority here when the recorded answers warrant it.
        if (analysis.urgency === "urgent" || analysis.urgency === "high") {
          await sb.from("conversation_state").upsert(
            { client_id: row.client_id, priority: "Important" }, { onConflict: "client_id" },
          );
        }
        const { notifyAppEvent } = await import("@/lib/push/app-events.server");
        await notifyAppEvent(sb, "checkin_submitted", {
          clientId: row.client_id, sourceId: row.id, actorUserId: context.userId,
        });
      } catch (e: any) {
        console.warn("[checkin] post-submit notification unavailable", e?.message);
      }
    }

    return {
      id: row.id,
      client_id: row.client_id,
      answers,
      status: "completed" as const,
      submitted_at: now,
      submission_message_id: message.id,
      nutrition_submission_id: nutritionSubmissionId,
    };
  });


/**
 * Recap for a submitted check-in. Called right after submit (fire-and-
 * forget) and again from the coach view if it never finished. Idempotent:
 * a finished recap is returned as-is.
 */
export const analyzeMessengerCheckin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { submissionId: string; force?: boolean }) =>
    z.object({ submissionId: z.string().uuid(), force: z.boolean().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const sb = await adminClient();
    const { data: row } = await sb
      .from("messenger_checkins")
      .select("*")
      .eq("id", data.submissionId)
      .maybeSingle();
    if (!row) throw new Error("Check-in not found.");
    const actor = await resolveClientAccess(context.supabase, context.userId, row.client_id);
    if (actor !== "client" && actor !== "admin" && actor !== "coach") throw new Error("Not allowed.");
    // Coaches can re-roll a finished recap ("Redo" on the suggested response).
    const redo = !!data.force && (actor === "admin" || actor === "coach");
    if (row.status !== "completed" || (row.ai_status === "ready" && !redo)) return { status: row.ai_status };

    const claimed = await claimCheckinRecap(sb, row);
    if (!claimed) return { status: row.ai_status };
    const out = await recapCheckin(sb, claimed);
    // "Redo" that couldn't write anything new says so (the recap they had is kept)
    if (out.failure && redo) throw new Error(`Couldn't write a new recap: ${out.failure.words}. Try again in a minute.`);
    return { status: out.status };
  });

/** Claim the current input before an interactive request and the scheduled retry can both write it. */
export async function claimCheckinRecap(sb: any, row: any) {
  const now = new Date();
  const previous = Date.parse(row.context_snapshot?.recap_claimed_at ?? "");
  if (now.getTime() - previous < 180_000) return null;
  const { data, error } = await sb.from("messenger_checkins").update({
    context_snapshot: { ...(row.context_snapshot ?? {}), recap_claimed_at: now.toISOString() },
    updated_at: now.toISOString(),
  }).eq("id", row.id).eq("updated_at", row.updated_at).select("*").maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

/**
 * Runs the weekly assessments and saves a recap and an editable reply. When the
 * external route is unavailable, start from the recorded check-in answers.
 * An existing recap's facts survive regeneration. Server only.
 */
export async function recapCheckin(sb: any, row: any): Promise<{ status: "ready" | "failed"; failure: RecapFailure | null }> {
  const taskType = row.task_type as MessengerCheckinTaskType;
  const contextSnapshot = await refreshCheckinContextSnapshot(sb, row);
  // Where they are in the program: the week this check-in covers (middle
  // of its period) and the week coming up.
  const { loadProgramContext } = await import("@/lib/program-context.server");
  const periodStart = (contextSnapshot as any).checkin_period_start as string | undefined;
  const program = await loadProgramContext(sb, row.client_id, periodStart ? isoDateAdd(periodStart, 3) : null);
  const snapshot = { ...contextSnapshot, program: publicProgramContext(program) };
  // Weight management: the deterministic read of their trajectory, cardio, water and
  // digestion, recorded once for the coach (weight_management_reviews, pushed only
  // when it needs them) and handed to the recap so it never contradicts the numbers.
  let weightText = "";
  let autopilotLoaded: any = null;
  if (taskType === "weekly_checkin") {
    const { recordCheckinReview } = await import("@/lib/weight-management/reviews.server");
    const { assessmentText } = await import("@/lib/weight-management/assessment");
    const loaded = await recordCheckinReview(sb, row.client_id, row.id);
    autopilotLoaded = loaded ?? null;
    if (loaded) weightText = assessmentText(loaded.assessment);
    // one coordinated recommendation for the coach (weight management + cardio's recovery read),
    // private to them on this check-in's card; never sent or applied by itself
    try {
      const { recordCheckinRecommendation } = await import("@/lib/coaching-recommendation/record.server");
      await recordCheckinRecommendation(sb, row.client_id, row.id, loaded);
    } catch (err: any) {
      console.error("[checkin] coaching recommendation unavailable", err?.message);
    }
    // the nutrition roadmap reads the new check-in too (a reforecast or adjustment for the coach to approve)
    try {
      const { evaluateRoadmap } = await import("@/lib/nutrition-roadmap/evaluate.server");
      const { roadmapText } = await import("@/lib/nutrition-roadmap/text");
      const e = await evaluateRoadmap(sb, row.client_id, { trigger: "checkin" });
      if (e?.loaded.active) weightText = [weightText, roadmapText(e.read, { approved: true })].filter(Boolean).join("\n\n");
    } catch (err: any) {
      console.error("[checkin] nutrition roadmap unavailable", err?.message);
    }
  }
  // Pain over time (src/lib/pain/): what they reported after workouts and in
  // check-ins, what's changing and what lines up with it, with the recovery
  // options their history earns (never one the coach already used recently).
  let painText = "";
  if (taskType === "weekly_checkin") {
    try {
      const { loadPainEntries, loadPainSessions, loadGivenSuggestions, todayIn } = await import("@/lib/pain/load");
      const { buildPainHistory } = await import("@/lib/pain/history");
      const { recoverySuggestions } = await import("@/lib/pain/recovery");
      const { painHistoryForAi } = await import("@/lib/pain/ai");
      const { data: c } = await sb.from("clients").select("timezone").eq("id", row.client_id).maybeSingle();
      const tz = c?.timezone ?? null;
      const { externalRecoveryContext } = await import("@/lib/activity/context.server");
      const [byClient, sessions, given, activityText] = await Promise.all([
        loadPainEntries(sb, [row.client_id], { tz: new Map([[row.client_id, tz]]) }),
        loadPainSessions(sb, row.client_id, tz).catch(() => []),
        loadGivenSuggestions(sb, row.client_id),
        externalRecoveryContext(sb, row.client_id, todayIn(tz)).catch(() => ""),
      ]);
      const history = buildPainHistory(byClient.get(row.client_id) ?? [], todayIn(tz));
      painText = [painHistoryForAi(history, { sessions, suggestions: recoverySuggestions(history, sessions, given.given) }), activityText].filter(Boolean).join("\n");
    } catch (e: any) {
      console.error("[checkin] pain history unavailable", e?.message);
    }
  }
  // Cleo Autopilot: the week's one assessment (deterministic), recorded before the reply so the
  // reply is written from the same decision; its drafts are written after the recap (never slowing it)
  let autopilot: { decisionId: string; text: string } | null = null;
  if (taskType === "weekly_checkin") {
    try {
      const { runAssessment } = await import("@/lib/autopilot/run.server");
      const { assessmentForReply } = await import("@/lib/autopilot/assess");
      const r = await runAssessment(sb, row.client_id, { trigger: "checkin", checkinId: row.id, loaded: autopilotLoaded, draft: false, weekOf: periodStart ? isoWeekMonday(periodStart) : undefined });
      if (r) {
        const guard = r.assessment.protections.length ? `\nPROTECTED: ${r.assessment.protections.map((p) => p.text).join("; ")}` : "";
        autopilot = { decisionId: r.decisionId, text: assessmentForReply(r.assessment) + guard };
      }
    } catch (err: any) {
      console.error("[checkin] autopilot assessment unavailable", err?.message);
    }
  }
  const { withInternalAiFallback } = await import("@/lib/ai-consent/execution.server");
  const { analysis, failure, model, usage } = await withInternalAiFallback(
    () => generateAnalysis(sb, taskType, row.answers ?? {}, snapshot, row.client_id, programContextText(program), weightText, painText, autopilot?.text ?? ""),
    () => {
      const local = inAppRecap(taskType, row.answers ?? {}, row.ai_analysis?.suggested_response);
      const existing = row.ai_analysis && !isStandInRecap(row.ai_analysis) && row.ai_analysis.source !== "in_app";
      const analysis = existing ? { ...row.ai_analysis, suggested_response: local.ai_analysis.suggested_response, reply_source: "in_app" } : local.ai_analysis;
      return { analysis, failure: null, model: null, usage: undefined };
    },
  );
  const had = row.ai_analysis && !isStandInRecap(row.ai_analysis) ? row.ai_analysis : null;
  if (failure && had) {
    // a Redo that failed never replaces a real recap with the stand-in
    await sb.from("messenger_checkins").update({ context_snapshot: snapshot, ai_error: failure.words, updated_at: new Date().toISOString() }).eq("id", row.id);
    return { status: "ready", failure };
  }
  const update = sb.from("messenger_checkins")
    .update({
      context_snapshot: snapshot,
      ai_analysis: analysis,
      ai_status: failure ? "failed" : "ready",
      ai_error: failure ? failure.words : null,
      updated_at: new Date().toISOString(),
    }).eq("id", row.id);
  if (row.context_snapshot?.recap_claimed_at) {
    const { data: written, error } = await update.eq("updated_at", row.updated_at).select("id").maybeSingle();
    if (error) throw new Error(error.message);
    if (!written) return { status: "ready", failure: null };
  } else {
    await update;
  }
  if (analysis.urgency === "urgent" || analysis.urgency === "high") {
    await sb
      .from("conversation_state")
      .upsert({ client_id: row.client_id, priority: "Important" }, { onConflict: "client_id" });
  }
  if (taskType === "weekly_checkin") {
    try {
      const { recordReplyVersion } = await import("@/lib/autopilot/reply.server");
      if (!failure && analysis.suggested_response) {
        await recordReplyVersion(sb, { clientId: row.client_id, checkinId: row.id, decisionId: autopilot?.decisionId ?? null, body: analysis.suggested_response, style: "initial", model, usage: usage ?? null, userId: null });
      }
      if (autopilot) {
        const { createDrafts } = await import("@/lib/autopilot/run.server");
        await createDrafts(sb, autopilot.decisionId);
      }
    } catch (err: any) {
      console.error("[checkin] autopilot drafts unavailable", err?.message);
    }
  }
  return failure ? { status: "failed", failure } : { status: "ready", failure: null };
}


/**
 * The check-in's plan (what this week adds, and what it skipped and why):
 * worked out once from their records and kept on the check-in
 * (checkin-coordination/plan.ts). The client and their coach both read it.
 */
export const getCheckinPlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { submissionId: string }) => z.object({ submissionId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const sb = await adminClient();
    const { data: row } = await sb.from("messenger_checkins").select("id, client_id, status, plan, created_at, occurrence_id, task_type, nutrition_requested_at").eq("id", data.submissionId).maybeSingle();
    if (!row) throw new Error("Check-in not found.");
    await resolveClientAccess(context.supabase, context.userId, row.client_id);
    if (row.task_type !== "weekly_checkin") return { plan: null };
    const { ensureCheckinPlan } = await import("@/lib/checkin-coordination/plan.server");
    return { plan: await ensureCheckinPlan(sb, row) };
  });

/**
 * What's already out for a client, for the coach's send dialog: an open weekly
 * check-in, when the next automated one goes, and a Nutrition Update still
 * waiting. The dialog warns; sending by hand is always the coach's call.
 */
export const getRequestStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { clientId: string }) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const actor = await resolveClientAccess(context.supabase, context.userId, data.clientId);
    if (actor === "client") throw new Error("Coach access required.");
    const sb = await adminClient();
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const [{ data: pending }, { data: occ }, { NUTRITION_REQUEST_FORM_ID }] = await Promise.all([
      sb.from("messenger_checkins").select("created_at").eq("client_id", data.clientId).eq("task_type", "weekly_checkin").eq("status", "pending").gte("created_at", since).order("created_at", { ascending: false }).limit(1).maybeSingle(),
      sb.from("client_task_occurrences").select("id, due_local_date").eq("client_id", data.clientId).eq("task_type", "weekly_checkin").not("status", "in", "(completed,skipped)").order("due_local_date", { ascending: true }).limit(1).maybeSingle(),
      import("@/lib/nutrition-request"),
    ]);
    let nextAutomated: string | null = null;
    if (occ?.due_local_date) {
      const { data: carded } = await sb.from("messenger_checkins").select("id").eq("occurrence_id", occ.id).maybeSingle();
      // the card goes out 2 days before it's due (Friday for a Sunday check-in)
      if (!carded) nextAutomated = isoDateAdd(String(occ.due_local_date).slice(0, 10), -2);
    }
    const { data: asked } = await sb
      .from("messages")
      .select("created_at")
      .eq("client_id", data.clientId)
      .gte("created_at", new Date(Date.now() - 14 * 86_400_000).toISOString())
      .contains("attachments", JSON.stringify([{ kind: "form_request", form_id: NUTRITION_REQUEST_FORM_ID }]))
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    let nutritionPending: string | null = null;
    if (asked?.created_at) {
      const { data: answered } = await sb.from("nf_submissions").select("id").eq("client_id", data.clientId).eq("form_id", NUTRITION_REQUEST_FORM_ID).neq("status", "in_progress").gte("submitted_at", asked.created_at).limit(1);
      if (!(answered ?? []).length) nutritionPending = String(asked.created_at).slice(0, 10);
    }
    return {
      today: localDateInTimeZone("America/Winnipeg"),
      status: { weekly: { pendingSince: pending?.created_at ? String(pending.created_at).slice(0, 10) : null, nextAutomated }, nutrition: { pendingSince: nutritionPending } },
    };
  });
