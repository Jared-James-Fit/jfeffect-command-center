/**
 * Booking a call and each coach's way of meeting (Calls & Meetings, Dec 2
 * 2026; server only). The body of every server function in
 * booking.functions.ts.
 *
 * A call is one booking (pt_sessions, the General Call type: never a training
 * type, never a credit) and one meeting (coaching_sessions): the booking is
 * written by the server after the staff check (assertStaffReachesClient), its
 * meeting is made or a waiting one linked to it, never a second one for the
 * same booking. Only an admin books a call another coach hosts. A Meet comes
 * from the owner's workspace Google or the host's own Google, never silently
 * the owner's account for someone else (methods.ts `meetHostCheck`). What it
 * says it did is read back: the booking, the Meet link from the synced row (or
 * that Google is still making it), the form sent.
 */
import { DEFAULT_TZ, localDateISO, wallTimeToUtc } from "@/lib/schedule-time";
import type { Caller } from "./sessions.ops.server";
import { requireMeetingRelease } from "./release";
import { admin, assertReach, logSessionEvent } from "./sessions.server";
import {
  bookingLocation,
  clearOfBusy,
  cleanSettings,
  coachPhoneVisible,
  defaultMethod,
  isHttpsUrl,
  meetHostCheck,
  openSlots,
  settingsOf,
  settingsRowOf,
  slotsByDay,
  suggestedSlots,
  zoneOf,
  type Busy,
  type MeetingMethod,
  type MeetingSettings,
  type PhoneDirection,
} from "./methods";
import { generalCallCard, googleStatusFor, holdTime, hostGoogleBusy, ownerCoachIds, releaseTime, connectionOf, workspaceReady, oauthConfigured, type CoachGoogle } from "./calendar.ops.server";

type Db = any;
const DAY = 86_400_000;
const OPEN = new Set(["ready", "preparing"]);

/* ─────────────────────────────── Who's asking ─────────────────────────────── */

type Staff = { isAdmin: boolean; coach: { id: string; full_name: string; user_id: string | null; phone: string | null } | null };

async function staffOf(c: Caller): Promise<Staff> {
  requireMeetingRelease();
  const [{ data: isAdmin }, { data: isCoach }, { data: coach }] = await Promise.all([
    c.supabase.rpc("has_role", { _user_id: c.userId, _role: "admin" }),
    c.supabase.rpc("has_role", { _user_id: c.userId, _role: "coach" }),
    c.supabase.from("coaches").select("id, full_name, user_id, phone").eq("user_id", c.userId).maybeSingle(),
  ]);
  if (!isAdmin && !isCoach) throw new Error("Coach access required");
  return { isAdmin: !!isAdmin, coach: (coach as any) ?? null };
}

type Host = { id: string; name: string; userId: string | null; phone: string | null };

/** The coaches who can host a call: every active coach with a login for the admin, yourself for a coach. */
async function hostsFor(sb: Db, staff: Staff): Promise<Host[]> {
  if (!staff.isAdmin) {
    return staff.coach ? [{ id: staff.coach.id, name: staff.coach.full_name, userId: staff.coach.user_id, phone: staff.coach.phone }] : [];
  }
  const { data, error } = await sb
    .from("coaches")
    .select("id, full_name, user_id, phone, status, archived")
    .eq("archived", false)
    .not("user_id", "is", null)
    .order("full_name");
  if (error) throw new Error(error.message);
  const hosts = ((data ?? []) as any[])
    .filter((x) => String(x.status ?? "Active") === "Active")
    .map((x) => ({ id: x.id as string, name: (x.full_name as string) || "Coach", userId: x.user_id as string, phone: (x.phone as string | null) ?? null }));
  // the admin's own coach row first
  return hosts.sort((a, b) => Number(b.id === staff.coach?.id) - Number(a.id === staff.coach?.id));
}

/** Which host a booking defaults to: yourself as a coach; for the admin, the client's coach when they can host, else yourself. */
function defaultHost(hosts: Host[], staff: Staff, assignedCoachId: string | null): Host | null {
  if (!staff.isAdmin) return hosts[0] ?? null;
  return hosts.find((h) => h.id === assignedCoachId) ?? hosts.find((h) => h.id === staff.coach?.id) ?? hosts[0] ?? null;
}

async function settingsFor(sb: Db, coachId: string): Promise<{ settings: MeetingSettings; saved: boolean }> {
  const { data } = await sb.from("coach_meeting_settings").select("*").eq("coach_id", coachId).maybeSingle();
  return { settings: settingsOf((data as any) ?? null), saved: !!data };
}

/* ─────────────────────────────── Settings ─────────────────────────────── */

