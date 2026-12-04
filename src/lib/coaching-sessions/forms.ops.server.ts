/**
 * Forms linked to a meeting, server side (docs/COACHING_SESSIONS.md "Calls &
 * Meetings"): the body of every server function in forms.functions.ts, plus
 * what the booking, the deck, the push path and the reminder sweep call.
 *
 * The caller is checked first (reachMeeting: the same staff check as every
 * meeting, assertStaffReachesClient); every write after that is the service
 * role's. A form's status comes from its link's own sent_at (meeting-forms.ts
 * linkStatus), never the shared assignment row. Answers are coach-only: they
 * reach the meeting's plan and deck, never the client's shared screen unless
 * the coach chooses to share a line.
 */
import type { Caller } from "./sessions.ops.server";
import { CALLS_MEETINGS_RELEASED, requireMeetingRelease } from "./release";
import { admin, assertReach } from "./sessions.server";
import {
  answeredAt,
  checkinAnswerRows,
  formsForPurpose,
  linkStatus,
  preferPrior,
  PRE_CALL_FORM,
  purposeOf,
  resolveLinkDraft,
  resolveLinkSubmission,
  sendableFromMeeting,
  storedStatusFor,
  summaryStatus,
  unansweredFor,
  type FormSend,
  type LinkStatus,
  type MeetingFormSummary,
  type PurposeForm,
} from "./meeting-forms";

type Db = any;

/** A meeting that still takes forms: being prepared, ready, or under way. */
const OPEN_MEETING = new Set(["preparing", "ready", "live"]);
const MAX_ANSWER_CHARS = 1200;
/** A day as the coach reads it ("Nov 24"). */
const shortDay = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { month: "short", day: "numeric", timeZone: "America/Winnipeg" });

export type MeetingFormLink = {
  id: string;
  formId: string | null;
  checkinId: string | null;
  source: "native" | "checkin";
  kind: "sent" | "prior";
  title: string;
  status: LinkStatus;
  required: boolean;
  note: string | null;
  sentAt: string | null;
  submittedAt: string | null;
  answersUpdatedAt: string | null;
  submissionId: string | null;
  updatesAvailable: boolean;
  answersSeenAt: string | null;
  remindersEnabled: boolean;
  reminderCount: number;
  lastRemindedAt: string | null;
  answers: { id: string; label: string; value: string }[];
  unanswered: string[];
  questionCount: number;
  isPreCall: boolean;
  keepsUpdating: boolean;
  /** The form's type (a meet checklist has reminders of its own). */
  formType: string | null;
};

async function readerFor(c: Caller, sb: Db) {
  return c.trusted ? sb : c.supabase;
}

/** The meeting, checked for this caller (the same check as every meeting screen). */
async function reachMeeting(c: Caller, sessionId: string) {
  requireMeetingRelease();
  const sb = await admin();
  const db = await readerFor(c, sb);
  const { data: s, error } = await db.from("coaching_sessions").select("*").eq("id", sessionId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!s) throw new Error("You can't see this meeting.");
  if (!c.trusted) await assertReach(c.supabase, c.userId, (s as any).client_id);
  return { session: s as any, sb };
}

/** A link, through its meeting. */
async function reachLink(c: Caller, linkId: string) {
  requireMeetingRelease();
  const sb = await admin();
  const db = await readerFor(c, sb);
  const { data: link, error } = await db.from("coaching_session_forms").select("*").eq("id", linkId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!link) throw new Error("You can't see this form.");
  const { session } = await reachMeeting(c, (link as any).session_id);
  return { link: link as any, session, sb };
}

async function reachClientOnly(c: Caller, clientId: string) {
  requireMeetingRelease();
  if (!c.trusted) await assertReach(c.supabase, c.userId, clientId);
}

/* ─────────────────────────── Reading (and settling) a meeting's forms ─────────────────────────── */

/**
 * A pre-call send that has no link yet (sent before links existed, or with
 * the day-before message) gets one, so it's tracked like any other form.
 * Returns the link row, or null when one exists already.
 */
export async function ensurePreCallLink(
  sb: Db,
  s: any,
  x: { sentAt: string; messageId?: string | null; sentBy?: string | null; note?: string | null; refresh?: boolean },
): Promise<any | null> {
  if (!CALLS_MEETINGS_RELEASED) return null;
  const { data: existing } = await sb
    .from("coaching_session_forms")
    .select("*")
    .eq("session_id", s.id)
    .eq("form_id", PRE_CALL_FORM)
    .eq("source", "native")
    .neq("status", "cancelled")
    .maybeSingle();
  if (existing) {
    // a new send from the meeting (sendSessionQuestions) asks again: the link follows it
    if (x.refresh && (existing as any).kind === "sent" && (existing as any).sent_at !== x.sentAt) {
      const { data: row } = await sb
        .from("coaching_session_forms")
        .update({
          sent_at: x.sentAt,
          message_id: x.messageId ?? (existing as any).message_id ?? null,
          sent_by: x.sentBy ?? (existing as any).sent_by ?? null,
          status: "sent",
          submission_id: null,
          submitted_at: null,
          answers_updated_at: null,
          updates_available: false,
          reminder_count: 0,
          last_reminded_at: null,
          ...(x.note != null ? { note: x.note.slice(0, 600) } : {}),
        })
        .eq("id", (existing as any).id)
        .select("*")
        .maybeSingle();
      return row ?? existing;
    }
    return null;
  }
  const { data: row, error } = await sb
    .from("coaching_session_forms")
    .insert({
      session_id: s.id,
      client_id: s.client_id,
      form_id: PRE_CALL_FORM,
      source: "native",
      kind: "sent",
      status: "sent",
      sent_at: x.sentAt,
      sent_by: x.sentBy ?? null,
      message_id: x.messageId ?? null,
      note: x.note ? x.note.slice(0, 600) : null,
      created_by: x.sentBy ?? null,
    })
    .select("*")
    .maybeSingle();
  // a second writer won (the unique open link): theirs stands
  if (error && error.code !== "23505") throw new Error(error.message);
  return row ?? null;
}

/**
 * Every form linked to a meeting with its status, answers and what's still
 * open, read fresh, and the stored rows settled to match (a submission the
 * database trigger gave two meetings goes to the newer send only; a copy the
 * athlete keeps updating, which the trigger can't see, counts once it
 * changed). Service role: the caller is checked before this.
 */
