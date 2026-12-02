/**
 * Calls & Meetings, the workspace (Dec 2 2026, docs/COACHING_SESSIONS.md):
 * every meeting a coach has across their clients in one read, as tabs:
 * Suggested (the sweep's suggestions, suggestions.server.ts), Upcoming (booked
 * meetings, and booked calls whose plan isn't made yet), Presentations
 * (meetings with a deck, or not booked yet) and History (finished meetings,
 * and ones whose time passed with nothing logged). Read with the coach's own
 * login (RLS), then narrowed to what's theirs: a coach sees their own clients'
 * meetings and the ones they host, never another coach's because a handling
 * window happens to let them read the client; an admin sees everyone's, with
 * a coach filter. Writes (a suggestion snoozed, dismissed, taken on) are the
 * server's after the same check as every meeting write (assertReach).
 */
import { NOT_TRAINING_FILTER, isTrainingSessionType } from "@/lib/booking-types";
import { appointmentState, SELF_BOOKED_VIA, type AppointmentState } from "./lifecycle";
import { sharedMeetingTitle, snoozeUntil as snoozeDate, type Evidence } from "./suggestions";
import type { Caller } from "./sessions.ops.server";

const DAY = 86_400_000;
export const HISTORY_PAGE = 25;

type Db = any;

export type MeetingMethodWord = "meet" | "phone" | "in_person" | "custom";

export type SuggestedItem = {
  id: string;
  clientId: string;
  name: string;
  coachUserId: string | null;
  kind: string;
  level: "touch_base" | "call";
  purpose: string;
  reasons: string[];
  evidence: Evidence[];
  minutes: number | null;
  timing: string | null;
  windowFrom: string | null;
  windowTo: string | null;
  formId: string | null;
  formTitle: string | null;
  formReason: string | null;
  priority: number;
  status: "open" | "snoozed";
  snoozeUntil: string | null;
  /** the meeting built ahead for it, when there's one */
  sessionId: string | null;
  /** a one-line note the pre-build left (not enough on file yet) */
  planNote: string | null;
  createdAt: string;
};

export type UpcomingItem = {
  key: string;
  sessionId: string | null;
  ptSessionId: string | null;
  clientId: string;
  name: string;
  title: string;
  purpose: string | null;
  at: string;
  minutes: number | null;
  status: string;
  method: MeetingMethodWord | null;
  joinUrl: string | null;
  phoneDirection: "coach_calls" | "client_calls" | null;
  location: string | null;
  state: AppointmentState | null;
  changes: number;
  reviewed: boolean;
  hasDeck: boolean;
  forms: { linked: number; answered: number; updates: boolean };
};

export type PresentationItem = {
  sessionId: string;
  clientId: string;
  name: string;
  title: string;
  purpose: string | null;
  at: string | null;
  status: string;
  hasDeck: boolean;
  deckEditedAt: string | null;
  updatedAt: string;
  booked: boolean;
  fromSuggestion: boolean;
  forms: { linked: number; answered: number; updates: boolean };
};

export type HistoryItem = {
  key: string;
  sessionId: string | null;
  ptSessionId: string | null;
  clientId: string;
  name: string;
  title: string;
  at: string;
  status: "done" | "cancelled" | "needs_log";
  format: string | null;
  analysis: string | null;
  recapSent: boolean;
  hasTranscript: boolean;
};

const nameOf = (c: any) => c?.preferred_name || c?.first_name || c?.full_name || "Client";
/** A meeting by what it's about: its event (a meet, a goal, the coach's words), else its purpose. */
const titleOf = (s: any) => s.event?.title || s.purpose?.trim() || "General meeting";

/**
 * How a booked call happens, read from the booking (pt_sessions.meeting_method;
 * older bookings: Meet when it asked for a link, a phone or a place from its
 * location words).
 */
export function callMethodOf(pt: { meeting_method?: string | null; wants_meet?: boolean | null; meet_link?: string | null; join_url?: string | null; location?: string | null }): MeetingMethodWord | null {
  if (pt.meeting_method && ["meet", "phone", "in_person", "custom"].includes(pt.meeting_method)) return pt.meeting_method as MeetingMethodWord;
  if (pt.wants_meet || pt.meet_link) return "meet";
  if (pt.join_url) return "custom";
  const loc = String(pt.location ?? "").trim();
  if (/^phone|phone call/i.test(loc)) return "phone";
  if (/^video|video call|meet\.google|zoom\.us/i.test(loc)) return "meet";
  return loc ? "in_person" : null;
}