async function settingsTarget(c: Caller, coachId: string | null | undefined) {
  const staff = await staffOf(c);
  const sb = await admin();
  const id = coachId ?? staff.coach?.id ?? null;
  if (!id) throw new Error("Your login isn't linked to a coach, so there are no meeting settings to keep.");
  if (id !== staff.coach?.id && !staff.isAdmin) throw new Error("Only the admin can change another coach's meeting settings.");
  const { data: coach, error } = await sb.from("coaches").select("id, full_name, user_id, phone, archived").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!coach) throw new Error("That coach isn't there.");
  return { staff, sb, coach: coach as any };
}

export async function getMeetingSettings(c: Caller, data: { coachId?: string | null }) {
  const { staff, sb, coach } = await settingsTarget(c, data.coachId);
  const owners = await ownerCoachIds(sb);
  const [{ settings, saved }, google, hosts] = await Promise.all([
    settingsFor(sb, coach.id),
    googleStatusFor(sb, coach.id, owners),
    staff.isAdmin ? hostsFor(sb, staff) : Promise.resolve([] as Host[]),
  ]);
  return {
    coach: { id: coach.id as string, name: (coach.full_name as string) || "Coach", isOwner: owners.has(coach.id), isYou: coach.id === staff.coach?.id },
    settings,
    saved,
    /** the phone on their coach record, used when there's no business phone */
    coachPhone: (coach.phone as string | null) ?? null,
    google,
    /** the coaches the admin can switch between (the admin only) */
    coaches: hosts.map((h) => ({ id: h.id, name: h.name })),
    isAdmin: staff.isAdmin,
  };
}

export async function saveMeetingSettings(c: Caller, data: { coachId?: string | null; settings: Partial<MeetingSettings> }) {
  const { sb, coach } = await settingsTarget(c, data.coachId);
  const checked = cleanSettings(data.settings);
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  const { error } = await sb.from("coach_meeting_settings").upsert(settingsRowOf(coach.id, checked.settings, c.userId), { onConflict: "coach_id" });
  if (error) throw new Error(error.message);
  return { settings: checked.settings };
}

/**
 * Your own Google sign-in: the address to send you to. A coach's Meets then come
 * from their own Google; the owner's sign-in becomes the workspace Google (the
 * app calls Google with it instead of the Lovable connector). Google comes back
 * to the one fixed address registered with it (the site's, never the host the
 * app happens to be open on), whatever `origin` the page sent.
 */
export async function connectGoogle(c: Caller, _data: { origin: string }) {
  const staff = await staffOf(c);
  if (!staff.coach) throw new Error("Your login isn't linked to a coach.");
  if (!oauthConfigured()) throw new Error("Google sign-in isn't set up for the app yet. Ask the admin.");
  const { buildAuthorizeUrl, signOAuthState } = await import("@/lib/google-cal.server");
  const { oauthOrigin } = await import("@/lib/client-gcal.server");
  return { url: buildAuthorizeUrl(oauthOrigin(), signOAuthState({ coach_id: staff.coach.id, user_id: c.userId })) };
}

/* ─────────────────────────────── A host's busy time and open times ─────────────────────────────── */

/** What takes the host's time in [from, to): their bookings and appointments, and their Google when it can be read. */
async function hostBusy(sb: Db, hostId: string, fromISO: string, toISO: string, owners: Set<string>) {
  const [sessions, appts, google] = await Promise.all([
    sb
      .from("pt_sessions")
      .select("starts_at, ends_at, host_coach_id, clients(assigned_coach_id)")
      .eq("status", "Scheduled")
      .lt("starts_at", toISO)
      .gt("ends_at", fromISO)
      .limit(3000),
    sb.from("appointments").select("starts_at, ends_at").eq("host_coach_id", hostId).eq("status", "Scheduled").lt("starts_at", toISO).gt("ends_at", fromISO).limit(1000),
    hostGoogleBusy(sb, hostId, fromISO, toISO, owners).catch(() => ({ checked: false, items: [] as Busy[], reason: "Google couldn't be read just now" })),
  ]);
  // a query that failed must never read as free time
  if (sessions.error) throw new Error(sessions.error.message);
  if (appts.error) throw new Error(appts.error.message);
  const busy: Busy[] = [];
  for (const s of (sessions.data ?? []) as any[]) {
    const host = s.host_coach_id ?? s.clients?.assigned_coach_id ?? null;
    if (host === hostId) busy.push({ start: Date.parse(s.starts_at), end: Date.parse(s.ends_at) });
  }
  for (const a of (appts.data ?? []) as any[]) busy.push({ start: Date.parse(a.starts_at), end: Date.parse(a.ends_at) });
  busy.push(...google.items);
  return { busy, googleChecked: google.checked, googleReason: google.reason };
}