export async function syncMeetingForms(sb: Db, s: any): Promise<{ links: MeetingFormLink[] }> {
  requireMeetingRelease();
  const { data: rows, error } = await sb.from("coaching_session_forms").select("*").eq("session_id", s.id).order("created_at");
  if (error) throw new Error(error.message);
  const links = [...((rows ?? []) as any[])];
  if (s.questionnaire?.sent_at && OPEN_MEETING.has(s.status) && !links.some((l) => l.form_id === PRE_CALL_FORM)) {
    try {
      const row = await ensurePreCallLink(sb, s, {
        sentAt: s.questionnaire.sent_at,
        messageId: s.questionnaire.message_id ?? null,
        sentBy: s.coach_user_id ?? null,
      });
      if (row) links.push(row);
    } catch (e) {
      console.warn("[meeting-forms] pre-call link", s.id, e);
    }
  }
  if (!links.length) return { links: [] };

  const native = links.filter((l) => l.source === "native" && l.form_id);
  const formIds = [...new Set(native.map((l) => l.form_id as string))];
  const checkinIds = [...new Set(links.filter((l) => l.source === "checkin" && l.checkin_id).map((l) => l.checkin_id as string))];
  const priorSubIds = [...new Set(native.filter((l) => l.kind === "prior" && l.submission_id).map((l) => l.submission_id as string))];

  const [formsRes, questionsRes, subsRes, sendsRes, otherSessionsRes, checkinsRes] = await Promise.all([
    formIds.length ? sb.from("nf_forms").select("id, title, form_type, allow_updates, settings").in("id", formIds) : { data: [] },
    formIds.length
      ? sb.from("nf_questions").select("id, form_id, label, order_index, question_type, required, validation").in("form_id", formIds).is("archived_at", null)
      : { data: [] },
    formIds.length
      ? sb
          .from("nf_submissions")
          .select("id, form_id, status, submitted_at, reviewed_at, answers_updated_at, created_at, updated_at")
          .eq("client_id", s.client_id)
          .in("form_id", formIds)
          .order("created_at", { ascending: false })
          .limit(300)
      : { data: [] },
    formIds.length
      ? sb
          .from("coaching_session_forms")
          .select("id, session_id, form_id, sent_at")
          .eq("client_id", s.client_id)
          .in("form_id", formIds)
          .eq("source", "native")
          .eq("kind", "sent")
          .neq("status", "cancelled")
          .not("sent_at", "is", null)
      : { data: [] },
    formIds.includes(PRE_CALL_FORM)
      ? sb.from("coaching_sessions").select("id, questionnaire").eq("client_id", s.client_id).neq("id", s.id).not("questionnaire", "is", null)
      : { data: [] },
    checkinIds.length
      ? sb.from("messenger_checkins").select("id, task_type, status, submitted_at, reviewed_at, answers, created_at").in("id", checkinIds)
      : { data: [] },
  ]);
  const formBy = new Map(((formsRes.data ?? []) as any[]).map((f) => [f.id, f]));
  const questionsBy = new Map<string, any[]>();
  for (const q of (questionsRes.data ?? []) as any[]) {
    const list = questionsBy.get(q.form_id) ?? [];
    list.push(q);
    questionsBy.set(q.form_id, list);
  }
  const subs = [...((subsRes.data ?? []) as any[])];
  const missing = priorSubIds.filter((id) => !subs.some((x) => x.id === id));
  if (missing.length) {
    const { data: more } = await sb
      .from("nf_submissions")
      .select("id, form_id, status, submitted_at, reviewed_at, answers_updated_at, created_at, updated_at")
      .in("id", missing);
    subs.push(...((more ?? []) as any[]));
  }
  // every send of each form to this client (links of any meeting, and a pre-call send another meeting made before links)
  const sendsBy = new Map<string, FormSend[]>();
  for (const r of (sendsRes.data ?? []) as any[]) {
    const list = sendsBy.get(r.form_id) ?? [];
    list.push({ key: r.id, sentAt: r.sent_at });
    sendsBy.set(r.form_id, list);
  }
  const linkedSessions = new Set(((sendsRes.data ?? []) as any[]).filter((r) => r.form_id === PRE_CALL_FORM).map((r) => r.session_id));
  for (const o of (otherSessionsRes.data ?? []) as any[]) {
    const at = o.questionnaire?.sent_at;
    if (!at || linkedSessions.has(o.id)) continue;
    const list = sendsBy.get(PRE_CALL_FORM) ?? [];
    list.push({ key: `q:${o.id}`, sentAt: at });
    sendsBy.set(PRE_CALL_FORM, list);
  }
  // a draft's latest change: the row, or its latest answer (saving an answer never moves the row)
  const drafts = subs.filter((x) => x.status === "in_progress");
  const touchBy = new Map<string, string>();
  for (const d of drafts) touchBy.set(d.id, [d.created_at, d.updated_at].filter(Boolean).sort().pop() ?? d.created_at);
  if (drafts.length) {
    const { data: touched } = await sb
      .from("nf_answers")
      .select("submission_id, updated_at")
      .in("submission_id", drafts.map((d) => d.id))
      .order("updated_at", { ascending: false })
      .limit(500);
    for (const t of (touched ?? []) as any[]) {
      const cur = touchBy.get(t.submission_id);
      if (t.updated_at && (!cur || t.updated_at > cur)) touchBy.set(t.submission_id, t.updated_at);
    }
  }

  // each link's own answer
  type Resolved = { link: any; sub: any | null; draftAt: string | null; status: LinkStatus; keepsUpdating: boolean };
  const resolved: Resolved[] = links.map((l) => {
    if (l.source === "checkin") {
      const ci = ((checkinsRes.data ?? []) as any[]).find((x) => x.id === l.checkin_id) ?? null;
      const sub = ci ? { id: ci.id, status: ci.status === "completed" || ci.submitted_at ? "submitted" : "in_progress", submitted_at: ci.submitted_at, reviewed_at: ci.reviewed_at, created_at: ci.created_at } : null;
      return { link: l, sub, draftAt: null, status: linkStatus({ ...l, kind: "prior" }, sub, null), keepsUpdating: false };
    }
    const form = formBy.get(l.form_id);
    const keepsUpdating = !!form?.allow_updates;
    if (l.kind === "prior") {
      const sub = subs.find((x) => x.id === l.submission_id) ?? null;
      return { link: l, sub, draftAt: null, status: linkStatus(l, sub, null), keepsUpdating };
    }
    const own = subs.filter((x) => x.form_id === l.form_id);
    const sends = sendsBy.get(l.form_id) ?? [];
    if (!sends.some((x) => x.key === l.id) && l.sent_at) sends.push({ key: l.id, sentAt: l.sent_at });
    const sub = resolveLinkSubmission({ linkKey: l.id, sentAt: l.sent_at, sends, subs: own, keepsUpdating });
    const draftAt = resolveLinkDraft({
      linkKey: l.id,
      sentAt: l.sent_at,
      sends,
      keepsUpdating,
      drafts: own.filter((x) => x.status === "in_progress").map((d) => ({ id: d.id, touchedAt: touchBy.get(d.id) ?? null })),
    });
    return { link: l, sub, draftAt, status: linkStatus(l, sub, draftAt, { keepsUpdating }), keepsUpdating };
  });

  // the answers of every answered link
  const answerSubIds = [...new Set(resolved.filter((r) => r.link.source === "native" && r.sub && r.sub.status !== "in_progress").map((r) => r.sub.id as string))];
  const answersBy = new Map<string, any[]>();
  if (answerSubIds.length) {
    const { data: ans } = await sb.from("nf_answers").select("submission_id, question_id, value_text, value_number, value_json").in("submission_id", answerSubIds);
    for (const a of (ans ?? []) as any[]) {
      const list = answersBy.get(a.submission_id) ?? [];
      list.push(a);
      answersBy.set(a.submission_id, list);
    }
  }
  const [{ answeredQuestions }, { askedQuestions }] = await Promise.all([import("@/lib/form-answer-text"), import("./questionnaire")]);

  // settle the stored rows to what was read (only what differs)
  let woke = false;
  for (const r of resolved) {
    const l = r.link;
    if (l.status === "cancelled") continue;
    const want: Record<string, unknown> = {};
    const stored = storedStatusFor(r.status);
    if (stored !== "cancelled" && stored !== l.status) want.status = stored;
    if (l.source === "native" && l.kind === "sent") {
      const subId = r.sub && r.sub.status !== "in_progress" ? r.sub.id : null;
      if ((l.submission_id ?? null) !== subId) {
        want.submission_id = subId;
        want.submitted_at = subId ? r.sub.submitted_at ?? null : null;
        want.answers_updated_at = subId ? r.sub.answers_updated_at ?? r.sub.submitted_at ?? null : null;
        // an answer this meeting didn't know about: the coach is told once; one that wasn't its own isn't news
        want.updates_available = !!subId;
        if (subId) woke = true;
      } else if (subId && r.keepsUpdating && r.sub.answers_updated_at && r.sub.answers_updated_at !== l.answers_updated_at) {
        want.answers_updated_at = r.sub.answers_updated_at;
        want.updates_available = true;
        woke = true;
      }
    }
    if (Object.keys(want).length) {
      const { error: uErr } = await sb.from("coaching_session_forms").update(want).eq("id", l.id).neq("status", "cancelled");
      if (uErr) console.warn("[meeting-forms] settle", l.id, uErr.message);
      else Object.assign(l, want);
    }
  }
  if (woke && OPEN_MEETING.has(s.status)) {
    // the same wake-up the database trigger gives: the plan is refreshed (merged, the coach's edits kept)
    await sb.from("coaching_sessions").update({ form_updates_at: new Date().toISOString(), prep_refreshed_at: null }).eq("id", s.id);
  }

  const out: MeetingFormLink[] = resolved.map((r) => {
    const l = r.link;
    const form = l.form_id ? formBy.get(l.form_id) : null;
    const isPreCall = l.form_id === PRE_CALL_FORM;
    let answers: MeetingFormLink["answers"] = [];
    let unanswered: string[] = [];
    let questionCount = 0;
    if (l.source === "checkin") {
      const ci = ((checkinsRes.data ?? []) as any[]).find((x) => x.id === l.checkin_id);
      answers = checkinAnswerRows(ci?.answers);
      questionCount = answers.length;
    } else {
      let qs = [...(questionsBy.get(l.form_id) ?? [])];
      // the pre-call form asks only what this meeting was missing, in this meeting's words
      if (isPreCall && Array.isArray(s.questionnaire?.keys) && s.questionnaire.keys.length) qs = askedQuestions(qs, s.questionnaire.keys, s.questionnaire.labels);
      questionCount = qs.filter((q) => !["info", "file", "video"].includes(String(q.question_type ?? ""))).length;
      const answered = r.sub && r.sub.status !== "in_progress" ? answeredQuestions(qs, answersBy.get(r.sub.id) ?? []) : [];
      answers = answered.map((a) => ({ ...a, value: a.value.slice(0, MAX_ANSWER_CHARS) }));
      unanswered = unansweredFor(qs, new Set(answered.map((a) => a.id)), r.status);
    }
    const checkinAt = l.submitted_at || r.sub?.submitted_at || null;
    const title = l.source === "checkin"
      ? `Weekly check-in${checkinAt ? ` · ${shortDay(checkinAt)}` : ""}`
      : (form?.title as string | undefined) ?? "Form";
    return {
      id: l.id,
      formId: l.form_id ?? null,
      checkinId: l.checkin_id ?? null,
      source: l.source,
      kind: l.kind,
      title,
      status: r.status,
      required: !!l.required,
      note: l.note ?? null,
      sentAt: l.sent_at ?? null,
      submittedAt: r.sub && r.sub.status !== "in_progress" ? (r.sub.submitted_at ?? l.submitted_at ?? null) : null,
      answersUpdatedAt: r.sub ? (answeredAt(r.sub, r.keepsUpdating) ?? null) : null,
      submissionId: l.source === "native" && r.sub && r.sub.status !== "in_progress" ? r.sub.id : null,
      updatesAvailable: !!l.updates_available,
      answersSeenAt: l.answers_seen_at ?? null,
      remindersEnabled: l.reminders_enabled !== false,
      reminderCount: Number(l.reminder_count ?? 0),
      lastRemindedAt: l.last_reminded_at ?? null,
      answers,
      unanswered,
      questionCount,
      isPreCall,
      keepsUpdating: r.keepsUpdating,
      formType: (form?.form_type as string | undefined) ?? null,
    };
  });
  return { links: out };
}