async function staffOf(c: Caller): Promise<{ isAdmin: boolean; coachId: string | null }> {
  const [{ data: admin }, { data: coach }, { data: coachId }] = await Promise.all([
    c.supabase.rpc("has_role", { _user_id: c.userId, _role: "admin" }),
    c.supabase.rpc("has_role", { _user_id: c.userId, _role: "coach" }),
    c.supabase.rpc("current_coach_id"),
  ]);
  if (!admin && !coach) throw new Error("Coach access required");
  return { isAdmin: !!admin, coachId: (coachId as string | null) ?? null };
}

/**
 * Whose meetings the workspace shows: a coach's own (their assigned clients,
 * and meetings they host), or for an admin everyone's unless they picked a
 * coach. `null` = everyone (admin only).
 */
async function scopeOf(c: Caller, staff: { isAdmin: boolean; coachId: string | null }, coachUserId: string | null | undefined) {
  let userId: string | null = null;
  let coachId: string | null = null;
  if (staff.isAdmin) {
    if (!coachUserId) return null;
    userId = coachUserId;
    const { data } = await c.supabase.from("coaches").select("id").eq("user_id", coachUserId).limit(1);
    coachId = (data?.[0] as any)?.id ?? null;
  } else {
    userId = c.userId;
    coachId = staff.coachId;
  }
  const clientIds: string[] = [];
  if (coachId) {
    const { data, error } = await c.supabase.from("clients").select("id").eq("assigned_coach_id", coachId).limit(3000);
    if (error) throw new Error(error.message);
    clientIds.push(...((data ?? []) as any[]).map((r) => r.id as string));
  }
  return { userId, coachId, clientIds };
}

type Scope = Awaited<ReturnType<typeof scopeOf>>;

/** A PostgREST `or` that keeps a scope's rows: their clients, or rows they're the coach on. */
function scopeOr(scope: NonNullable<Scope>, coachCol: string, coachVal: string | null): string {
  const parts: string[] = [];
  if (scope.clientIds.length) parts.push(`client_id.in.(${scope.clientIds.join(",")})`);
  if (coachVal) parts.push(`${coachCol}.eq.${coachVal}`);
  return parts.length ? parts.join(",") : `client_id.eq.00000000-0000-0000-0000-000000000000`;
}

const winnipegToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Winnipeg", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