async function slotsFor(sb: Db, host: Host, settings: MeetingSettings, tz: string, minutes: number, owners: Set<string>) {
  const now = new Date();
  const from = now.toISOString();
  const to = new Date(now.getTime() + 15 * DAY).toISOString();
  const { busy, googleChecked, googleReason } = await hostBusy(sb, host.id, from, to, owners);
  const slots = openSlots({ settings, tz, minutes, busy, now, days: 14 });
  return {
    tz,
    minutes,
    days: slotsByDay(slots).map((d) => ({ date: d.date, times: d.times.map((t) => ({ time: t.time, startsAt: t.startsAt })) })),
    suggested: suggestedSlots(slots, 4).map((t) => ({ date: t.date, time: t.time, startsAt: t.startsAt })),
    googleChecked,
    googleReason,
    /** busy spans, so a time the coach types can be checked on the phone */
    busy: busy.map((b) => ({ start: b.start, end: b.end })),
  };
}

/* ─────────────────────────────── Booking options ─────────────────────────────── */

export async function getBookingOptions(c: Caller, data: { clientId: string; hostCoachId?: string | null; minutes?: number | null }) {
  await assertReach(c.supabase, c.userId, data.clientId);
  const staff = await staffOf(c);
  const sb = await admin();
  const { data: client, error } = await sb
    .from("clients")
    .select("id, full_name, first_name, preferred_name, phone, email, user_id, timezone, assigned_coach_id, coach_call_access_enabled, coach_sms_access_enabled")
    .eq("id", data.clientId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!client) throw new Error("You can't see this client.");
  const cl = client as any;
  const [hosts, owners, card, ws] = await Promise.all([hostsFor(sb, staff), ownerCoachIds(sb), generalCallCard(sb), workspaceReady()]);
  const picked = data.hostCoachId ? hosts.find((h) => h.id === data.hostCoachId) ?? null : null;
  if (data.hostCoachId && !picked) throw new Error(staff.isAdmin ? "That coach can't host calls (no login, or not active)." : "Only the admin can book a call another coach hosts.");
  const host = picked ?? defaultHost(hosts, staff, cl.assigned_coach_id ?? null);

  const hostInfo = async (h: Host) => {
    const [{ settings, saved }, google, conn] = await Promise.all([settingsFor(sb, h.id), googleStatusFor(sb, h.id, owners), connectionOf(sb, h.id)]);
    const meet = meetHostCheck({ hostCoachId: h.id, ownerCoachId: owners.has(h.id) ? h.id : [...owners][0] ?? null, connection: conn, workspace: ws, hostName: h.name });
    return { id: h.id, name: h.name, settings, saved, google: google as CoachGoogle, meet, businessPhone: settings.businessPhone ?? h.phone ?? null };
  };
  const hostRows = await Promise.all(hosts.map(hostInfo));
  const current = host ? hostRows.find((h) => h.id === host.id) ?? null : null;
  const minutes = Math.max(5, Math.min(120, Math.round(data.minutes ?? current?.settings.defaultMinutes ?? 30)));
  const tz = zoneOf(current?.settings, card.timezone);
  const slots = host && current ? await slotsFor(sb, host, current.settings, tz, minutes, owners) : null;

  // meetings this client already has that no booking holds yet (a presentation made ahead)
  const { data: open } = await sb
    .from("coaching_sessions")
    .select("id, status, purpose, event, deck, minutes, created_at, suggestion_id, format")
    .eq("client_id", data.clientId)
    .in("status", ["ready", "preparing"])
    .is("pt_session_id", null)
    .neq("format", "retrospective")
    .order("created_at", { ascending: false })
    .limit(8);

  const lengths = Array.from(
    new Set<number>([
      ...((current?.settings.durations ?? [15, 30, 45, 60]) as number[]),
      ...(((card.duration_options as number[] | null) ?? []).filter((n) => n >= 5 && n <= 120)),
    ]),
  ).sort((a, b) => a - b);

  return {
    client: {
      id: cl.id as string,
      name: ((cl.full_name || cl.preferred_name || cl.first_name || "Client") as string).trim(),
      firstName: ((cl.preferred_name || cl.first_name || (cl.full_name ?? "").split(" ")[0] || "them") as string).trim(),
      hasPhone: !!cl.phone?.trim(),
      hasEmail: !!cl.email?.trim(),
      hasApp: !!cl.user_id,
      /** may they see the coach's number (my_coach's rule: call or text switched on) */
      callAccess: coachPhoneVisible(cl),
    },
    isAdmin: staff.isAdmin,
    /** the caller's own coach row (to say "I call them" only when it's them) */
    youCoachId: staff.coach?.id ?? null,
    hosts: hostRows,
    hostId: host?.id ?? null,
    card: { id: card.id as string, name: (card.name as string) || "General Call" },
    lengths,
    defaultMinutes: current?.settings.defaultMinutes ?? 30,
    defaultMethod: defaultMethod(current?.settings ?? null),
    minutes,
    slots,
    openMeetings: ((open ?? []) as any[]).map((m) => ({
      id: m.id as string,
      title: (m.event?.title as string | undefined) || (m.purpose as string | null) || "Meeting",
      purpose: (m.purpose as string | null) ?? null,
      hasDeck: !!m.deck,
      minutes: (m.minutes as number | null) ?? null,
      createdAt: m.created_at as string,
      fromSuggestion: !!m.suggestion_id,
    })),
    workspace: ws,
  };
}