/** The meeting's linked forms as the deck and the meeting read them (removed ones left out). */
export async function meetingFormSummaries(sb: Db, sessionId: string): Promise<MeetingFormSummary[]> {
  const { data: s } = await sb.from("coaching_sessions").select("*").eq("id", sessionId).maybeSingle();
  if (!s) return [];
  const { links } = await syncMeetingForms(sb, s);
  const out: MeetingFormSummary[] = [];
  for (const l of links) {
    const status = summaryStatus(l.status);
    if (!status) continue;
    out.push({
      linkId: l.id,
      formId: l.formId,
      title: l.title,
      status,
      required: l.required,
      answers: l.answers,
      unanswered: l.unanswered,
      submittedAt: l.submittedAt,
    });
  }
  return out;
}

export async function getMeetingForms(c: Caller, data: { sessionId: string }) {
  const { session: s, sb } = await reachMeeting(c, data.sessionId);
  const [{ links }, { data: client }] = await Promise.all([
    syncMeetingForms(sb, s),
    sb.from("clients").select("user_id, first_name, preferred_name").eq("id", s.client_id).maybeSingle(),
  ]);
  const shown = links.filter((l) => l.status !== "cancelled");
  return {
    sessionId: s.id as string,
    clientId: s.client_id as string,
    purpose: (s.purpose ?? null) as string | null,
    status: s.status as string,
    scheduledAt: (s.scheduled_at ?? null) as string | null,
    open: OPEN_MEETING.has(s.status),
    hasApp: !!(client as any)?.user_id,
    firstName: ((client as any)?.preferred_name || (client as any)?.first_name || null) as string | null,
    links: shown,
    updatesAvailable: shown.filter((l) => l.updatesAvailable).length,
  };
}