export async function getMeetingsWorkspace(c: Caller, data: { coachUserId?: string | null }) {
  const staff = await staffOf(c);
  const scope = await scopeOf(c, staff, data.coachUserId ?? null);
  const sb = c.supabase;
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const sixtyAgo = new Date(now - 60 * DAY).toISOString();
  const thirtyAgo = new Date(now - 30 * DAY).toISOString();
  const in30 = new Date(now + 30 * DAY).toISOString();
  const scoped = <Q,>(q: any, col: "coach_user_id" | "host_coach_id", val: string | null): Q => (scope ? q.or(scopeOr(scope, col, val)) : q);

  const [sugRes, sessRes, callsRes, pastCallsRes, coachesRes] = await Promise.all([
    scoped<any>(
      sb
        .from("meeting_suggestions")
        .select("id, client_id, coach_user_id, kind, level, purpose, reasons, evidence, minutes, timing, window_from, window_to, form_id, form_reason, priority, status, snooze_until, session_id, created_at, clients(full_name, first_name, preferred_name), nf_forms(title)")
        .in("status", ["open", "snoozed"]),
      "coach_user_id",
      scope?.userId ?? null,
    )
      .order("priority", { ascending: false })
      .limit(120),
    scoped<any>(
      sb
        .from("coaching_sessions")
        .select("id, client_id, coach_user_id, status, format, scheduled_at, created_at, updated_at, minutes, event, purpose, pt_session_id, deck_updated_at, suggestion_id, auto_prepared, coach_reviewed_at, changes, form_updates_at, clients(full_name, first_name, preferred_name)")
        .in("status", ["preparing", "ready", "live"])
        .gte("created_at", new Date(now - 120 * DAY).toISOString()),
      "coach_user_id",
      scope?.userId ?? null,
    )
      .order("created_at", { ascending: false })
      .limit(300),
    // booked calls ahead (never training), with or without their meeting yet
    scoped<any>(
      sb
        .from("pt_sessions")
        .select("id, client_id, title, session_type, starts_at, ends_at, location, meet_link, join_url, meeting_method, wants_meet, phone_direction, host_coach_id, status, booked_via, client_confirmed_at, confirmation_requested_at, start_time, end_time, created_at, clients(full_name, first_name, preferred_name)")
        .eq("status", "Scheduled")
        .gte("starts_at", new Date(now - 2 * 3_600_000).toISOString())
        .lte("starts_at", in30)
        .or(NOT_TRAINING_FILTER),
      "host_coach_id",
      scope?.coachId ?? null,
    )
      .order("starts_at")
      .limit(150),
    // calls that happened in the last two weeks: one with no meeting written up needs logging
    scoped<any>(
      sb
        .from("pt_sessions")
        .select("id, client_id, title, session_type, starts_at, start_time, end_time, status, clients(full_name, first_name, preferred_name)")
        .in("status", ["Scheduled", "Completed"])
        .gte("starts_at", new Date(now - 14 * DAY).toISOString())
        .lt("starts_at", new Date(now - 60 * 60_000).toISOString())
        .or(NOT_TRAINING_FILTER),
      "host_coach_id",
      scope?.coachId ?? null,
    )
      .order("starts_at", { ascending: false })
      .limit(80),
    staff.isAdmin
      ? sb.from("coaches").select("id, user_id, full_name, first_name, status, archived").not("user_id", "is", null).order("full_name")
      : Promise.resolve({ data: [], error: null }),
  ]);
  for (const r of [sugRes, sessRes, callsRes]) if (r.error) throw new Error(r.error.message);

  let suggestions = ((sugRes.data ?? []) as any[]);
  let sessions = (sessRes.data ?? []) as any[];
  const calls = ((callsRes.data ?? []) as any[]).filter((p) => !isTrainingSessionType(p.session_type));
  const pastCalls = ((pastCallsRes.data ?? []) as any[]).filter((p) => !isTrainingSessionType(p.session_type));

  // every meeting (any status) behind these calls, so a call is listed once
  const ptIds = [...new Set([...calls, ...pastCalls].map((p) => p.id as string))];
  const { data: byPtRows } = ptIds.length
    ? await sb.from("coaching_sessions").select("id, pt_session_id, status").in("pt_session_id", ptIds).neq("status", "cancelled")
    : { data: [] as any[] };
  const meetingOfPt = new Map(((byPtRows ?? []) as any[]).map((r) => [r.pt_session_id as string, r]));

  // a suggestion that's been booked (its meeting got a booking, or a call booked since) isn't waiting any more
  const sessionById = new Map(sessions.map((s) => [s.id as string, s]));
  const callBookedAfter = new Map<string, string>();
  for (const p of calls) {
    const prev = callBookedAfter.get(p.client_id);
    const at = String(p.created_at ?? p.starts_at ?? "");
    if (!prev || at > prev) callBookedAfter.set(p.client_id, at);
  }
  const nowBooked: string[] = [];
  suggestions = suggestions.filter((s) => {
    const pre = s.session_id ? sessionById.get(s.session_id) : null;
    const booked = (pre && pre.pt_session_id) || (callBookedAfter.get(s.client_id) ?? "") > s.created_at;
    if (booked) nowBooked.push(s.id);
    return !booked;
  });
  if (nowBooked.length) {
    const { admin } = await import("./sessions.server");
    const adminDb = await admin();
    const { data: flipped } = await adminDb
      .from("meeting_suggestions")
      .update({ status: "booked", decided_at: nowIso })
      .in("id", nowBooked)
      .in("status", ["open", "snoozed"])
      .select("id, session_id");
    // the booked call has its own meeting: an untouched pre-built one goes, as the sweep's would (one meeting per conversation)
    const gone = new Set<string>();
    const { cancelIfUntouched } = await import("./suggestions.server");
    for (const f of (flipped ?? []) as any[]) {
      if (f.session_id && (await cancelIfUntouched(adminDb, f.session_id))) gone.add(f.session_id);
    }
    if (gone.size) sessions = sessions.filter((s) => !gone.has(s.id));
  }
  const waitingSuggestion = new Set(suggestions.map((s) => s.id as string));

  // linked forms: how many, answered, anything new since the coach looked
  const sessionIds = sessions.map((s) => s.id as string);
  const { data: formRows } = sessionIds.length
    ? await sb.from("coaching_session_forms").select("session_id, status, updates_available").in("session_id", sessionIds).neq("status", "cancelled")
    : { data: [] as any[] };
  const formsOf = new Map<string, { linked: number; answered: number; updates: boolean }>();
  for (const f of (formRows ?? []) as any[]) {
    const x = formsOf.get(f.session_id) ?? { linked: 0, answered: 0, updates: false };
    x.linked++;
    if (f.status === "submitted" || f.status === "reviewed") x.answered++;
    if (f.updates_available) x.updates = true;
    formsOf.set(f.session_id, x);
  }
  const noForms = { linked: 0, answered: 0, updates: false };

  const ptById = new Map(calls.map((p) => [p.id as string, p]));
  const stateOf = (pt: any): AppointmentState | null =>
    pt
      ? appointmentState({
          status: pt.status,
          startsAt: pt.starts_at,
          clientConfirmedAt: pt.client_confirmed_at,
          confirmationRequestedAt: pt.confirmation_requested_at,
          bookedByClient: SELF_BOOKED_VIA.has(String(pt.booked_via ?? "")),
        })
      : null;
  const changesOf = (s: any) => ((s.changes ?? []) as any[]).filter((x) => !s.coach_reviewed_at || x.at > s.coach_reviewed_at).length;
  const builtAhead = (s: any) => !!s.suggestion_id && waitingSuggestion.has(s.suggestion_id);

  // Upcoming: meetings with a time ahead (or live), and booked calls whose plan is still being made
  const upcoming: UpcomingItem[] = [];
  const pastCutoff = now - 2 * 3_600_000;
  /** its time has been and gone (an hour past its end): it's History's to log, never "upcoming" */
  const ended = (s: any) => !!s.scheduled_at && Date.parse(s.scheduled_at) + (s.minutes ?? 30) * 60_000 < now - 60 * 60_000;
  for (const s of sessions) {
    if (builtAhead(s) || ended(s)) continue;
    const pt = s.pt_session_id ? ptById.get(s.pt_session_id) : null;
    const at = s.scheduled_at ?? pt?.starts_at ?? null;
    if (!(s.status === "live" || (at && Date.parse(at) >= pastCutoff))) continue;
    upcoming.push({
      key: s.id,
      sessionId: s.id,
      ptSessionId: s.pt_session_id ?? null,
      clientId: s.client_id,
      name: nameOf(s.clients),
      title: titleOf(s),
      purpose: s.purpose ?? null,
      at: at ?? s.updated_at,
      minutes: s.minutes ?? null,
      status: s.status,
      method: pt ? callMethodOf(pt) : null,
      joinUrl: pt ? (pt.join_url ?? pt.meet_link ?? null) : null,
      phoneDirection: pt?.phone_direction ?? null,
      location: pt?.location ?? null,
      state: stateOf(pt),
      changes: changesOf(s),
      reviewed: !!s.coach_reviewed_at,
      hasDeck: !!s.deck_updated_at,
      forms: formsOf.get(s.id) ?? noForms,
    });
  }
  const listedPt = new Set(upcoming.map((u) => u.ptSessionId).filter(Boolean) as string[]);
  for (const p of calls) {
    if (listedPt.has(p.id)) continue;
    const m = meetingOfPt.get(p.id);
    // a meeting behind it this coach can't see (another coach's) isn't listed twice; one that's done isn't upcoming
    if (m && m.status !== "ready" && m.status !== "preparing" && m.status !== "live") continue;
    upcoming.push({
      key: `pt:${p.id}`,
      sessionId: m?.id ?? null,
      ptSessionId: p.id,
      clientId: p.client_id,
      name: nameOf(p.clients),
      title: p.title || p.session_type || "Call",
      purpose: null,
      at: p.starts_at,
      minutes: minutesOf(p),
      status: "booked",
      method: callMethodOf(p),
      joinUrl: p.join_url ?? p.meet_link ?? null,
      phoneDirection: p.phone_direction ?? null,
      location: p.location ?? null,
      state: stateOf(p),
      changes: 0,
      reviewed: false,
      hasDeck: false,
      forms: noForms,
    });
  }
  upcoming.sort((a, b) => a.at.localeCompare(b.at));

  // Presentations: meetings with a deck, or not booked yet (the ones still being suggested are Suggested's)
  const presentations: PresentationItem[] = sessions
    .filter((s) => !builtAhead(s) && s.status !== "live" && (s.deck_updated_at || (!s.scheduled_at && !s.pt_session_id && Date.parse(s.created_at) >= Date.parse(sixtyAgo))))
    .filter((s) => !(s.scheduled_at && Date.parse(s.scheduled_at) < pastCutoff))
    .map((s) => ({
      sessionId: s.id,
      clientId: s.client_id,
      name: nameOf(s.clients),
      title: titleOf(s),
      purpose: s.purpose ?? null,
      at: s.scheduled_at ?? null,
      status: s.status,
      hasDeck: !!s.deck_updated_at,
      deckEditedAt: s.deck_updated_at ?? null,
      updatedAt: s.updated_at,
      booked: !!s.pt_session_id || !!s.scheduled_at,
      fromSuggestion: !!s.suggestion_id,
      forms: formsOf.get(s.id) ?? noForms,
    }))
    .sort((a, b) => (b.deckEditedAt ?? b.updatedAt).localeCompare(a.deckEditedAt ?? a.updatedAt));

  // Needs logging: a meeting whose time passed while it was still ready, or a call that happened with no meeting
  const needsLogging: HistoryItem[] = [];
  for (const s of sessions) {
    if (!ended(s) || Date.parse(s.scheduled_at) < Date.parse(thirtyAgo)) continue;
    needsLogging.push({
      key: s.id,
      sessionId: s.id,
      ptSessionId: s.pt_session_id ?? null,
      clientId: s.client_id,
      name: nameOf(s.clients),
      title: titleOf(s),
      at: s.scheduled_at,
      status: "needs_log",
      format: s.format,
      analysis: null,
      recapSent: false,
      hasTranscript: false,
    });
  }
  const loggedPt = new Set(needsLogging.map((h) => h.ptSessionId).filter(Boolean) as string[]);
  for (const p of pastCalls) {
    if (loggedPt.has(p.id) || meetingOfPt.has(p.id)) continue;
    needsLogging.push({
      key: `pt:${p.id}`,
      sessionId: null,
      ptSessionId: p.id,
      clientId: p.client_id,
      name: nameOf(p.clients),
      title: p.title || p.session_type || "Call",
      at: p.starts_at,
      status: "needs_log",
      format: null,
      analysis: null,
      recapSent: false,
      hasTranscript: false,
    });
  }
  needsLogging.sort((a, b) => b.at.localeCompare(a.at));

  const history = await historyPage(c, scope, null);

  const toItem = (row: any) => suggestedItemOf(row, nameOf(row.clients));
  const today = winnipegToday();
  const open = suggestions.filter((s) => s.status === "open" || (s.status === "snoozed" && s.snooze_until && s.snooze_until <= today)).map(toItem);
  const snoozed = suggestions.filter((s) => s.status === "snoozed" && !(s.snooze_until && s.snooze_until <= today)).map(toItem);

  const coaches = ((coachesRes.data ?? []) as any[])
    .filter((x) => !x.archived && (x.status ?? "Active") === "Active")
    .map((x) => ({ userId: x.user_id as string, coachId: x.id as string, name: (x.full_name || x.first_name || "Coach") as string }));

  return {
    today,
    nowIso,
    isAdmin: staff.isAdmin,
    me: { userId: c.userId, coachId: staff.coachId },
    coachUserId: scope?.userId ?? null,
    coaches,
    counts: {
      suggested: open.length,
      snoozed: snoozed.length,
      upcoming: upcoming.length,
      presentations: presentations.length,
      needsLogging: needsLogging.length,
    },
    suggested: open,
    snoozed,
    upcoming,
    presentations,
    needsLogging,
    history,
  };
}