/* ─────────────────────────────── Linking a meeting to a booking ─────────────────────────────── */

/**
 * A meeting the coach never touched (built by itself for a booking): safe to step aside for theirs.
 * One that already asked the client something (its pre-call questions, any form on it) isn't: their
 * answers belong to it, so it stays and the link is refused.
 */
const untouched = (m: any) =>
  !!m.auto_prepared &&
  !m.coach_reviewed_at &&
  !m.deck &&
  !m.coach_notes?.trim() &&
  !m.questionnaire?.sent_at &&
  OPEN.has(m.status) &&
  !(m.live && Object.keys(m.live).some((k) => k !== "key"));

/** Forms on a meeting (sent, or answers on file linked), never counting removed ones. */
async function hasForms(sb: Db, sessionId: string): Promise<boolean> {
  const { count, error } = await sb.from("coaching_session_forms").select("id", { count: "exact", head: true }).eq("session_id", sessionId).neq("status", "cancelled");
  if (error) throw new Error(error.message);
  return (count ?? 0) > 0;
}

/**
 * Put a meeting on a booking (server side, after the caller was checked): an
 * untouched meeting made by itself for that booking steps aside (cancelled),
 * so the booking keeps one meeting, the coach's. Same client only.
 */
async function linkBookingRow(sb: Db, x: { sessionId: string; pt: any; userId: string }): Promise<string> {
  const { data: s, error } = await sb.from("coaching_sessions").select("*").eq("id", x.sessionId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!s) throw new Error("That meeting isn't there.");
  const m = s as any;
  if (m.client_id !== x.pt.client_id) throw new Error("That meeting is another client's.");
  if (m.pt_session_id === x.pt.id) return m.id;
  if (m.pt_session_id) throw new Error("That meeting is already on another booking.");
  if (!OPEN.has(m.status)) throw new Error("That meeting is over, so it can't go on a booking.");
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data: holders } = await sb.from("coaching_sessions").select("*").eq("pt_session_id", x.pt.id).neq("status", "cancelled");
    for (const h of (holders ?? []) as any[]) {
      if (h.id === m.id) continue;
      if (!untouched(h)) throw new Error("That call already has its own meeting. Open it instead.");
      if (await hasForms(sb, h.id)) throw new Error("That call already has its own meeting, with forms on it. Open it instead.");
      await sb.from("coaching_sessions").update({ status: "cancelled" }).eq("id", h.id).in("status", ["ready", "preparing"]);
      await logSessionEvent(sb, { sessionId: h.id, clientId: h.client_id, actorId: x.userId, actor: "coach", action: "replaced_by_meeting", detail: { by: m.id, pt_session_id: x.pt.id } });
    }
    const { data: done, error: upErr } = await sb
      .from("coaching_sessions")
      .update({ pt_session_id: x.pt.id, scheduled_at: x.pt.starts_at ?? m.scheduled_at ?? null })
      .eq("id", m.id)
      .is("pt_session_id", null)
      .select("id");
    if (!upErr && done?.length) {
      await logSessionEvent(sb, { sessionId: m.id, clientId: m.client_id, actorId: x.userId, actor: "coach", action: "linked_booking", detail: { pt_session_id: x.pt.id } });
      if (m.suggestion_id)
        await sb
          .from("meeting_suggestions")
          .update({ status: "booked", session_id: m.id, decided_by: x.userId, decided_at: new Date().toISOString() })
          .eq("id", m.suggestion_id)
          .in("status", ["open", "snoozed", "prepared", "expired"]);
      return m.id;
    }
    // a meeting was made for the booking at the same moment (the worker): step it aside and try again
    if (upErr && !/coaching_sessions_one_per_booking/.test(upErr.message)) throw new Error(upErr.message);
    if (!upErr && !done?.length) {
      const { data: again } = await sb.from("coaching_sessions").select("pt_session_id").eq("id", m.id).maybeSingle();
      if ((again as any)?.pt_session_id === x.pt.id) return m.id;
      throw new Error("That meeting was just put on another booking.");
    }
  }
  throw new Error("That call already has its own meeting. Open it instead.");
}

