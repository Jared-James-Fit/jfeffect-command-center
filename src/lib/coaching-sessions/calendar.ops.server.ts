/**
 * Calls & Meetings and Google Calendar (server only; Dec 2 2026).
 *
 *   * Whose Google a coach's calls go through. The workspace Google connection
 *     IS the business owner's own account (their own sign-in from the app when
 *     they've made one, else the Lovable connector; google-cal.server.ts
 *     `calendarAccess`), so the owner's calls and Meets go through it. Any other coach meets through
 *     their own connected Google (their own sign-in, a refresh token on their
 *     google_calendar_connections row), or not through Google at all: a Meet
 *     for them is never silently made in the owner's account (methods.ts
 *     `meetHostCheck`; the session sync routes their bookings with
 *     `ownGoogleFor`, pt-session-gcal.server.ts).
 *   * A host's busy time, read from their Google when it can be read.
 *   * Calls the coach booked straight into Google that aren't in the app yet
 *     (`googleCallCandidates`), and bringing one in as a General Call with its
 *     meeting (`linkGoogleCall`): no credit, Google left as it is (only the
 *     app's tag is added), never a second record for one event.
 */
import { workspaceCalendarConfigured } from "@/lib/google-cal.server";
import { assertReach, logSessionEvent } from "./sessions.server";
import { requireMeetingRelease } from "./release";
import { callConfidence, minutesBetween, type Busy, type CallConfidence, type HostConnection } from "./methods";

type Db = any;
type Caller = { supabase: any; userId: string; trusted?: boolean };

const GOOGLE_API_BASE = "https://www.googleapis.com/calendar/v3";
const DAY = 86_400_000;