/** A suggestion row as the screens read it (the pre-build's note apart from the evidence). */
export function suggestedItemOf(s: any, name: string): SuggestedItem {
  const evidence = ((s.evidence ?? []) as Evidence[]).filter((e) => e && typeof e.label === "string");
  return {
    id: s.id,
    clientId: s.client_id,
    name,
    coachUserId: s.coach_user_id ?? null,
    kind: s.kind,
    level: s.level,
    purpose: s.purpose,
    reasons: ((s.reasons ?? []) as unknown[]).map(String).slice(0, 4),
    evidence: evidence.filter((e) => e.source !== "prebuild"),
    minutes: s.minutes ?? null,
    timing: s.timing ?? null,
    windowFrom: s.window_from ?? null,
    windowTo: s.window_to ?? null,
    formId: s.form_id ?? null,
    formTitle: s.nf_forms?.title ?? null,
    formReason: s.form_reason ?? null,
    priority: s.priority ?? 0,
    status: s.status,
    snoozeUntil: s.snooze_until ?? null,
    sessionId: s.session_id ?? null,
    planNote: evidence.find((e) => e.source === "prebuild")?.value ?? null,
    createdAt: s.created_at,
  };
}

function minutesOf(p: any): number | null {
  if (p.starts_at && p.ends_at) return Math.max(5, Math.round((Date.parse(p.ends_at) - Date.parse(p.starts_at)) / 60_000));
  if (p.start_time && p.end_time) {
    const [ah, am] = String(p.start_time).slice(0, 5).split(":").map(Number);
    const [bh, bm] = String(p.end_time).slice(0, 5).split(":").map(Number);
    const m = bh * 60 + bm - (ah * 60 + am);
    return m > 0 ? m : null;
  }
  return null;
}