/** Put an existing meeting (a presentation made ahead) on an existing booking of the same client. */
export async function linkBooking(c: Caller, data: { sessionId: string; ptSessionId: string }) {
  requireMeetingRelease();
  const { data: s, error } = await c.supabase.from("coaching_sessions").select("id, client_id").eq("id", data.sessionId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!s) throw new Error("You can't see this meeting.");
  await assertReach(c.supabase, c.userId, (s as any).client_id);
  const { data: pt } = await c.supabase.from("pt_sessions").select("id, client_id, starts_at, status, session_type").eq("id", data.ptSessionId).maybeSingle();
  if (!pt || (pt as any).client_id !== (s as any).client_id) throw new Error("That booking isn't this client's.");
  const { isTrainingSessionType } = await import("@/lib/booking-types");
  if (isTrainingSessionType((pt as any).session_type)) throw new Error("That booking is training, not a call.");
  if ((pt as any).status !== "Scheduled") throw new Error("That booking isn't on any more.");
  const sb = await admin();
  const id = await linkBookingRow(sb, { sessionId: data.sessionId, pt, userId: c.userId });
  return { sessionId: id, ptSessionId: (pt as any).id as string };
}

/* ─────────────────────────────── Booking a call ─────────────────────────────── */

export type BookMeetingInput = {
  clientId: string;
  hostCoachId?: string | null;
  date: string;
  startTime: string;
  minutes: number;
  method: MeetingMethod;
  joinUrl?: string | null;
  location?: string | null;
  phoneDirection?: PhoneDirection | null;
  purpose?: string | null;
  sessionId?: string | null;
  suggestionId?: string | null;
  formId?: string | null;
  note?: string | null;
  key: string;
};

export type BookMeetingResult = {
  ptSessionId: string;
  sessionId: string | null;
  meetLink: string | null;
  existing: boolean;
  method: MeetingMethod;
  startsAt: string;
  timezone: string;
  /** what was checked after writing it */
  verified: { booked: boolean; meetLink: boolean; form: boolean; meeting: boolean };
  /** a Meet's state: made, Google still making it, or made without a link */
  meet: { status: "ready" | "pending" | "missing" | "not_needed"; reason: string | null };
  /** things worth knowing, in plain words (a number they can't see, a form that didn't go) */
  notes: string[];
};

/** Has the row been through Google yet, and with which link. */
async function readSync(sb: Db, id: string) {
  const { data } = await sb.from("pt_sessions").select("meet_link, google_event_id, gcal_dirty, gcal_error, starts_at").eq("id", id).maybeSingle();
  return (data as any) ?? null;
}

function meetState(method: MeetingMethod, row: any): BookMeetingResult["meet"] {
  if (method !== "meet") return { status: "not_needed", reason: null };
  if (row?.meet_link) return { status: "ready", reason: null };
  if (row?.gcal_error) return { status: "pending", reason: `Google said: ${String(row.gcal_error).slice(0, 160)}. It tries again by itself.` };
  if (row?.google_event_id && !row?.gcal_dirty) return { status: "missing", reason: "Google made the event but didn't add a Meet link. Add your own link to the call, or try again from Google." };
  return { status: "pending", reason: "Google is still creating the link. It shows on the call within a few minutes." };
}

async function resultFor(sb: Db, pt: any, extra: { existing: boolean; method: MeetingMethod; timezone: string; formId?: string | null; notes?: string[] }): Promise<BookMeetingResult> {
  const row = await readSync(sb, pt.id);
  const { data: m } = await sb.from("coaching_sessions").select("id").eq("pt_session_id", pt.id).neq("status", "cancelled").limit(1);
  const sessionId = ((m ?? []) as any[])[0]?.id ?? null;
  let form = false;
  if (extra.formId && sessionId) {
    const { data: link } = await sb.from("coaching_session_forms").select("id, sent_at").eq("session_id", sessionId).eq("form_id", extra.formId).neq("status", "cancelled").limit(1);
    form = !!((link ?? []) as any[])[0]?.sent_at;
  }
  const meet = meetState(extra.method, row);
  return {
    ptSessionId: pt.id,
    sessionId,
    meetLink: row?.meet_link ?? null,
    existing: extra.existing,
    method: extra.method,
    startsAt: row?.starts_at ?? pt.starts_at,
    timezone: extra.timezone,
    verified: { booked: !!row, meetLink: meet.status === "ready", form, meeting: !!sessionId },
    meet,
    notes: extra.notes ?? [],
  };
}