async function admin(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

/* ───────────────────────────── The owner, and each coach's Google ───────────────────────────── */

/**
 * The coach rows of the business owner(s): their calls go through the workspace
 * Google. Throws when either read fails: an empty answer means "no owner on
 * file", and a read error must never pass for that (every booking would then
 * route through the owner's account).
 */
export async function ownerCoachIds(sb: Db): Promise<Set<string>> {
  const { data: owners, error } = await sb.from("business_owners").select("user_id");
  if (error) throw new Error(`Couldn't read the business owner: ${error.message}`);
  const ids = ((owners ?? []) as any[]).map((o) => o.user_id).filter(Boolean);
  if (!ids.length) return new Set();
  const { data: coaches, error: coachError } = await sb.from("coaches").select("id").in("user_id", ids);
  if (coachError) throw new Error(`Couldn't read the business owner's coach record: ${coachError.message}`);
  return new Set(((coaches ?? []) as any[]).map((c) => c.id as string));
}

/** The first owner coach (the one the workspace account belongs to), or null. */
export async function ownerCoachId(sb: Db): Promise<string | null> {
  const ids = await ownerCoachIds(sb);
  return ids.values().next().value ?? null;
}

export type CoachGoogle = {
  /** workspace: the owner, through the workspace connection; own: their own sign-in; none: not connected; off: the workspace isn't set up */
  kind: "workspace" | "own" | "none" | "off";
  /** they signed in to Google from the app (a refresh token on their row); for the owner, the workspace calls use it */
  signedIn: boolean;
  label: string;
  email: string | null;
  calendarName: string | null;
  /** may this coach start their own Google sign-in from the app */
  canConnect: boolean;
  lastError: string | null;
};

/** A coach's connection row, read by the server (the token columns aren't granted to signed-in users). */
export async function connectionOf(sb: Db, coachId: string): Promise<(NonNullable<HostConnection> & { row: any }) | null> {
  const { data } = await sb
    .from("google_calendar_connections")
    .select("coach_id, refresh_token, google_account_email, selected_calendar_id, selected_calendar_name, status, last_error")
    .eq("coach_id", coachId)
    .maybeSingle();
  if (!data) return null;
  return { hasRefreshToken: !!(data as any).refresh_token, email: (data as any).google_account_email ?? null, row: data };
}

export function oauthConfigured(): boolean {
  return !!(process.env.GOOGLE_OAUTH_CLIENT_ID ?? "").trim() && !!(process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? "").trim();
}

export async function workspaceReady(): Promise<boolean> {
  return await workspaceCalendarConfigured();
}

/** How a coach's calls reach Google, in words for their settings. */
export async function googleStatusFor(sb: Db, coachId: string, owners?: Set<string>): Promise<CoachGoogle> {
  const isOwner = (owners ?? (await ownerCoachIds(sb))).has(coachId);
  const conn = await connectionOf(sb, coachId);
  if (isOwner) {
    const ready = await workspaceReady();
    const signedIn = !!conn?.hasRefreshToken;
    return {
      kind: ready ? "workspace" : "off",
      label: !ready ? "Google Calendar isn't set up" : signedIn && conn?.email ? `Connected as ${conn.email}` : "Connected through the workspace",
      signedIn,
      email: conn?.email ?? null,
      calendarName: conn?.row?.selected_calendar_name ?? null,
      // the owner signs in to their own Google so the workspace calls stop needing the Lovable connector
      canConnect: oauthConfigured(),
      lastError: conn?.row?.last_error ?? null,
    };
  }
  if (conn?.hasRefreshToken)
    return {
      kind: "own",
      signedIn: true,
      label: conn.email ? `Connected as ${conn.email}` : "Connected",
      email: conn.email ?? null,
      calendarName: conn.row?.selected_calendar_name ?? null,
      canConnect: oauthConfigured(),
      lastError: conn.row?.last_error ?? null,
    };
  return { kind: "none", label: "Not connected", signedIn: false, email: null, calendarName: null, canConnect: oauthConfigured(), lastError: null };
}

export type OwnGoogle = { coachId: string; calendarId: string; token: string };

/**
 * A coach's own Google, ready to call: their calendar and a fresh access token
 * (refreshed and kept when it's near its end). Null for the owner (whose calls
 * go through the workspace) and for a coach who never connected their own.
 * Throws when they did but Google won't refresh it, or when their connection
 * couldn't be read, so nothing falls back to the owner's account in silence.
 */
export async function ownGoogleFor(sb: Db, coachId: string | null | undefined, owners?: Set<string>): Promise<OwnGoogle | null> {
  if (!coachId) return null;
  if ((owners ?? (await ownerCoachIds(sb))).has(coachId)) return null;
  const { data, error } = await sb
    .from("google_calendar_connections")
    .select("coach_id, access_token, refresh_token, token_expires_at, selected_calendar_id")
    .eq("coach_id", coachId)
    .maybeSingle();
  // A read that failed isn't "not connected": that answer drops queued deletes and stops updates.
  if (error) throw new Error(`Couldn't read this coach's Google connection: ${error.message}`);
  const row = data as any;
  if (!row?.refresh_token) return null;
  const calendarId = row.selected_calendar_id || "primary";
  const fresh = row.access_token && row.token_expires_at && Date.parse(row.token_expires_at) > Date.now() + 60_000;
  if (fresh) return { coachId, calendarId, token: row.access_token };
  // refreshed and kept on the row (or the error kept there), the same way the workspace token is
  const { refreshConnectionToken } = await import("@/lib/google-cal.server");
  try {
    const t = await refreshConnectionToken(sb, coachId, row.refresh_token);
    return { coachId, calendarId, token: t.token };
  } catch {
    throw new Error("This coach's own Google needs connecting again before their calls can reach it.");
  }
}

/** One call to the Calendar API with a coach's own token (never the workspace connector). */
export async function ownApi(token: string, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown) {
  const res = await fetch(`${GOOGLE_API_BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data: any = res.status === 204 ? {} : await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

/**
 * What takes a host's time in Google: the workspace calendars for the owner,
 * their own calendars for a coach who connected Google, nothing (said, not
 * guessed) for anyone else. `checked` is false when Google wasn't read.
 */
export async function hostGoogleBusy(
  sb: Db,
  hostCoachId: string | null,
  fromISO: string,
  toISO: string,
  owners?: Set<string>,
): Promise<{ checked: boolean; items: Busy[]; reason: string | null }> {
  if (!hostCoachId) return { checked: false, items: [], reason: "No host" };
  const own = owners ?? (await ownerCoachIds(sb));
  if (own.has(hostCoachId)) {
    const { listGoogleBusy } = await import("@/lib/pt-session-gcal.server");
    const r = await listGoogleBusy(hostCoachId, fromISO, toISO);
    return { checked: r.checked, items: r.items.map((b) => ({ start: b.start, end: b.end })), reason: r.checked ? null : "Google couldn't be read just now" };
  }
  let mine: OwnGoogle | null = null;
  try {
    mine = await ownGoogleFor(sb, hostCoachId, own);
  } catch (e: any) {
    return { checked: false, items: [], reason: e?.message ?? "Their Google couldn't be read" };
  }
  if (!mine) return { checked: false, items: [], reason: "Their Google isn't connected" };
  const ids = [...new Set([mine.calendarId, "primary"])];
  const r = await ownApi(mine.token, "POST", "/freeBusy", { timeMin: fromISO, timeMax: toISO, items: ids.map((id) => ({ id })) });
  if (!r.ok) return { checked: false, items: [], reason: "Their Google couldn't be read just now" };
  const items: Busy[] = [];
  for (const id of ids)
    for (const b of (r.data?.calendars?.[id]?.busy ?? []) as any[]) {
      const start = Date.parse(b.start);
      const end = Date.parse(b.end);
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) items.push({ start, end });
    }
  return { checked: true, items, reason: null };
}

/* ───────────────────────────── Calls already in Google ───────────────────────────── */

async function assertCalendarAdmin(c: Caller) {
  const { data: isAdmin } = await c.supabase.rpc("has_role", { _user_id: c.userId, _role: "admin" });
  if (!isAdmin) throw new Error("Only the admin can bring calls in from Google Calendar.");
}

export type GoogleCallCandidate = {
  eventId: string;
  calendarId: string;
  clientId: string;
  clientName: string;
  summary: string;
  startsAt: string;
  endsAt: string;
  minutes: number;
  timezone: string | null;
  location: string | null;
  meetLink: string | null;
  confidence: CallConfidence;
  /** why it's thought to be this client's call, in words */
  why: string;
};

const CONFIDENCE_RANK: Record<CallConfidence, number> = { high: 0, medium: 1, low: 2 };

/**
 * Events in the coach's Google over the next two weeks (by default) that name
 * a client, aren't training sessions, and aren't in the app yet (no app tag,
 * no booking or appointment holding that event): calls to bring in. Admin
 * only: the workspace calendar is the owner's account, its titles theirs.
 */
export async function googleCallCandidates(c: Caller, data: { from?: string | null; to?: string | null }) {
  requireMeetingRelease();
  await assertCalendarAdmin(c);
  const sb = await admin();
  const { workspaceCalendarConfigured, gcalListCalendars, gcalListEvents } = await import("@/lib/google-cal.server");
  if (!(await workspaceCalendarConfigured())) return { connected: false as const, candidates: [] as GoogleCallCandidate[], read: 0 };
  const now = Date.now();
  const from = data.from ? Date.parse(data.from) : now;
  const to = data.to ? Date.parse(data.to) : now + 14 * DAY;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new Error("That date range doesn't work.");
  if (to - from > 45 * DAY) throw new Error("Look at 45 days or fewer at a time.");
  const calendars = await gcalListCalendars().catch(() => [] as any[]);
  const writable = calendars.filter((x: any) => x.accessRole === "owner" || x.accessRole === "writer").map((x: any) => x.id as string);
  const events = await gcalListEvents(null, new Date(from).toISOString(), new Date(to).toISOString(), writable.length ? writable : undefined, { strict: true });

  const { eventNamesClient, looksLikeTraining } = await import("@/lib/gcal-session-import");
  const { data: clients, error } = await sb
    .from("clients")
    .select("id, full_name, first_name, last_name, preferred_name, email, service_tier, status, archived")
    .eq("service_tier", "coaching")
    .eq("archived", false);
  if (error) throw new Error(error.message);
  const people = ((clients ?? []) as any[]).filter((x) => !["Deactivated", "Deleted", "Lead"].includes(String(x.status ?? "")));

  const ids = events.map((e) => e.id);
  const linked = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const slice = ids.slice(i, i + 200);
    const [{ data: pts }, { data: appts }] = await Promise.all([
      sb.from("pt_sessions").select("google_event_id").in("google_event_id", slice),
      sb.from("appointments").select("google_event_id").in("google_event_id", slice),
    ]);
    for (const r of [...((pts ?? []) as any[]), ...((appts ?? []) as any[])]) if (r.google_event_id) linked.add(r.google_event_id);
  }

  const out: GoogleCallCandidate[] = [];
  for (const e of events) {
    if (e.allDay || e.status === "cancelled" || e.appSessionId || linked.has(e.id)) continue;
    const raw: any = e.raw ?? {};
    const ev = {
      id: e.id,
      calendarId: e.calendarId,
      summary: e.summary,
      description: raw.description ?? null,
      location: e.location ?? null,
      status: e.status ?? null,
      start: e.start,
      end: e.end,
      allDay: e.allDay,
      attendees: raw.attendees ?? null,
    };
    const who = people.filter((p) => eventNamesClient(ev as any, p));
    if (who.length !== 1) continue;
    const p = who[0];
    const hasMeet = !!(e.hangoutLink || raw.conferenceData?.entryPoints?.length);
    if (looksLikeTraining(e.summary) && !hasMeet) continue;
    const matchedBy = eventNamesClient(ev as any, { id: p.id, email: p.email })
      ? "email"
      : eventNamesClient(ev as any, { id: p.id, full_name: p.full_name })
        ? "full_name"
        : "first_name";
    if (!e.end || Date.parse(e.end) <= now) continue;
    const confidence = callConfidence({ summary: e.summary, hasMeet, matchedBy });
    out.push({
      eventId: e.id,
      calendarId: e.calendarId,
      clientId: p.id,
      clientName: (p.full_name || p.preferred_name || p.first_name || "Client").trim(),
      summary: e.summary || "(no title)",
      startsAt: new Date(e.start).toISOString(),
      endsAt: new Date(e.end).toISOString(),
      minutes: minutesBetween(e.start, e.end),
      timezone: raw.start?.timeZone ?? null,
      location: e.location ?? null,
      meetLink: e.hangoutLink ?? null,
      confidence,
      why: [
        matchedBy === "email" ? "Their email is a guest" : matchedBy === "full_name" ? "Names them in full" : "Names them",
        hasMeet ? "has a Meet link" : null,
      ]
        .filter(Boolean)
        .join(", "),
    });
  }
  out.sort((a, b) => CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence] || a.startsAt.localeCompare(b.startsAt));
  return { connected: true as const, candidates: out.slice(0, 50), read: events.length };
}

/** The booking type a call comes in on: General Call (no credit), else any active call type that uses none. */
export async function generalCallCard(sb: Db) {
  const { data: byslug } = await sb.from("booking_cards").select("*").eq("slug", "general-call").maybeSingle();
  if (byslug && (byslug as any).is_active !== false && !(byslug as any).uses_credit) return byslug as any;
  const { isTrainingSessionType } = await import("@/lib/booking-types");
  const { data: cards } = await sb
    .from("booking_cards")
    .select("*")
    .eq("is_active", true)
    .eq("uses_credit", false)
    .order("sort_order")
    .limit(30);
  const card = ((cards ?? []) as any[]).find((x) => !isTrainingSessionType(x.session_type) && x.location_mode !== "in_person")
    ?? ((cards ?? []) as any[]).find((x) => !isTrainingSessionType(x.session_type));
  if (!card) throw new Error("There's no call booking type to put this on. Add a General Call in Calendar, then Booking.");
  return card;
}

/** Hold [start, end) for this request (booking_slot_claims, the one floor every booking holds): null when held. */
export async function holdTime(sb: Db, startMs: number, endMs: number): Promise<string | null> {
  await sb.from("booking_slot_claims").delete().lt("created_at", new Date(Date.now() - 2 * 60_000).toISOString());
  const { data, error } = await sb
    .from("booking_slot_claims")
    .insert({ starts_at: new Date(startMs).toISOString(), ends_at: new Date(endMs).toISOString() })
    .select("id")
    .single();
  if (error) {
    // an overlapping hold (the exclusion constraint), or the same one twice
    if ((error as any).code === "23P01" || (error as any).code === "23505") return null;
    throw new Error(error.message);
  }
  return (data as any).id as string;
}

export async function releaseTime(sb: Db, id: string | null) {
  if (id) await sb.from("booking_slot_claims").delete().eq("id", id);
}

/** Mark the Google event as this booking's copy (title, time, notes and guests untouched). */
async function tagGoogleEvent(calendarId: string, eventId: string, ptSessionId: string): Promise<boolean> {
  const { workspaceApi } = await import("@/lib/google-cal.server");
  const { GCAL_PT_SESSION_KEY } = await import("@/lib/session-conflicts");
  const res = await workspaceApi(
    "PATCH",
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=none`,
    { extendedProperties: { private: { [GCAL_PT_SESSION_KEY]: ptSessionId } } },
  ).catch(() => null);
  return !!res?.ok;
}

async function readGoogleEvent(calendarId: string, eventId: string) {
  const { requireCalendarAccess } = await import("@/lib/google-cal.server");
  const access = await requireCalendarAccess();
  const res = await fetch(`${access.base}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, { headers: access.headers() });
  if (!res.ok) return null;
  return (await res.json().catch(() => null)) as any;
}

/**
 * Bring a call the coach booked in Google into the app: a General Call
 * booking for this client (no credit, `booked_via` google_calendar, the
 * event's own Meet link), Google left exactly as it is (gcal_dirty off; only
 * the app's tag is added so calendars and clash checks count it once), and
 * its meeting prepared. An event already in the app is never brought in twice.
 */
export async function linkGoogleCall(c: Caller, data: { googleEventId: string; clientId: string; calendarId?: string | null }) {
  requireMeetingRelease();
  await assertCalendarAdmin(c);
  await assertReach(c.supabase, c.userId, data.clientId);
  const sb = await admin();
  const { workspaceCalendarConfigured } = await import("@/lib/google-cal.server");
  if (!(await workspaceCalendarConfigured())) throw new Error("Google Calendar isn't connected.");

  const already = async () => {
    const { data: pts } = await sb
      .from("pt_sessions")
      .select("id, client_id, starts_at, ends_at, start_time, end_time, status, session_type, title, meet_link")
      .eq("google_event_id", data.googleEventId)
      .order("created_at")
      .limit(1);
    return ((pts ?? []) as any[])[0] ?? null;
  };
  const existing = await already();
  if (existing) {
    if (existing.client_id !== data.clientId) throw new Error("That event is already another client's booking.");
    const { data: m } = await sb.from("coaching_sessions").select("id").eq("pt_session_id", existing.id).neq("status", "cancelled").limit(1);
    return { ptSessionId: existing.id as string, sessionId: ((m ?? []) as any[])[0]?.id ?? null, existing: true, meetLink: existing.meet_link ?? null };
  }
  const { data: appt } = await sb.from("appointments").select("id").eq("google_event_id", data.googleEventId).limit(1);
  if ((appt ?? []).length) throw new Error("That event is already an appointment in the app.");

  // the event itself, from the calendar it's on (found among the coach's calendars when not said)
  let calendarId = data.calendarId?.trim() || null;
  let ev: any = calendarId ? await readGoogleEvent(calendarId, data.googleEventId) : null;
  if (!ev) {
    const { gcalListCalendars } = await import("@/lib/google-cal.server");
    const cals = (await gcalListCalendars().catch(() => [] as any[])).filter((x: any) => x.accessRole === "owner" || x.accessRole === "writer");
    for (const cal of cals) {
      ev = await readGoogleEvent(cal.id, data.googleEventId);
      if (ev) {
        calendarId = cal.id;
        break;
      }
    }
  }
  if (!ev || !calendarId) throw new Error("That event isn't in Google Calendar any more.");
  if (ev.status === "cancelled") throw new Error("That event was cancelled in Google.");
  if (!ev.start?.dateTime || !ev.end?.dateTime) throw new Error("An all-day event can't be a call. Give it a time in Google first.");
  const { appSessionIdOf } = await import("@/lib/session-conflicts");
  if (appSessionIdOf(ev)) throw new Error("That event is already in the app.");

  const card = await generalCallCard(sb);
  const { DEFAULT_TZ, localDateISO, localTimeHM } = await import("@/lib/schedule-time");
  const tz = ev.start.timeZone || card.timezone || DEFAULT_TZ;
  const start = new Date(ev.start.dateTime);
  const end = new Date(ev.end.dateTime);
  if (!(end.getTime() > start.getTime())) throw new Error("That event has no length.");
  const meetLink: string | null = ev.hangoutLink || ev.conferenceData?.entryPoints?.find((x: any) => x.entryPointType === "video")?.uri || null;
  const where = String(ev.location ?? "").trim();
  const method = meetLink ? "meet" : /\b(phone|call me|cell)\b/i.test(where) ? "phone" : where ? "in_person" : null;

  const hold = await holdTime(sb, start.getTime(), end.getTime());
  if (!hold) {
    // a second tap while the first is bringing it in: that one's booking, once it's written
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 700));
      const again = await already();
      if (again) return { ptSessionId: again.id as string, sessionId: null, existing: true, meetLink: again.meet_link ?? null };
    }
    throw new Error("Someone is booking that time right now. Try again in a moment.");
  }
  let pt: any;
  try {
    const again = await already();
    if (again) return { ptSessionId: again.id as string, sessionId: null, existing: true, meetLink: again.meet_link ?? null };
    const { data: row, error } = await sb
      .from("pt_sessions")
      .insert({
        client_id: data.clientId,
        title: card.name || "General Call",
        session_type: card.session_type || "Consultation",
        custom_type: card.session_type === "Custom Session" ? card.custom_type : null,
        booking_card_id: card.id,
        session_date: localDateISO(start, tz),
        start_time: localTimeHM(start, tz),
        end_time: localTimeHM(end, tz),
        timezone: tz,
        location: method === "meet" ? "Video call (Google Meet)" : where ? where.slice(0, 300) : null,
        status: "Scheduled",
        uses_credit: false,
        visible_to_client: true,
        client_visible_notes: card.client_visible_notes ?? true,
        reminders_enabled: card.reminders_enabled ?? true,
        // the coach told them when they booked it in Google; the app never announces it twice
        send_confirmation_email: false,
        booked_via: "google_calendar",
        google_event_id: data.googleEventId,
        google_calendar_id: calendarId,
        meet_link: meetLink,
        meeting_method: method,
        wants_meet: !!meetLink,
        // held from the sync until it's marked clean below: Google is never rewritten
        gcal_claimed_at: new Date().toISOString(),
      })
      .select("id, client_id, title, session_type, starts_at, ends_at, start_time, end_time, status, host_coach_id")
      .single();
    if (error) throw new Error(error.message);
    pt = row;
    await sb
      .from("pt_sessions")
      .update({ gcal_dirty: false, gcal_claimed_at: null, gcal_attempts: 0, gcal_synced_at: new Date().toISOString(), gcal_error: null })
      .eq("id", pt.id);
  } finally {
    await releaseTime(sb, hold);
  }

  const tagged = await tagGoogleEvent(calendarId, data.googleEventId, pt.id);
  let sessionId: string | null = null;
  try {
    const { autoPrepare, coachUserOfBooking } = await import("./meetings.server");
    sessionId = await autoPrepare(c.supabase, sb, pt, { coachUserId: (await coachUserOfBooking(sb, pt.id, pt.client_id)) ?? c.userId });
  } catch (e) {
    console.warn("[meetings] prepare for imported call", pt.id, e);
  }
  if (sessionId)
    await logSessionEvent(sb, {
      sessionId,
      clientId: data.clientId,
      actorId: c.userId,
      actor: "coach",
      action: "linked_google_call",
      detail: { pt_session_id: pt.id, google_event_id: data.googleEventId, tagged },
    });
  return { ptSessionId: pt.id as string, sessionId, existing: false, meetLink, tagged };
}