/**
 * One page of finished meetings, newest first by when they happened (their
 * time, else when they were made): two reads merged, so a meeting with no
 * time sorts by when it was added and paging never skips one.
 */
async function historyPage(c: Caller, scope: Scope, cursor: string | null): Promise<{ items: HistoryItem[]; nextCursor: string | null }> {
  const sb = c.supabase;
  const cols = "id, client_id, coach_user_id, status, format, scheduled_at, created_at, event, purpose, pt_session_id, analysis_status, shared_at, transcript_path, clients(full_name, first_name, preferred_name)";
  const scopedQ = (q: any) => (scope ? q.or(scopeOr(scope, "coach_user_id", scope.userId)) : q);
  let timed = scopedQ(sb.from("coaching_sessions").select(cols).in("status", ["done", "cancelled"]).not("scheduled_at", "is", null));
  let untimed = scopedQ(sb.from("coaching_sessions").select(cols).in("status", ["done", "cancelled"]).is("scheduled_at", null));
  if (cursor) {
    timed = timed.lt("scheduled_at", cursor);
    untimed = untimed.lt("created_at", cursor);
  }
  const [a, b] = await Promise.all([
    timed.order("scheduled_at", { ascending: false }).limit(HISTORY_PAGE),
    untimed.order("created_at", { ascending: false }).limit(HISTORY_PAGE),
  ]);
  if (a.error) throw new Error(a.error.message);
  if (b.error) throw new Error(b.error.message);
  const rows = [...((a.data ?? []) as any[]), ...((b.data ?? []) as any[])]
    // a cancelled meeting that was never booked (a suggestion's untouched plan, one dropped) isn't history
    .filter((s) => s.status === "done" || !!s.pt_session_id)
    .map((s) => ({ s, at: (s.scheduled_at ?? s.created_at) as string }))
    .sort((x, y) => y.at.localeCompare(x.at));
  const more = (a.data ?? []).length === HISTORY_PAGE || (b.data ?? []).length === HISTORY_PAGE;
  const page = rows.slice(0, HISTORY_PAGE);
  return {
    items: page.map(({ s, at }) => ({
      key: s.id,
      sessionId: s.id,
      ptSessionId: s.pt_session_id ?? null,
      clientId: s.client_id,
      name: nameOf(s.clients),
      title: titleOf(s),
      at,
      status: s.status,
      format: s.format ?? null,
      analysis: s.analysis_status ?? null,
      recapSent: !!s.shared_at,
      hasTranscript: !!s.transcript_path,
    })),
    nextCursor: more && page.length ? page[page.length - 1].at : null,
  };
}