/** The same call already booked (a double tap, a retry): this client, this type, this start, still on. */
async function sameBooking(sb: Db, x: { clientId: string; cardId: string; date: string; startTime: string }) {
  const { data } = await sb
    .from("pt_sessions")
    .select("id, client_id, starts_at, ends_at, start_time, end_time, status, session_type, title, meeting_method, host_coach_id, created_at")
    .eq("client_id", x.clientId)
    .eq("booking_card_id", x.cardId)
    .eq("session_date", x.date)
    .eq("start_time", `${x.startTime}:00`)
    .eq("status", "Scheduled")
    .gte("created_at", new Date(Date.now() - 30 * 60_000).toISOString())
    .order("created_at")
    .limit(1);
  return ((data ?? []) as any[])[0] ?? null;
}

export async function bookMeeting(c: Caller, data: BookMeetingInput): Promise<BookMeetingResult> {
  requireMeetingRelease();
  await assertReach(c.supabase, c.userId, data.clientId);
  const staff = await staffOf(c);
  const sb = await admin();
  const notes: string[] = [];

  const { data: client, error: cErr } = await sb
    .from("clients")
    .select("id, full_name, first_name, preferred_name, phone, assigned_coach_id, coach_call_access_enabled, coach_sms_access_enabled, archived")
    .eq("id", data.clientId)
    .maybeSingle();
  if (cErr) throw new Error(cErr.message);
  if (!client) throw new Error("You can't see this client.");
  const cl = client as any;
  if (cl.archived) throw new Error("This client is archived. Bring them back before booking a call.");

  // the host: yourself, or (the admin only) another coach who can host
  const hosts = await hostsFor(sb, staff);
  let host: Host | null;
  if (data.hostCoachId) {
    host = hosts.find((h) => h.id === data.hostCoachId) ?? null;
    if (!host) throw new Error(staff.isAdmin ? "That coach can't host calls (no login, or not active)." : "Only the admin can book a call another coach hosts.");
  } else host = defaultHost(hosts, staff, cl.assigned_coach_id ?? null);
  if (!host) throw new Error("Your login isn't linked to a coach, so there's no one to host the call.");

  const [{ settings }, owners, card, ws] = await Promise.all([settingsFor(sb, host.id), ownerCoachIds(sb), generalCallCard(sb), workspaceReady()]);
  const { isTrainingSessionType } = await import("@/lib/booking-types");
  if (isTrainingSessionType(card.session_type) || card.uses_credit) throw new Error("The call type is set up as training. Fix General Call in Calendar, then Booking.");
  const tz = zoneOf(settings, card.timezone);

  // when, in the host's time zone
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.date) || !/^\d{2}:\d{2}$/.test(data.startTime)) throw new Error("Pick a day and a time.");
  const minutes = Math.round(data.minutes);
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 120) throw new Error("A call is 5 to 120 minutes long.");
  const start = wallTimeToUtc(data.date, data.startTime, tz);
  const end = new Date(start.getTime() + minutes * 60_000);
  if (start.getTime() < Date.now() - 5 * 60_000) throw new Error("That time has passed. Log a past meeting instead.");
  if (start.getTime() > Date.now() + 180 * DAY) throw new Error("Book calls up to six months ahead.");
  const endDate = localDateISO(end, tz);
  if (endDate !== data.date) throw new Error("A call has to end the same day it starts.");

  // how it happens
  const method = data.method;
  let joinUrl: string | null = null;
  let phoneDirection: PhoneDirection | null = null;
  let location: string | null = null;
  const coachPhone = settings.businessPhone ?? host.phone ?? null;
  const visible = coachPhoneVisible(cl);
  if (method === "meet") {
    const conn = await connectionOf(sb, host.id);
    const check = meetHostCheck({ hostCoachId: host.id, ownerCoachId: owners.has(host.id) ? host.id : [...owners][0] ?? null, connection: conn, workspace: ws, hostName: host.name });
    if (!check.ok) throw new Error(check.reason);
  } else if (method === "custom") {
    joinUrl = (data.joinUrl?.trim() || settings.customUrl || "").trim() || null;
    if (!joinUrl || !isHttpsUrl(joinUrl)) throw new Error("Add the call's link (it has to start with https://).");
  } else if (method === "phone") {
    phoneDirection = data.phoneDirection ?? settings.phoneDirection;
    if (phoneDirection === "client_calls") {
      if (!coachPhone) throw new Error("Add your business phone in your meeting settings first, or call them yourself.");
      if (!visible) notes.push(`Calls and texts are off for ${cl.preferred_name || cl.first_name || "them"}, so they won't see your number. Turn call access on, or call them.`);
    } else if (!cl.phone?.trim()) notes.push("There's no phone number on file for them yet.");
  } else if (method === "in_person") {
    location = data.location?.trim() || settings.inPersonLocation || card.location || null;
    if (!location) notes.push("No place is set for this call.");
  } else throw new Error("Pick how you'll meet.");
  const place = bookingLocation({ method, phoneDirection, clientPhone: cl.phone ?? null, coachPhone, coachPhoneVisible: visible, location, joinUrl, settings });

  // a presentation made ahead: checked before anything is booked
  if (data.sessionId) {
    const { data: s } = await sb.from("coaching_sessions").select("id, client_id, status, pt_session_id").eq("id", data.sessionId).maybeSingle();
    if (!s || (s as any).client_id !== data.clientId) throw new Error("That meeting isn't this client's.");
    if ((s as any).pt_session_id) {
      // a retry of this very booking (its answer lost, a card run again): the call it's already on, never an error
      const { data: on } = await sb
        .from("pt_sessions")
        .select("id, client_id, booking_card_id, session_date, start_time, status, starts_at, meeting_method")
        .eq("id", (s as any).pt_session_id)
        .maybeSingle();
      const pt = on as any;
      const same =
        !!pt &&
        pt.client_id === data.clientId &&
        pt.booking_card_id === card.id &&
        pt.session_date === data.date &&
        String(pt.start_time ?? "").slice(0, 5) === data.startTime &&
        pt.status === "Scheduled";
      if (same) return resultFor(sb, pt, { existing: true, method: (pt.meeting_method as MeetingMethod) ?? method, timezone: tz, formId: data.formId, notes });
      throw new Error("That meeting is already booked.");
    }
    if (!OPEN.has((s as any).status)) throw new Error("That meeting is over, so it can't be booked.");
  }
  if (data.suggestionId) {
    const { data: sug } = await sb.from("meeting_suggestions").select("id, client_id").eq("id", data.suggestionId).maybeSingle();
    if (!sug || (sug as any).client_id !== data.clientId) throw new Error("That suggestion isn't this client's.");
  }

  // the same call already booked (a double tap, a retry): that one, never a second
  const same = await sameBooking(sb, { clientId: data.clientId, cardId: card.id, date: data.date, startTime: data.startTime });
  if (same) return resultFor(sb, same, { existing: true, method: (same.meeting_method as MeetingMethod) ?? method, timezone: tz, formId: data.formId, notes });

  // a soft clash warning, never a refusal: the coach can double-book on purpose
  try {
    const { busy } = await hostBusy(sb, host.id, start.toISOString(), end.toISOString(), owners);
    if (!clearOfBusy(start.getTime(), minutes, busy, 0)) notes.push("This overlaps something already on your calendar.");
  } catch {
    /* a clash check that can't run never stops a booking */
  }

  const hold = await holdTime(sb, start.getTime(), end.getTime());
  if (!hold) {
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 600));
      const again = await sameBooking(sb, { clientId: data.clientId, cardId: card.id, date: data.date, startTime: data.startTime });
      if (again) return resultFor(sb, again, { existing: true, method, timezone: tz, formId: data.formId, notes });
    }
    throw new Error("Someone is booking that time right now. Try again in a moment.");
  }
  const { localTimeHM } = await import("@/lib/schedule-time");
  const first = (cl.preferred_name || cl.first_name || "").trim();
  let pt: any;
  try {
    const again = await sameBooking(sb, { clientId: data.clientId, cardId: card.id, date: data.date, startTime: data.startTime });
    if (again) return resultFor(sb, again, { existing: true, method, timezone: tz, formId: data.formId, notes });
    const note = data.note?.trim() ? data.note.trim().slice(0, 1000) : null;
    const { data: row, error } = await sb
      .from("pt_sessions")
      .insert({
        client_id: data.clientId,
        title: card.name || "General Call",
        session_type: card.session_type || "Consultation",
        custom_type: card.session_type === "Custom Session" ? card.custom_type : null,
        booking_card_id: card.id,
        session_date: data.date,
        start_time: data.startTime,
        end_time: localTimeHM(end, tz),
        timezone: tz,
        location: place,
        // the coach's words to them ("Note to Marc"); their own notes stay private elsewhere
        notes: [card.default_notes?.trim() || null, note].filter(Boolean).join("\n\n") || null,
        client_visible_notes: true,
        visible_to_client: true,
        reminders_enabled: card.reminders_enabled ?? true,
        send_confirmation_email: card.send_confirmation_email ?? true,
        uses_credit: false,
        status: "Scheduled",
        booked_via: null,
        host_coach_id: host.id,
        meeting_method: method,
        wants_meet: method === "meet",
        join_url: method === "custom" ? joinUrl : null,
        phone_direction: method === "phone" ? phoneDirection : null,
      })
      .select("id, client_id, title, session_type, starts_at, ends_at, start_time, end_time, status, host_coach_id")
      .single();
    if (error) throw new Error(error.message);
    pt = row;
  } finally {
    await releaseTime(sb, hold);
  }

  // into Google now (a Meet link made with it), not on the next tick
  if (ws || method === "meet") {
    try {
      const { syncPtSessionsToGoogle } = await import("@/lib/pt-session-gcal.server");
      for (let i = 0; i < 2; i++) {
        await syncPtSessionsToGoogle(sb, 8);
        const r = await readSync(sb, pt.id);
        if (!r?.gcal_dirty) break;
      }
    } catch {
      /* the 5-minute tick picks it up */
    }
  }

  // its meeting: the presentation made ahead, else made now (never a second one)
  let sessionId: string | null = null;
  try {
    if (data.sessionId) sessionId = await linkBookingRow(sb, { sessionId: data.sessionId, pt, userId: c.userId });
    else {
      const { autoPrepare } = await import("./meetings.server");
      sessionId = await autoPrepare(c.supabase, sb, pt, { coachUserId: host.userId ?? c.userId, includeTests: !!c.trusted });
    }
  } catch (e: any) {
    notes.push(`The call is booked, but its meeting couldn't be set up: ${e?.message ?? "try again from Calls & Meetings"}.`);
  }
  if (sessionId) {
    const purpose = data.purpose?.trim() ? data.purpose.trim().slice(0, 200) : null;
    const { data: m } = await sb.from("coaching_sessions").select("purpose, suggestion_id").eq("id", sessionId).maybeSingle();
    const patch: Record<string, unknown> = {};
    if (purpose && !(m as any)?.purpose) patch.purpose = purpose;
    if (data.suggestionId && !(m as any)?.suggestion_id) patch.suggestion_id = data.suggestionId;
    if (Object.keys(patch).length) await sb.from("coaching_sessions").update(patch).eq("id", sessionId);
    if (data.suggestionId)
      await sb
        .from("meeting_suggestions")
        .update({ status: "booked", session_id: sessionId, decided_by: c.userId, decided_at: new Date().toISOString() })
        .eq("id", data.suggestionId)
        .in("status", ["open", "snoozed", "prepared", "expired"]);
    await logSessionEvent(sb, {
      sessionId,
      clientId: data.clientId,
      actorId: c.userId,
      actor: "coach",
      action: "booked_call",
      detail: { pt_session_id: pt.id, method, host_coach_id: host.id, key: data.key.slice(0, 80), minutes },
    });
  }

  // the form, sent from the meeting (its card in their chat), when one was picked
  if (data.formId && sessionId) {
    try {
      const forms = await import("./forms.ops.server");
      const r = await forms.linkMeetingForm(c, { sessionId, formId: data.formId, send: true });
      if (!r.linkId) notes.push("The form couldn't be sent. Send it from the meeting.");
    } catch (e: any) {
      notes.push(`The form didn't go: ${e?.message ?? "send it from the meeting"}.`);
    }
  }

  return resultFor(sb, pt, { existing: false, method, timezone: tz, formId: data.formId, notes });
}

/** The host's open times for one length (when the coach changes the host or the length). */
export async function getMeetingSlots(c: Caller, data: { clientId: string; hostCoachId: string; minutes: number }) {
  await assertReach(c.supabase, c.userId, data.clientId);
  const staff = await staffOf(c);
  const sb = await admin();
  const hosts = await hostsFor(sb, staff);
  const host = hosts.find((h) => h.id === data.hostCoachId);
  if (!host) throw new Error(staff.isAdmin ? "That coach can't host calls." : "Only the admin can book a call another coach hosts.");
  const [{ settings }, owners, card] = await Promise.all([settingsFor(sb, host.id), ownerCoachIds(sb), generalCallCard(sb)]);
  const tz = zoneOf(settings, card.timezone ?? DEFAULT_TZ);
  return slotsFor(sb, host, settings, tz, Math.max(5, Math.min(120, Math.round(data.minutes))), owners);
}