/* ─────────────────────────── Sending and linking ─────────────────────────── */

const SEND_BODY = (title: string) => `For our call: “${title}”. It takes a few minutes and helps us make the most of our time.`;

/**
 * A form for the meeting. `send` (the default) puts its card in their chat
 * and tracks it here; without it, a form already out with them (sent in the
 * last 30 days) is tracked, else their latest answers are linked. The
 * pre-call form goes through the meeting's own questions (sendSessionQuestions).
 * Claimed by its link before anything goes, so a double tap sends one card.
 */
export async function linkMeetingForm(
  c: Caller,
  data: { sessionId: string; formId: string; send?: boolean; note?: string | null; required?: boolean; reminders?: boolean },
): Promise<{ linkId: string | null; already: boolean; sent: boolean; messageId: string | null }> {
  const { session: s, sb } = await reachMeeting(c, data.sessionId);
  if (!OPEN_MEETING.has(s.status)) throw new Error("This meeting is over, so there's nothing to send for it.");
  const send = data.send !== false;
  const note = data.note?.trim() ? data.note.trim().slice(0, 600) : null;

  const options = async (linkId: string | null) => {
    if (!linkId) return;
    const patch: Record<string, unknown> = {};
    if (typeof data.required === "boolean") patch.required = data.required;
    if (typeof data.reminders === "boolean") patch.reminders_enabled = data.reminders;
    if (Object.keys(patch).length) await sb.from("coaching_session_forms").update(patch).eq("id", linkId);
  };

  if (data.formId === PRE_CALL_FORM && send) {
    const ops = await import("./sessions.ops.server");
    const r = await ops.sendSessionQuestions(c, { sessionId: s.id, note });
    const { data: link } = await sb
      .from("coaching_session_forms")
      .select("id, message_id")
      .eq("session_id", s.id)
      .eq("form_id", PRE_CALL_FORM)
      .eq("source", "native")
      .neq("status", "cancelled")
      .maybeSingle();
    await options((link as any)?.id ?? null);
    return { linkId: (link as any)?.id ?? null, already: !!r.already, sent: !r.already, messageId: (link as any)?.message_id ?? null };
  }

  const db = await readerFor(c, sb);
  const { data: form, error: fErr } = await db
    .from("nf_forms")
    .select("id, title, active, archived, allow_updates, form_type, settings")
    .eq("id", data.formId)
    .maybeSingle();
  if (fErr) throw new Error(fErr.message);
  if (!form || (form as any).archived) throw new Error("That form isn't in your library.");
  const f = form as any;

  const { data: existing } = await sb
    .from("coaching_session_forms")
    .select("id, kind, status, message_id")
    .eq("session_id", s.id)
    .eq("form_id", f.id)
    .eq("source", "native")
    .neq("status", "cancelled")
    .maybeSingle();
  if (existing) {
    if ((existing as any).kind === "prior" && send)
      throw new Error("Their earlier answers to this form are linked already. Remove them first to ask again.");
    await options((existing as any).id);
    return { linkId: (existing as any).id, already: true, sent: false, messageId: (existing as any).message_id ?? null };
  }

  if (!send) return trackWithoutSending(c, sb, s, f, { note, required: data.required, reminders: data.reminders });

  if (!sendableFromMeeting(f)) {
    throw new Error(
      f.settings?.lift_request === true
        ? "A lift request goes out from their competition. Send it from there."
        : "This one is filled in during their account setup, so it can't be sent. Link their saved answers instead.",
    );
  }
  const { data: client } = await sb.from("clients").select("user_id").eq("id", s.client_id).maybeSingle();
  if (!(client as any)?.user_id) throw new Error("They don't have the app yet, so there's nowhere to send it.");

  const now = new Date().toISOString();
  const userId = c.userId;
  // claimed first: the unique open link means a second tap finds it and sends nothing
  const { data: claimed, error: cErr } = await sb
    .from("coaching_session_forms")
    .insert({
      session_id: s.id,
      client_id: s.client_id,
      form_id: f.id,
      source: "native",
      kind: "sent",
      status: "sent",
      required: !!data.required,
      reminders_enabled: data.reminders !== false,
      note,
      sent_at: now,
      sent_by: userId,
      created_by: userId,
    })
    .select("id")
    .maybeSingle();
  if (cErr) {
    if (cErr.code === "23505") {
      const { data: won } = await sb
        .from("coaching_session_forms")
        .select("id, message_id")
        .eq("session_id", s.id)
        .eq("form_id", f.id)
        .eq("source", "native")
        .neq("status", "cancelled")
        .maybeSingle();
      return { linkId: (won as any)?.id ?? null, already: true, sent: false, messageId: (won as any)?.message_id ?? null };
    }
    throw new Error(cErr.message);
  }
  const linkId = (claimed as any).id as string;
  let messageId: string | null = null;
  // the assignment as it was, so a send that never reached them leaves it exactly so
  const { data: asgBefore, error: asgErr } = await sb
    .from("nf_assignments")
    .select("settings, last_sent_at, last_sent_by")
    .eq("form_id", f.id)
    .eq("client_id", s.client_id)
    .maybeSingle();
  let asgWritten = false;
  try {
    if (asgErr) throw new Error(asgErr.message);
    if (!f.active) {
      const { error } = await sb.from("nf_forms").update({ active: true }).eq("id", f.id);
      if (error) throw new Error(error.message);
    }
    await upsertAssignment(sb, { form: f, clientId: s.client_id, sessionId: s.id, userId, now });
    asgWritten = true;
    const body = note || SEND_BODY(f.title);
    const { data: msg, error } = await sb
      .from("messages")
      .insert({
        client_id: s.client_id,
        sender_id: userId,
        sender_role: "admin",
        body,
        message_type: "Form",
        is_automated: false,
        read_by_admin_at: now,
        attachments: [
          {
            kind: "form_request",
            type: "link",
            url: `/portal/check-ins/${f.id}`,
            form_id: f.id,
            assignment_client_ids: [s.client_id],
            request_title: f.title,
            request_note: note || undefined,
          },
        ],
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    messageId = (msg as any).id;
  } catch (e) {
    // nothing reached them: the claim is given back so a retry sends, and the assignment put back
    await sb.from("coaching_session_forms").delete().eq("id", linkId).is("message_id", null);
    if (asgWritten) await restoreAssignment(sb, { formId: f.id, clientId: s.client_id, sentAt: now, before: (asgBefore as any) ?? null });
    throw e;
  }
  await sb.from("coaching_session_forms").update({ message_id: messageId }).eq("id", linkId);
  try {
    const { pushNewMessage } = await import("@/lib/push/message-push.server");
    await pushNewMessage(sb, { id: messageId, client_id: s.client_id, sender_id: userId, sender_role: "admin", is_internal_note: false, body: note || SEND_BODY(f.title), attachments: [] } as any);
  } catch (e) {
    console.warn("[meeting-forms] push failed", e);
  }
  const { logSessionEvent } = await import("./sessions.server");
  await logSessionEvent(sb, {
    sessionId: s.id,
    clientId: s.client_id,
    actorId: userId,
    actor: "coach",
    action: "form_sent",
    detail: { link_id: linkId, form_id: f.id, message_id: messageId },
  });
  return { linkId, already: false, sent: true, messageId };
}

/**
 * The assignment a meeting's send writes (one row per client and form, shared
 * with every other send): who and when, the meeting it came from, and the same
 * fresh-copy rule as the chat's send for a form they keep updating. The
 * pre-call form's own question keys never ride along on another form.
 */
async function upsertAssignment(sb: Db, x: { form: any; clientId: string; sessionId: string; userId: string; now: string }) {
  const { form, clientId, now } = x;
  const { data: existing } = await sb.from("nf_assignments").select("settings").eq("form_id", form.id).eq("client_id", clientId).maybeSingle();
  const settings: Record<string, unknown> = { ...(((existing as any)?.settings ?? {}) as Record<string, unknown>) };
  delete settings.ask_keys;
  delete settings.ask_labels;
  settings.session_id = x.sessionId;
  const prepForm = form.settings?.competition_cue_profile === true;
  if (prepForm) {
    // a general send: earlier meet contexts are kept (an old chat card never retargets)
    const history: Record<string, unknown> = { ...((settings.prep_competitions ?? {}) as Record<string, unknown>) };
    const previous = typeof settings.competition_id === "string" ? settings.competition_id : "general";
    if (existing && !(previous in history)) history[previous] = settings.meet ?? null;
    history.general = null;
    settings.prep_competitions = history;
    delete settings.competition_id;
    delete settings.meet;
  }
  if (form.allow_updates && !prepForm) {
    // one copy they keep updating: a fresh copy only once the last is 45+ days old
    const { data: last } = await sb
      .from("nf_submissions")
      .select("status, created_at")
      .eq("form_id", form.id)
      .eq("client_id", clientId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (last && (last as any).status !== "in_progress" && Date.now() - Date.parse((last as any).created_at) > 45 * 86_400_000) settings.new_copy_since = now;
  }
  const { error } = await sb
    .from("nf_assignments")
    .upsert({ form_id: form.id, client_id: clientId, last_sent_by: x.userId, last_sent_at: now, settings }, { onConflict: "form_id,client_id" });
  if (error) throw new Error(error.message);
}

/**
 * A send that failed after its assignment was written puts it back: the row
 * it made goes, or the settings and last send it replaced come back, only
 * while it's still this send's (a later send is never undone). The database
 * stamps updated_at on any update, so that one moves. Never throws.
 */
async function restoreAssignment(
  sb: Db,
  x: { formId: string; clientId: string; sentAt: string; before: { settings: unknown; last_sent_at: string | null; last_sent_by: string | null } | null },
) {
  try {
    const mine = () => sb.from("nf_assignments");
    if (!x.before) {
      await mine().delete().eq("form_id", x.formId).eq("client_id", x.clientId).eq("last_sent_at", x.sentAt);
      return;
    }
    await mine()
      .update({ settings: x.before.settings ?? {}, last_sent_at: x.before.last_sent_at ?? null, last_sent_by: x.before.last_sent_by ?? null })
      .eq("form_id", x.formId)
      .eq("client_id", x.clientId)
      .eq("last_sent_at", x.sentAt);
  } catch (e) {
    console.warn("[meeting-forms] assignment not put back", x.formId, e);
  }
}

/** A form already out with them (or answered) followed for the meeting without a second card. */
async function trackWithoutSending(
  c: Caller,
  sb: Db,
  s: any,
  f: any,
  opts: { note: string | null; required?: boolean; reminders?: boolean },
): Promise<{ linkId: string | null; already: boolean; sent: boolean; messageId: string | null }> {
  if (f.id === PRE_CALL_FORM) throw new Error("The pre-call questions go out from this meeting. Send them instead.");
  const { data: asg } = await sb.from("nf_assignments").select("last_sent_at, updated_at").eq("form_id", f.id).eq("client_id", s.client_id).maybeSingle();
  const sentAt = (asg as any)?.last_sent_at ?? null;
  const fresh = sentAt && Date.now() - Date.parse(sentAt) <= 30 * 86_400_000;
  if (fresh && sendableFromMeeting(f)) {
    // a send another meeting made is that meeting's: one answer never counts for two
    const { data: others } = await sb
      .from("coaching_session_forms")
      .select("id")
      .eq("client_id", s.client_id)
      .eq("form_id", f.id)
      .eq("kind", "sent")
      .neq("session_id", s.id)
      .neq("status", "cancelled")
      .gte("sent_at", new Date(Date.parse(sentAt) - 60_000).toISOString())
      .limit(1);
    if (others?.length) throw new Error("It was sent for another meeting. Send it again for this one.");
    const { data: row, error } = await sb
      .from("coaching_session_forms")
      .insert({
        session_id: s.id,
        client_id: s.client_id,
        form_id: f.id,
        source: "native",
        kind: "sent",
        status: "sent",
        required: !!opts.required,
        reminders_enabled: opts.reminders !== false,
        note: opts.note,
        sent_at: sentAt,
        sent_by: c.userId,
        created_by: c.userId,
      })
      .select("id")
      .maybeSingle();
    if (error && error.code !== "23505") throw new Error(error.message);
    return { linkId: (row as any)?.id ?? null, already: !row, sent: false, messageId: null };
  }
  const { data: sub } = await sb
    .from("nf_submissions")
    .select("id")
    .eq("form_id", f.id)
    .eq("client_id", s.client_id)
    .neq("status", "in_progress")
    .order("submitted_at", { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  if (!sub) throw new Error("It hasn't been sent to them yet. Send it instead.");
  const r = await linkPriorAnswer(c, { sessionId: s.id, submissionId: (sub as any).id });
  return { linkId: r.linkId, already: r.already, sent: false, messageId: null };
}

/** Answers already on file (a form submission or a weekly check-in) linked to the meeting. */
export async function linkPriorAnswer(
  c: Caller,
  data: { sessionId: string; submissionId?: string | null; checkinId?: string | null },
): Promise<{ linkId: string | null; already: boolean }> {
  const { session: s, sb } = await reachMeeting(c, data.sessionId);
  if (!data.submissionId === !data.checkinId) throw new Error("Pick one answer to link.");
  if (data.checkinId) {
    const { data: ci } = await sb.from("messenger_checkins").select("id, client_id, status, submitted_at, reviewed_at").eq("id", data.checkinId).maybeSingle();
    if (!ci || (ci as any).client_id !== s.client_id) throw new Error("That check-in isn't theirs.");
    if (!(ci as any).submitted_at && (ci as any).status !== "completed") throw new Error("They haven't sent that check-in yet.");
    const { data: row, error } = await sb
      .from("coaching_session_forms")
      .insert({
        session_id: s.id,
        client_id: s.client_id,
        source: "checkin",
        kind: "prior",
        checkin_id: (ci as any).id,
        status: (ci as any).reviewed_at ? "reviewed" : "submitted",
        submitted_at: (ci as any).submitted_at ?? null,
        created_by: c.userId,
      })
      .select("id")
      .maybeSingle();
    if (error) {
      if (error.code === "23505") return { linkId: null, already: true };
      throw new Error(error.message);
    }
    await logLink(sb, s, c.userId, { link_id: (row as any).id, checkin_id: (ci as any).id });
    return { linkId: (row as any).id, already: false };
  }
  const { data: sub } = await sb
    .from("nf_submissions")
    .select("id, client_id, form_id, status, submitted_at, reviewed_at, answers_updated_at")
    .eq("id", data.submissionId)
    .maybeSingle();
  if (!sub || (sub as any).client_id !== s.client_id) throw new Error("Those answers aren't theirs.");
  if ((sub as any).status === "in_progress") throw new Error("They haven't sent those answers yet.");
  const { data: existing } = await sb
    .from("coaching_session_forms")
    .select("id, kind, status, submission_id")
    .eq("session_id", s.id)
    .eq("form_id", (sub as any).form_id)
    .eq("source", "native")
    .neq("status", "cancelled")
    .maybeSingle();
  if (existing) {
    if ((existing as any).submission_id === (sub as any).id) return { linkId: (existing as any).id, already: true };
    if ((existing as any).kind === "sent" && !["submitted", "reviewed"].includes((existing as any).status))
      throw new Error("This form is out with them for this meeting. Remove it first to link earlier answers.");
    throw new Error("Answers to this form are linked already. Remove them first to link others.");
  }
  const reviewed = !!(sub as any).reviewed_at || (sub as any).status === "reviewed";
  const { data: row, error } = await sb
    .from("coaching_session_forms")
    .insert({
      session_id: s.id,
      client_id: s.client_id,
      form_id: (sub as any).form_id,
      source: "native",
      kind: "prior",
      submission_id: (sub as any).id,
      status: reviewed ? "reviewed" : "submitted",
      submitted_at: (sub as any).submitted_at ?? null,
      answers_updated_at: (sub as any).answers_updated_at ?? (sub as any).submitted_at ?? null,
      created_by: c.userId,
    })
    .select("id")
    .maybeSingle();
  if (error) {
    if (error.code === "23505") return { linkId: null, already: true };
    throw new Error(error.message);
  }
  await logLink(sb, s, c.userId, { link_id: (row as any).id, submission_id: (sub as any).id });
  return { linkId: (row as any).id, already: false };
}

async function logLink(sb: Db, s: any, userId: string, detail: Record<string, unknown>) {
  const { logSessionEvent } = await import("./sessions.server");
  await logSessionEvent(sb, { sessionId: s.id, clientId: s.client_id, actorId: userId, actor: "coach", action: "form_linked", detail });
  // the plan reads it at its next refresh, merged (the coach's edits kept)
  if (OPEN_MEETING.has(s.status)) await sb.from("coaching_sessions").update({ prep_refreshed_at: null }).eq("id", s.id);
}

/** What can be linked: their recent form answers and weekly check-ins, newest first. */
export async function listPriorAnswers(c: Caller, data: { sessionId: string }) {
  const { session: s, sb } = await reachMeeting(c, data.sessionId);
  const since = new Date(Date.now() - 365 * 86_400_000).toISOString();
  const [{ data: subs }, { data: checkins }, { data: linked }] = await Promise.all([
    sb
      .from("nf_submissions")
      .select("id, form_id, status, submitted_at, created_at")
      .eq("client_id", s.client_id)
      .neq("status", "in_progress")
      .gte("created_at", since)
      .order("submitted_at", { ascending: false, nullsFirst: false })
      .limit(40),
    sb
      .from("messenger_checkins")
      .select("id, task_type, status, submitted_at")
      .eq("client_id", s.client_id)
      .not("submitted_at", "is", null)
      .gte("submitted_at", new Date(Date.now() - 120 * 86_400_000).toISOString())
      .order("submitted_at", { ascending: false })
      .limit(12),
    sb.from("coaching_session_forms").select("submission_id, checkin_id").eq("session_id", s.id).neq("status", "cancelled"),
  ]);
  const formIds = [...new Set(((subs ?? []) as any[]).map((x) => x.form_id))];
  const { data: forms } = formIds.length ? await sb.from("nf_forms").select("id, title").in("id", formIds) : { data: [] };
  const titleOf = new Map(((forms ?? []) as any[]).map((f) => [f.id, f.title as string]));
  const linkedSubs = new Set(((linked ?? []) as any[]).map((l) => l.submission_id).filter(Boolean));
  const linkedCheckins = new Set(((linked ?? []) as any[]).map((l) => l.checkin_id).filter(Boolean));
  const items = [
    ...((subs ?? []) as any[]).map((x) => ({
      source: "native" as const,
      id: x.id as string,
      formId: x.form_id as string,
      title: titleOf.get(x.form_id) ?? "Form",
      submittedAt: (x.submitted_at ?? x.created_at) as string,
      linked: linkedSubs.has(x.id),
    })),
    ...((checkins ?? []) as any[])
      .filter((x) => x.task_type === "weekly_checkin" || !x.task_type)
      .map((x) => ({ source: "checkin" as const, id: x.id as string, formId: null, title: "Weekly check-in", submittedAt: x.submitted_at as string, linked: linkedCheckins.has(x.id) })),
  ].sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));
  return { items };
}

/** Taken off the meeting (the card in their chat stays: they can still answer it). */
export async function unlinkMeetingForm(c: Caller, data: { linkId: string }) {
  const { link, session: s, sb } = await reachLink(c, data.linkId);
  if (link.status === "cancelled") return { ok: true, linkId: link.id };
  const { error } = await sb.from("coaching_session_forms").update({ status: "cancelled", updates_available: false }).eq("id", link.id);
  if (error) throw new Error(error.message);
  const { logSessionEvent } = await import("./sessions.server");
  await logSessionEvent(sb, { sessionId: s.id, clientId: s.client_id, actorId: c.userId, actor: "coach", action: "form_removed", detail: { link_id: link.id, was: link.status } });
  if (OPEN_MEETING.has(s.status)) await sb.from("coaching_sessions").update({ prep_refreshed_at: null }).eq("id", s.id);
  return { ok: true, linkId: link.id };
}

/** Undo of a removal: back as it was (its status is read again). */
export async function restoreMeetingForm(c: Caller, data: { linkId: string }) {
  const { link, session: s, sb } = await reachLink(c, data.linkId);
  if (link.status !== "cancelled") return { ok: true };
  const back = link.submission_id || link.checkin_id ? "submitted" : "sent";
  const { error } = await sb.from("coaching_session_forms").update({ status: back }).eq("id", link.id);
  if (error) {
    if (error.code === "23505") throw new Error("This form is linked again already.");
    throw new Error(error.message);
  }
  if (OPEN_MEETING.has(s.status)) await sb.from("coaching_sessions").update({ prep_refreshed_at: null }).eq("id", s.id);
  return { ok: true };
}

/** Required (optional by default) and this form's reminder. */
export async function setMeetingFormOptions(c: Caller, data: { linkId: string; required?: boolean; reminders?: boolean }) {
  const { link, sb } = await reachLink(c, data.linkId);
  const patch: Record<string, unknown> = {};
  if (typeof data.required === "boolean") patch.required = data.required;
  if (typeof data.reminders === "boolean") patch.reminders_enabled = data.reminders;
  if (!Object.keys(patch).length) return { ok: true };
  const { error } = await sb.from("coaching_session_forms").update(patch).eq("id", link.id);
  if (error) throw new Error(error.message);
  return { ok: true };
}

/** The coach's nudge: one push to the client, at most once a day per form. */
export async function remindMeetingForm(c: Caller, data: { linkId: string }) {
  const { link, session: s, sb } = await reachLink(c, data.linkId);
  if (link.kind !== "sent" || link.source !== "native" || !link.form_id) throw new Error("Only a form sent for this meeting can be reminded.");
  if (!["sent", "in_progress"].includes(link.status)) return { sent: false, reason: "answered" as const };
  const { data: client } = await sb.from("clients").select("user_id, archived").eq("id", s.client_id).maybeSingle();
  if (!(client as any)?.user_id || (client as any)?.archived) throw new Error("They don't have the app, so there's nowhere to remind them.");
  const now = new Date();
  const last = link.last_reminded_at ? Date.parse(link.last_reminded_at) : NaN;
  if (Number.isFinite(last) && now.getTime() - last < 20 * 3_600_000) return { sent: false, reason: "today" as const };
  // claimed on the row first: two taps, one push
  const q = sb.from("coaching_session_forms").update({ reminder_count: Number(link.reminder_count ?? 0) + 1, last_reminded_at: now.toISOString() }).eq("id", link.id);
  const { data: got } = await (link.last_reminded_at ? q.eq("last_reminded_at", link.last_reminded_at) : q.is("last_reminded_at", null)).select("id");
  if (!got?.length) return { sent: false, reason: "today" as const };
  const { data: form } = await sb.from("nf_forms").select("title").eq("id", link.form_id).maybeSingle();
  const { sendWebPushToUser } = await import("@/lib/push/push.server");
  const { formReminderWords, meetingDayWord } = await import("./form-reminders.server");
  const { data: pref } = await sb.from("push_notification_preferences").select("timezone").eq("user_id", (client as any).user_id).maybeSingle();
  const day = s.scheduled_at ? meetingDayWord(s.scheduled_at, now, (pref as any)?.timezone) : "soon";
  const words = formReminderWords({ count: 1, partial: link.status === "in_progress", day, title: (form as any)?.title ?? null });
  const res = await sendWebPushToUser(
    sb,
    (client as any).user_id,
    { title: words.title, body: words.body, url: `/portal/check-ins/${link.form_id}`, tag: `meeting-forms:${s.id}` },
    { category: "reminders", eventKey: `meeting_form:${link.id}:nudge:${now.toISOString().slice(0, 10)}` },
  );
  const { logSessionEvent } = await import("./sessions.server");
  await logSessionEvent(sb, { sessionId: s.id, clientId: s.client_id, actorId: c.userId, actor: "coach", action: "form_reminded", detail: { link_id: link.id, sent: res.sent > 0 } });
  return { sent: res.sent > 0, reason: res.sent > 0 ? null : ("held" as const) };
}

/** The coach looked: the "new answers" marks clear. */
export async function markMeetingFormsSeen(c: Caller, data: { sessionId: string; linkId?: string | null }) {
  const { session: s, sb } = await reachMeeting(c, data.sessionId);
  let q = sb.from("coaching_session_forms").update({ updates_available: false, answers_seen_at: new Date().toISOString() }).eq("session_id", s.id).eq("updates_available", true);
  if (data.linkId) q = q.eq("id", data.linkId);
  const { error } = await q;
  if (error) throw new Error(error.message);
  return { ok: true };
}

/* ─────────────────────────── Suggestions ─────────────────────────── */

export type MeetingFormSuggestion = {
  formId: string | null;
  checkinId: string | null;
  title: string;
  reason: string;
  /** send: ask now; link: their recent answers are on file (or it's a setup form) */
  action: "send" | "link";
  submissionId: string | null;
  answeredAt: string | null;
  linked: boolean;
};

/** Forms worth linking for what the meeting is for, with what's already on file. */
export async function suggestMeetingForms(c: Caller, data: { clientId: string; purpose?: string | null; sessionId?: string | null }) {
  await reachClientOnly(c, data.clientId);
  const sb = await admin();
  const db = await readerFor(c, sb);
  const { data: forms, error } = await db.from("nf_forms").select("id, title, form_type, category, archived, settings");
  if (error) throw new Error(error.message);
  const picks = formsForPurpose(data.purpose ?? null, (forms ?? []) as PurposeForm[]);
  const ids = picks.map((p) => p.formId);
  const [{ data: subs }, { data: client }, linkedRes, checkinRes] = await Promise.all([
    ids.length
      ? sb
          .from("nf_submissions")
          .select("id, form_id, status, submitted_at, created_at")
          .eq("client_id", data.clientId)
          .in("form_id", ids)
          .neq("status", "in_progress")
          .order("submitted_at", { ascending: false, nullsFirst: false })
          .limit(60)
      : { data: [] },
    sb.from("clients").select("user_id").eq("id", data.clientId).maybeSingle(),
    data.sessionId
      ? sb.from("coaching_session_forms").select("session_id, client_id, form_id, checkin_id").eq("session_id", data.sessionId).neq("status", "cancelled")
      : { data: [] },
    sb
      .from("messenger_checkins")
      .select("id, task_type, submitted_at")
      .eq("client_id", data.clientId)
      .not("submitted_at", "is", null)
      .gte("submitted_at", new Date(Date.now() - 21 * 86_400_000).toISOString())
      .order("submitted_at", { ascending: false })
      .limit(1),
  ]);
  const linkedRows = ((linkedRes.data ?? []) as any[]).filter((l) => l.client_id === data.clientId);
  const linkedForms = new Set(linkedRows.map((l) => l.form_id).filter(Boolean));
  const linkedCheckins = new Set(linkedRows.map((l) => l.checkin_id).filter(Boolean));
  const titleOf = new Map(((forms ?? []) as any[]).map((f) => [f.id, f.title as string]));
  const latest = new Map<string, any>();
  for (const x of (subs ?? []) as any[]) if (!latest.has(x.form_id)) latest.set(x.form_id, x);
  const now = new Date();
  const day = shortDay;
  const out: MeetingFormSuggestion[] = [];
  for (const p of picks) {
    const last = latest.get(p.formId);
    const at = last ? (last.submitted_at ?? last.created_at) : null;
    const asLink = p.priorOnly || preferPrior(p.formId, at, now);
    if (p.priorOnly && !last) continue; // a setup form they never filled in: nothing to link
    out.push({
      formId: p.formId,
      checkinId: null,
      title: titleOf.get(p.formId) ?? "Form",
      reason: asLink && at ? `${p.reason}. They answered it ${day(at)}` : p.reason,
      action: asLink ? "link" : "send",
      submissionId: asLink ? (last?.id ?? null) : null,
      answeredAt: at,
      linked: linkedForms.has(p.formId),
    });
  }
  // a progress review reads their latest weekly check-in
  const ci = ((checkinRes.data ?? []) as any[])[0];
  const purpose = purposeOf(data.purpose ?? null);
  if (ci && (purpose === "progress_review" || purpose === "training_feedback" || purpose === "nutrition_review")) {
    out.unshift({
      formId: null,
      checkinId: ci.id,
      title: "Weekly check-in",
      reason: `Their latest check-in, ${day(ci.submitted_at)}`,
      action: "link",
      submissionId: null,
      answeredAt: ci.submitted_at,
      linked: linkedCheckins.has(ci.id),
    });
  }
  return { suggestions: out, hasApp: !!(client as any)?.user_id };
}

/* ─────────────────────────── A linked form came in ─────────────────────────── */

/** Who's told about a meeting: its coach, else the booking's host, else the client's coach. */
async function meetingCoachUser(sb: Db, s: any): Promise<string | null> {
  if (s.coach_user_id) return s.coach_user_id;
  if (s.pt_session_id) {
    const { data: pt } = await sb.from("pt_sessions").select("host_coach_id").eq("id", s.pt_session_id).maybeSingle();
    if ((pt as any)?.host_coach_id) {
      const { data: coach } = await sb.from("coaches").select("user_id").eq("id", (pt as any).host_coach_id).maybeSingle();
      if ((coach as any)?.user_id) return (coach as any).user_id;
    }
  }
  const { coachUserOf } = await import("./meetings.server");
  return coachUserOf(sb, s.client_id);
}

/**
 * A submission came in (the form_submitted event): every meeting it belongs to
 * is settled (status, answers, the "new answers" mark) and, with `push`, the
 * meeting's coach is told once per link (opens the meeting). Returns who was
 * told, so the generic "Form from …" push leaves them out. Never throws.
 */
export async function notifyMeetingFormAnswered(
  sb: Db,
  submissionId: string,
  opts: { actorUserId?: string | null; push?: boolean } = {},
): Promise<{ notified: string[]; sessions: string[] }> {
  const none = { notified: [] as string[], sessions: [] as string[] };
  if (!CALLS_MEETINGS_RELEASED) return none;
  try {
    const { data: sub } = await sb.from("nf_submissions").select("id, client_id, form_id, status").eq("id", submissionId).maybeSingle();
    if (!sub || (sub as any).status === "in_progress") return none;
    const { data: rows } = await sb
      .from("coaching_session_forms")
      .select("session_id")
      .eq("client_id", (sub as any).client_id)
      .eq("form_id", (sub as any).form_id)
      .eq("source", "native")
      .eq("kind", "sent")
      .neq("status", "cancelled");
    const ids = [...new Set(((rows ?? []) as any[]).map((r) => r.session_id))];
    if (!ids.length) return none;
    const { data: sessions } = await sb.from("coaching_sessions").select("*").in("id", ids).in("status", ["preparing", "ready", "live"]);
    const notified = new Set<string>();
    const touched: string[] = [];
    const { notifyAppEvent, staffUserIdsForClient } = await import("@/lib/push/app-events.server");
    // who still reaches the client now (their coach, the admins, a handler): read once, only if someone's told
    const reachOf = new Map<string, Set<string>>();
    for (const s of (sessions ?? []) as any[]) {
      const { links } = await syncMeetingForms(sb, s);
      const won = links.filter((l) => l.kind === "sent" && l.submissionId === (sub as any).id && (l.status === "submitted" || l.status === "reviewed"));
      if (!won.length) continue;
      touched.push(s.id);
      if (opts.push === false) continue;
      const coach = await meetingCoachUser(sb, s);
      if (!coach || coach === opts.actorUserId) continue;
      // the meeting's coach no longer reaching them (reassigned, access ended) hears nothing: the
      // generic push goes to whoever does, since only those told here are left out of it
      if (!reachOf.has(s.client_id)) reachOf.set(s.client_id, new Set(await staffUserIdsForClient(sb, s.client_id)));
      if (!reachOf.get(s.client_id)!.has(coach)) continue;
      for (const l of won) {
        await notifyAppEvent(sb, "meeting_form_answered", {
          clientId: s.client_id,
          sourceId: l.id,
          target: s.id,
          actorUserId: opts.actorUserId ?? null,
          recipients: [coach],
        });
      }
      notified.add(coach);
    }
    return { notified: [...notified], sessions: touched };
  } catch (e) {
    console.warn("[meeting-forms] answered", submissionId, e);
    return none;
  }
}