/** The next page of History. */
export async function getMeetingsHistory(c: Caller, data: { coachUserId?: string | null; cursor: string }) {
  const staff = await staffOf(c);
  const scope = await scopeOf(c, staff, data.coachUserId ?? null);
  return historyPage(c, scope, data.cursor);
}

/* ------------------------------------------------------------------ */
/* A suggestion, decided                                               */

async function reachSuggestion(c: Caller, id: string) {
  const { data: s, error } = await c.supabase.from("meeting_suggestions").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!s) throw new Error("That suggestion isn't there any more.");
  const { assertReach, admin } = await import("./sessions.server");
  await assertReach(c.supabase, c.userId, (s as any).client_id);
  return { s: s as any, sb: await admin() };
}

export async function decideSuggestion(
  c: Caller,
  data: { id: string; action: "snooze" | "dismiss" | "prepare" | "restore"; days?: number | null; until?: string | null; reason?: string | null },
): Promise<{ ok: true; status: string; sessionId: string | null; sessionCancelled?: boolean }> {
  const { s, sb } = await reachSuggestion(c, data.id);
  const nowIso = new Date().toISOString();
  const decided = { decided_by: c.userId, decided_at: nowIso };

  if (data.action === "prepare") {
    const { prepareSession } = await import("./sessions.ops.server");
    const ref = ((s.evidence ?? []) as Evidence[]).find((e) => e?.source === "event" && e.ref)?.ref ?? null;
    const r = await prepareSession(c, {
      clientId: s.client_id,
      eventKey: ref,
      // the shared screen's title: neutral words, never the coach-only purpose (kept on the meeting)
      customTitle: ref ? null : sharedMeetingTitle(s.kind, s.level),
      format: s.level === "touch_base" ? "touch_base" : "call",
      minutes: s.minutes ?? null,
      priorities: [],
      purpose: s.purpose,
      suggestionId: s.id,
      key: `suggestion:${s.id}`,
    });
    return { ok: true, status: "prepared", sessionId: r.id };
  }

  if (data.action === "snooze") {
    if (!["open", "snoozed"].includes(s.status)) throw new Error("This suggestion has already been dealt with.");
    const today = winnipegToday();
    const until = data.until && /^\d{4}-\d{2}-\d{2}$/.test(data.until) && data.until > today ? data.until : snoozeDate(today, data.days ?? 1);
    const { error } = await sb.from("meeting_suggestions").update({ status: "snoozed", snooze_until: until, ...decided }).eq("id", s.id).in("status", ["open", "snoozed"]);
    if (error) throw new Error(error.message);
    return { ok: true, status: "snoozed", sessionId: s.session_id ?? null };
  }

  if (data.action === "dismiss") {
    if (!["open", "snoozed"].includes(s.status)) return { ok: true, status: s.status, sessionId: s.session_id ?? null };
    const { error } = await sb
      .from("meeting_suggestions")
      .update({ status: "dismissed", dismiss_reason: data.reason?.trim()?.slice(0, 300) || null, ...decided })
      .eq("id", s.id)
      .in("status", ["open", "snoozed"]);
    if (error) throw new Error(error.message);
    // its meeting built ahead goes too, unless the coach already worked on it
    let sessionCancelled = false;
    if (s.session_id) {
      const { cancelIfUntouched } = await import("./suggestions.server");
      sessionCancelled = await cancelIfUntouched(sb, s.session_id);
    }
    return { ok: true, status: "dismissed", sessionId: s.session_id ?? null, sessionCancelled };
  }

  // restore: Undo of a snooze or a dismissal
  if (!["dismissed", "snoozed"].includes(s.status)) return { ok: true, status: s.status, sessionId: s.session_id ?? null };
  const { error } = await sb
    .from("meeting_suggestions")
    .update({ status: "open", snooze_until: null, dismiss_reason: null, decided_by: null, decided_at: null })
    .eq("id", s.id)
    .in("status", ["dismissed", "snoozed"]);
  if (error) {
    if (/meeting_suggestions_open_key|duplicate key/i.test(error.message)) throw new Error("A suggestion like this one is already open.");
    throw new Error(error.message);
  }
  // the meeting the dismissal closed comes back with it
  if (s.session_id) {
    await sb
      .from("coaching_sessions")
      .update({ status: "ready" })
      .eq("id", s.session_id)
      .eq("status", "cancelled")
      .eq("auto_prepared", true)
      .eq("suggestion_id", s.id)
      .is("coach_reviewed_at", null);
  }
  return { ok: true, status: "open", sessionId: s.session_id ?? null };
}

/* ------------------------------------------------------------------ */
/* One client: what a new or past meeting can be about                  */

/**
 * For the create and log sheets: the client's events (from their records,
 * the ones a meeting can be about, past meets of the last few weeks
 * included), their calls of the last 30 days with the meeting each has, and
 * their open suggestion. Light: no meeting prep is built here.
 */
export async function clientMeetingOptions(c: Caller, data: { clientId: string }) {
  const { assertReach, todayIn, bodyweightGoalOf } = await import("./sessions.server");
  await assertReach(c.supabase, c.userId, data.clientId);
  const sb = c.supabase;
  const { data: client, error } = await sb
    .from("clients")
    .select("id, first_name, preferred_name, full_name, timezone, bodyweight_goal_type, bodyweight_goal_value, bodyweight_goal_unit, bodyweight_goal_date")
    .eq("id", data.clientId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!client) throw new Error("You can't see this client.");
  const today = todayIn((client as any).timezone);
  const now = Date.now();
  const safe = async <T,>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn();
    } catch {
      return fallback;
    }
  };
  const [competitions, preps, plan, goal, isMine, calls, suggestion] = await Promise.all([
    safe(async () => (await sb.from("competitions").select("id, name, meet_date, location, weight_class, status, prep_id, internal_test").eq("client_id", data.clientId)).data ?? [], [] as any[]),
    safe(async () => (await sb.from("pl_preps").select("id, title, event_name, event_date, weight_class, status, archived").eq("client_id", data.clientId)).data ?? [], [] as any[]),
    safe(async () => {
      const { data: rows } = await sb.from("athlete_competition_plans").select("plan").eq("client_id", data.clientId).eq("status", "approved").order("created_at", { ascending: false }).limit(1);
      const p = (rows?.[0] as any)?.plan?.primary;
      return p?.date ? { name: p.name ?? null, date: String(p.date) } : null;
    }, null as { name: string | null; date: string } | null),
    safe(async () => {
      const { data: row } = await sb.from("program_intel_profiles").select("long_term_goal").eq("client_id", data.clientId).maybeSingle();
      const g = (row as any)?.long_term_goal;
      return g?.date ? { label: g.label ?? g.goal ?? null, date: String(g.date) } : null;
    }, null as { label: string | null; date: string } | null),
    // the staff member's own athlete account sees its internal test meets
    safe(async () => {
      const { data: link } = await sb.from("community_profiles").select("user_id").eq("same_person_as", c.userId).limit(1);
      return !!link?.length;
    }, false),
    safe(async () => {
      const { data: rows } = await sb
        .from("pt_sessions")
        .select("id, title, session_type, starts_at, ends_at, start_time, end_time, status, location, meet_link, meeting_method, wants_meet, join_url")
        .eq("client_id", data.clientId)
        .gte("starts_at", new Date(now - 30 * DAY).toISOString())
        .lte("starts_at", new Date(now + 60 * 60_000).toISOString())
        .not("status", "in", "(Cancelled,Rescheduled)")
        .or(NOT_TRAINING_FILTER)
        .order("starts_at", { ascending: false })
        .limit(15);
      return ((rows ?? []) as any[]).filter((p) => !isTrainingSessionType(p.session_type));
    }, [] as any[]),
    safe(async () => {
      const { data: rows } = await sb
        .from("meeting_suggestions")
        .select("id, client_id, coach_user_id, kind, level, purpose, reasons, evidence, minutes, timing, window_from, window_to, form_id, form_reason, priority, status, snooze_until, session_id, created_at, nf_forms(title)")
        .eq("client_id", data.clientId)
        .in("status", ["open", "snoozed"])
        .order("priority", { ascending: false })
        .limit(1);
      return (rows?.[0] as any) ?? null;
    }, null as any),
  ]);
  const { detectEvents } = await import("./events");
  const events = detectEvents({
    today,
    competitions: competitions as any[],
    preps: preps as any[],
    plan,
    longTermGoal: goal,
    bodyweightGoal: bodyweightGoalOf(client as any),
    includeTests: isMine,
  });
  const ptIds = (calls as any[]).map((p) => p.id);
  const { data: meetings } = ptIds.length
    ? await sb.from("coaching_sessions").select("id, pt_session_id, status, live").in("pt_session_id", ptIds).neq("status", "cancelled")
    : { data: [] as any[] };
  const meetingOf = new Map(((meetings ?? []) as any[]).map((m) => [m.pt_session_id as string, m]));
  return {
    today,
    firstName: ((client as any).preferred_name || (client as any).first_name || null) as string | null,
    name: ((client as any).full_name || (client as any).first_name || "Client") as string,
    events,
    pastCalls: (calls as any[]).map((p) => ({
      id: p.id as string,
      title: (p.title || p.session_type || "Call") as string,
      startsAt: p.starts_at as string,
      minutes: minutesOf(p),
      status: p.status as string,
      method: callMethodOf(p),
      past: Date.parse(p.starts_at) <= now,
      // its meeting, with the notes already on it (a log adds to them, never over them)
      meeting: meetingOf.get(p.id)
        ? { id: meetingOf.get(p.id).id as string, status: meetingOf.get(p.id).status as string, notes: (meetingOf.get(p.id).live?.notes ?? null) as string | null }
        : null,
    })),
    suggestion: suggestion ? suggestedItemOf(suggestion, ((client as any).preferred_name || (client as any).first_name || "Client") as string) : null,
  };
}
