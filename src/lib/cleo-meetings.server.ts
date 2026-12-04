/**
 * Cleo and Calls & Meetings (Dec 2 2026), server side: the meetings lookup
 * (done, upcoming, suggested, one meeting in detail, and what booking a call
 * would take) and the four meeting cards: prepare a meeting, book a call, send
 * a form for a meeting, put a prepared meeting on a call already booked.
 *
 * - Reads go through the caller's own login (RLS decides), exactly as the
 *   Calls & Meetings screens read; a client's conversation reads only that
 *   client.
 * - A card's words come from the database when it's offered, so what the
 *   person confirms is what runs: a Meet for a host with no Google, a time
 *   that's passed, another client's booking or meeting, a form outside their
 *   library are refused then, and checked again when it runs.
 * - A card runs through the same operations the app's buttons use
 *   (sessions.ops.server prepareSession, booking.ops.server bookMeeting and
 *   linkBooking, forms.ops.server linkMeetingForm), with a Caller built from
 *   the person who asked: their own session on Confirm, the service role
 *   named as them on the owner's approval. Never a request-bound server
 *   function (those would act as whoever tapped Approve).
 * - What a done card says is read back after it ran, and it links to the
 *   work itself (the meeting).
 */
import { BUSINESS_TZ } from "@/lib/billing-schedule";
import { CALLS_MEETINGS_RELEASED, MEETINGS_UNAVAILABLE, meetingProjection, requireMeetingRelease } from "@/lib/coaching-sessions/release";
import { localDateISO, wallTimeToUtc } from "@/lib/schedule-time";
import type { ActionLink, ActorCtx } from "@/lib/cleo-actions.server";
import type { Caller } from "@/lib/coaching-sessions/sessions.ops.server";
import { METHOD_WORDS, defaultMethod, isHttpsUrl, methodOf, type MeetingMethod, type PhoneDirection } from "@/lib/coaching-sessions/methods";
import {
  WORKSPACE_LINK,
  bookResult,
  bookSummary,
  deckLines,
  formInLibraryOf,
  formLines,
  howWords,
  linkResult,
  linkSummary,
  meetingLink,
  meetingTitle,
  overlaps,
  planLines,
  prepareResult,
  prepareSummary,
  sendFormResult,
  sendFormSummary,
  suggestionLine,
  tzWords,
  untouchedMeeting,
  whenIn,
  type MeetingActionKind,
} from "@/lib/cleo-meetings";

type Db = any;
const DAY = 86_400_000;
const OPEN = new Set(["preparing", "ready", "live"]);

async function service(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

async function assertReach(db: Db, userId: string, clientId: string) {
  const { assertStaffReachesClient } = await import("@/lib/staff-client-access.server");
  await assertStaffReachesClient(db, userId, clientId);
}

type ClientRow = { id: string; name: string; first: string; userId: string | null };

async function clientOf(db: Db, id: string): Promise<ClientRow> {
  const { data, error } = await db.from("clients").select("id, full_name, preferred_name, first_name, last_name, user_id").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("I couldn't find that client.");
  const c = data as any;
  const first = (c.preferred_name || c.first_name || (c.full_name ?? "").split(" ")[0] || "them").trim();
  const name = (c.full_name ?? "").trim() || `${c.preferred_name || c.first_name || ""} ${c.last_name ?? ""}`.trim() || "the client";
  return { id: c.id, name, first, userId: c.user_id ?? null };
}

const minutesOf = (startsAt: string | null | undefined, endsAt: string | null | undefined) =>
  startsAt && endsAt ? Math.max(5, Math.round((Date.parse(endsAt) - Date.parse(startsAt)) / 60_000)) : null;

const callWhen = (pt: { starts_at: string; timezone?: string | null }) => `${whenIn(pt.starts_at, pt.timezone ?? BUSINESS_TZ)} (${tzWords(pt.timezone ?? BUSINESS_TZ)})`;

/** A call booked for this client: theirs, a call (never training), still on. */
async function bookingOf(db: Db, ptSessionId: string, clientId: string) {
  const { data, error } = await db
    .from("pt_sessions")
    .select("id, client_id, title, session_type, starts_at, ends_at, timezone, status, location, meet_link, join_url, meeting_method, wants_meet, phone_direction, host_coach_id")
    .eq("id", ptSessionId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const pt = data as any;
  if (!pt || pt.client_id !== clientId) throw new Error("That booking isn't this client's.");
  const { isTrainingSessionType } = await import("@/lib/booking-types");
  if (isTrainingSessionType(pt.session_type)) throw new Error("That booking is training, not a call.");
  if (pt.status !== "Scheduled") throw new Error("That booking isn't on any more.");
  return pt;
}

/** The meeting a booking already has (not cancelled), if any. */
async function meetingOnBooking(db: Db, ptSessionId: string) {
  const { data } = await db
    .from("coaching_sessions")
    .select("id, client_id, status, auto_prepared, coach_reviewed_at, deck, coach_notes, live, event, purpose")
    .eq("pt_session_id", ptSessionId)
    .neq("status", "cancelled")
    .limit(1);
  return ((data ?? []) as any[])[0] ?? null;
}

async function coachName(db: Db, coachId: string | null | undefined): Promise<string | null> {
  if (!coachId) return null;
  try {
    const { data } = await db.from("coaches").select("full_name, first_name").eq("id", coachId).maybeSingle();
    return ((data as any)?.full_name || (data as any)?.first_name || null) as string | null;
  } catch {
    return null;
  }
}

/** A form, read with the caller's own login (so only one in their library comes back). */
async function libraryForm(db: Db, formId: string) {
  const { data, error } = await db.from("nf_forms").select("id, title, archived, active, form_type, settings, owner_id, shared").eq("id", formId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || (data as any).archived) throw new Error("That form isn't in your library.");
  return data as any;
}

function notSendableWhy(f: any): string {
  return f.settings?.lift_request === true
    ? "A lift request goes out from their competition. Send it from there."
    : "This one is filled in during their account setup, so it can't be sent. Their saved answers can be linked to the meeting instead.";
}

/**
 * On an approved coach request the operations read with the service role, so
 * the form is checked against the requester's own library here (the same rule
 * as `nf_staff_form_ids()`): a coach never sends another coach's private form.
 */
async function assertFormInLibrary(admin: Db, formId: string, actor: ActorCtx) {
  const { data } = await admin.from("nf_forms").select("owner_id, shared, archived").eq("id", formId).maybeSingle();
  if (!formInLibraryOf(data as any, { userId: actor.userId, isAdmin: actor.asRequester?.role === "admin" })) throw new Error("That form isn't in their library, so it wasn't sent.");
}

/** The operations' caller: the person who asked, never whoever approved. */
async function callerFor(actor: ActorCtx): Promise<Caller> {
  if (!actor.asRequester) return { supabase: actor.supabase, userId: actor.userId };
  // the service role can't ask cleo_allowed() about them (it reads the session): ask about the requester
  const { cleoForUser } = await import("@/lib/coaching-sessions/sessions.server");
  return { supabase: actor.supabase, userId: actor.userId, cleo: await cleoForUser(actor.supabase, actor.userId) };
}

/** The client a meeting card acts on (a session's client for the session cards). Null when it can't be told. */
export async function meetingClientOf(db: Db, kind: MeetingActionKind, p: any): Promise<string | null> {
  if (kind === "send_meeting_form" || kind === "link_booking_to_meeting") {
    if (typeof p?.session_id !== "string") return null;
    const { data } = await db.from("coaching_sessions").select("client_id").eq("id", p.session_id).maybeSingle();
    return ((data as any)?.client_id as string | undefined) ?? null;
  }
  return typeof p?.client_id === "string" ? p.client_id : null;
}

/** Where to look before it runs (replaced by the meeting itself once it's done). */
export function meetingActionLinkAtPropose(kind: MeetingActionKind, p: any): ActionLink {
  switch (kind) {
    case "prepare_meeting":
      return { href: `/admin/clients/${p.client_id}?tab=meetings`, label: "Open their meetings" };
    case "book_meeting":
      return p.session_id ? meetingLink(p.session_id) : WORKSPACE_LINK;
    case "send_meeting_form":
    case "link_booking_to_meeting":
      return meetingLink(p.session_id);
  }
}

/* ─────────────────────────────── Cards: the words, from the database ─────────────────────────────── */

export async function describeMeetingAction(db: Db, kind: MeetingActionKind, p: any, requester: string): Promise<string> {
  requireMeetingRelease();
  switch (kind) {
    case "prepare_meeting":
      return describePrepare(db, p, requester);
    case "book_meeting":
      return describeBook(db, p, requester);
    case "send_meeting_form":
      return describeSendForm(db, p, requester);
    case "link_booking_to_meeting":
      return describeLink(db, p, requester);
  }
}

async function describePrepare(db: Db, p: any, requester: string): Promise<string> {
  await assertReach(db, requester, p.client_id);
  const c = await clientOf(db, p.client_id);
  let event: { title: string; date: string | null } | null = null;
  if (p.event_key) {
    const { clientMeetingOptions } = await import("@/lib/coaching-sessions/workspace.ops.server");
    const opts = await clientMeetingOptions({ supabase: db, userId: requester }, { clientId: p.client_id });
    const e = (opts.events as any[]).find((x) => x.key === p.event_key);
    if (!e) throw new Error("I couldn't find that event for them. Read meetings (mode upcoming) for their event keys.");
    event = { title: e.title, date: e.date ?? null };
  }
  let booking: { when: string } | null = null;
  if (p.pt_session_id) {
    const pt = await bookingOf(db, p.pt_session_id, p.client_id);
    const held = await meetingOnBooking(db, pt.id);
    if (held) throw new Error(`That call already has its meeting (meeting id ${held.id}). Open it instead of preparing another.`);
    booking = { when: callWhen(pt) };
  }
  let suggestion: { purpose: string; builtAhead: boolean } | null = null;
  if (p.suggestion_id) {
    const { data: s } = await db.from("meeting_suggestions").select("id, client_id, purpose, status, session_id").eq("id", p.suggestion_id).maybeSingle();
    const sug = s as any;
    if (!sug || sug.client_id !== p.client_id) throw new Error("That suggestion isn't this client's.");
    if (sug.status === "prepared" || sug.status === "booked")
      throw new Error(sug.session_id ? `That suggestion already has its meeting (meeting id ${sug.session_id}).` : "That suggestion has already been taken on.");
    if (!["open", "snoozed", "expired"].includes(sug.status)) throw new Error("That suggestion was dismissed.");
    suggestion = { purpose: String(sug.purpose ?? "Suggested meeting"), builtAhead: !!sug.session_id };
  }
  let template: string | null = null;
  if (p.template) {
    const { DECK_TEMPLATES } = await import("@/lib/coaching-sessions/deck");
    template = (DECK_TEMPLATES as any)[p.template]?.title ?? null;
  }
  return prepareSummary({
    clientName: c.name,
    title: event?.title ?? (p.purpose?.trim() || "General meeting"),
    format: p.format === "touch_base" ? "touch_base" : "call",
    minutes: p.format === "touch_base" ? 10 : (p.minutes ?? null),
    event,
    booking,
    suggestion,
    priorities: p.priorities ?? [],
    template,
  });
}

async function describeBook(db: Db, p: any, requester: string): Promise<string> {
  await assertReach(db, requester, p.client_id);
  const booking = await import("@/lib/coaching-sessions/booking.ops.server");
  // the same read the booking sheet opens with: the hosts this person may book for, each one's
  // settings and Meet check, the host's open times and busy time
  const o = await booking.getBookingOptions({ supabase: db, userId: requester }, { clientId: p.client_id, hostCoachId: p.host_coach_id, minutes: p.minutes });
  const host = (o.hosts as any[]).find((h) => h.id === p.host_coach_id);
  if (!host) throw new Error(o.isAdmin ? "That coach can't host calls (no login, or not active)." : "Only the admin can book a call another coach hosts.");
  const tz: string = o.slots?.tz ?? host.settings?.timezone ?? BUSINESS_TZ;
  const start = wallTimeToUtc(p.date, p.time, tz);
  if (Number.isNaN(start.getTime())) throw new Error("Pick a day and a time.");
  if (start.getTime() < Date.now() + 60_000) throw new Error("That time has already passed.");
  if (start.getTime() > Date.now() + 180 * DAY) throw new Error("Book calls up to six months ahead.");
  if (localDateISO(new Date(start.getTime() + p.minutes * 60_000), tz) !== p.date) throw new Error("A call has to end the same day it starts.");

  const notes: string[] = [];
  const method: MeetingMethod = p.method;
  let joinUrl: string | null = null;
  let phoneDirection: PhoneDirection | null = null;
  let location: string | null = null;
  if (method === "meet") {
    if (!host.meet?.ok) throw new Error(host.meet?.reason ?? `${host.name} can't host a Google Meet.`);
  } else if (method === "custom") {
    joinUrl = (p.join_url?.trim() || host.settings?.customUrl || "").trim() || null;
    if (!joinUrl || !isHttpsUrl(joinUrl)) throw new Error("Add the call's link (it has to start with https://).");
  } else if (method === "phone") {
    phoneDirection = p.phone_direction ?? host.settings?.phoneDirection ?? "coach_calls";
    if (phoneDirection === "client_calls") {
      if (!host.businessPhone) throw new Error(`${host.name} has no business phone in their meeting settings, so they can't call in. Book it as the coach calling them instead.`);
      if (!o.client.callAccess) notes.push(`Calls and texts are off for ${o.client.firstName}, so they won't see the number.`);
    } else if (!o.client.hasPhone) notes.push(`There's no phone number on file for ${o.client.firstName}.`);
  } else if (method === "in_person") {
    location = p.location?.trim() || host.settings?.inPersonLocation || null;
    if (!location) notes.push("No place is set for it.");
  }

  let attached: string | null = null;
  if (p.session_id) {
    const m = (o.openMeetings as any[]).find((x) => x.id === p.session_id);
    if (!m) throw new Error("That prepared meeting isn't waiting for a booking (it's booked already, over, or another client's).");
    attached = m.title;
  }
  if (p.suggestion_id) {
    const { data: s } = await db.from("meeting_suggestions").select("client_id, status").eq("id", p.suggestion_id).maybeSingle();
    if (!s || (s as any).client_id !== p.client_id) throw new Error("That suggestion isn't this client's.");
  }
  let formTitle: string | null = null;
  if (p.form_id) {
    const f = await libraryForm(db, p.form_id);
    const { sendableFromMeeting } = await import("@/lib/coaching-sessions/meeting-forms");
    if (!sendableFromMeeting(f)) throw new Error(notSendableWhy(f));
    formTitle = f.title;
    if (!o.client.hasApp) notes.push(`${o.client.firstName} doesn't have the app yet, so the form can't go.`);
  }

  // the same call already on (a card proposed twice): never a second booking
  const { data: same } = await db.from("pt_sessions").select("id, session_type").eq("client_id", p.client_id).eq("status", "Scheduled").eq("starts_at", start.toISOString()).limit(5);
  const { isTrainingSessionType } = await import("@/lib/booking-types");
  const dup = ((same ?? []) as any[]).find((x) => !isTrainingSessionType(x.session_type));
  if (dup) throw new Error(`${o.client.firstName} already has a call booked at that time (booking id ${dup.id}).`);

  if (o.slots?.busy && overlaps(start.getTime(), p.minutes, o.slots.busy)) notes.push(`It overlaps something already on ${host.name}'s calendar.`);
  if (o.slots && !o.slots.googleChecked && host.google?.kind !== "none" && host.google?.kind !== "off") notes.push("Google couldn't be checked for clashes just now.");

  return bookSummary({
    clientName: o.client.name,
    hostName: host.name,
    startIso: start.toISOString(),
    tz,
    minutes: p.minutes,
    method,
    joinUrl,
    phoneDirection,
    location,
    purpose: p.purpose ?? null,
    meetingTitle: attached,
    formTitle,
    notes,
  });
}

async function describeSendForm(db: Db, p: any, requester: string): Promise<string> {
  const s = await sessionFor(db, p.session_id);
  await assertReach(db, requester, s.client_id);
  if (!OPEN.has(s.status)) throw new Error("That meeting is over, so there's nothing to send for it.");
  const c = await clientOf(db, s.client_id);
  if (!c.userId) throw new Error(`${c.first} doesn't have the app yet, so there's nowhere to send it.`);
  const { PRE_CALL_FORM, sendableFromMeeting } = await import("@/lib/coaching-sessions/meeting-forms");
  const formId: string = p.form_id ?? PRE_CALL_FORM;
  const preCall = formId === PRE_CALL_FORM;
  const f = await libraryForm(db, formId);
  if (!preCall && !sendableFromMeeting(f)) throw new Error(notSendableWhy(f));
  if (!preCall) {
    const { data: links } = await db
      .from("coaching_session_forms")
      .select("id, kind, sent_at")
      .eq("session_id", s.id)
      .eq("form_id", formId)
      .eq("source", "native")
      .neq("status", "cancelled")
      .limit(1);
    const l = ((links ?? []) as any[])[0];
    if (l?.kind === "prior") throw new Error("Their earlier answers to this form are linked to this meeting already. Remove them from the meeting first to ask again.");
    if (l?.sent_at) throw new Error(`It already went for this meeting on ${String(l.sent_at).slice(0, 10)}.`);
  }
  let why: string[] = [];
  if (preCall) {
    if (s.questionnaire?.sent_at && Date.now() - Date.parse(s.questionnaire.sent_at) < 10 * 60_000) throw new Error("Their pre-call questions went a moment ago.");
    // the same questions sendSessionQuestions would ask: only what their records can't tell
    const { loadSessionContext, questionsFor } = await import("@/lib/coaching-sessions/sessions.server");
    const ctx = await loadSessionContext(db, s.client_id);
    let topicsKnown = false;
    if (s.pt_session_id) {
      const { data: t } = await db.from("coaching_call_topics").select("topics").eq("pt_session_id", s.pt_session_id).maybeSingle();
      topicsKnown = !!(t as any)?.topics?.trim();
    }
    const q = await questionsFor(ctx, s.event?.title ? s.event : null, topicsKnown);
    if (!q.keys.length) throw new Error("Nothing is missing: there's nothing to ask before this call.");
    why = q.reasons;
  }
  const when = s.scheduled_at ? `${whenIn(s.scheduled_at, BUSINESS_TZ)} (${tzWords(BUSINESS_TZ)})` : null;
  const summary = sendFormSummary({
    clientName: c.name,
    formTitle: f.title ?? "Before our call",
    preCall,
    meetingTitle: meetingTitle(s),
    when,
    required: !!p.required,
    note: p.note ?? null,
    why,
  });
  return preCall && s.questionnaire?.sent_at ? `${summary}\nThey were asked on ${String(s.questionnaire.sent_at).slice(0, 10)}: this asks again.` : summary;
}

async function describeLink(db: Db, p: any, requester: string): Promise<string> {
  const s = await sessionFor(db, p.session_id);
  await assertReach(db, requester, s.client_id);
  if (!OPEN.has(s.status)) throw new Error("That meeting is over, so it can't go on a booking.");
  if (s.pt_session_id === p.pt_session_id) throw new Error("That meeting is on that call already.");
  if (s.pt_session_id) throw new Error("That meeting is already on another booking.");
  const pt = await bookingOf(db, p.pt_session_id, s.client_id);
  const held = await meetingOnBooking(db, pt.id);
  if (held && held.id !== s.id && !untouchedMeeting(held)) throw new Error(`That call already has its own meeting (meeting id ${held.id}). Open it instead.`);
  const c = await clientOf(db, s.client_id);
  return linkSummary({
    clientName: c.name,
    meetingTitle: meetingTitle(s),
    when: callWhen(pt),
    how: howWords({ method: methodOf(pt), joinUrl: pt.meet_link ?? pt.join_url, phoneDirection: pt.phone_direction, location: pt.location }),
    replaces: !!held && held.id !== s.id,
  });
}

async function sessionFor(db: Db, id: string) {
  const { data, error } = await db
    .from("coaching_sessions")
    .select("id, client_id, status, format, event, purpose, scheduled_at, pt_session_id, questionnaire")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("I couldn't find that meeting.");
  return data as any;
}

/* ─────────────────────────────── Cards: running them, and reading back what was done ─────────────────────────────── */

export async function executeMeetingAction(
  actor: ActorCtx,
  kind: MeetingActionKind,
  p: any,
  ctx: { actionId: string | null },
): Promise<{ result: string; link: ActionLink; made: MeetingMade }> {
  requireMeetingRelease();
  const admin = await service();
  const c = await callerFor(actor);
  // one key per card: a retry of the same card never makes a second meeting
  const key = `cleo:${ctx.actionId ?? crypto.randomUUID()}`;
  switch (kind) {
    case "prepare_meeting": {
      const ops = await import("@/lib/coaching-sessions/sessions.ops.server");
      const r = await ops.prepareSession(c, {
        clientId: p.client_id,
        eventKey: p.event_key ?? null,
        customTitle: p.purpose?.trim() || "General meeting",
        format: p.format === "touch_base" ? "touch_base" : "call",
        minutes: p.minutes ?? null,
        priorities: p.priorities ?? [],
        coachNotes: p.coach_notes ?? null,
        ptSessionId: p.pt_session_id ?? null,
        purpose: p.purpose ?? null,
        suggestionId: p.suggestion_id ?? null,
        key,
      });
      let deckNote = "";
      if (p.template && !r.existing) {
        try {
          const { templateForPurpose } = await import("@/lib/coaching-sessions/deck");
          const { data: m } = await admin.from("coaching_sessions").select("purpose, event").eq("id", r.id).maybeSingle();
          if (p.template !== templateForPurpose((m as any)?.purpose ?? p.purpose ?? null, (m as any)?.event?.kind ?? null)) {
            const deck = await import("@/lib/coaching-sessions/deck.ops.server");
            await deck.updateDeck(c, { sessionId: r.id, ops: [{ op: "template", key: p.template }] as any });
          }
        } catch {
          deckNote = " The presentation kept its usual slides; pick the template on the meeting.";
        }
      }
      // read back what was made
      const { data: row } = await admin
        .from("coaching_sessions")
        .select("id, client_id, status, event, purpose, agenda, minutes, pt_session_id")
        .eq("id", r.id)
        .maybeSingle();
      const m = row as any;
      if (!m || m.client_id !== p.client_id || m.status === "cancelled") throw new Error("The meeting couldn't be read back after preparing it. Check Calls & Meetings before trying again.");
      const points = ((m.agenda?.sections ?? []) as any[]).reduce((n, s) => n + ((s?.items ?? []) as any[]).length, 0);
      let booked: string | null = null;
      if (m.pt_session_id) {
        const { data: pt } = await admin.from("pt_sessions").select("starts_at, timezone").eq("id", m.pt_session_id).maybeSingle();
        if ((pt as any)?.starts_at) booked = callWhen(pt as any);
      }
      return {
        result: prepareResult({ existing: !!r.existing, title: meetingTitle(m), points, minutes: m.minutes ?? m.agenda?.minutes ?? null, booked }) + deckNote,
        link: meetingLink(m.id),
        made: { session_id: m.id },
      };
    }
    case "book_meeting": {
      if (actor.asRequester && p.form_id) await assertFormInLibrary(admin, p.form_id, actor);
      const booking = await import("@/lib/coaching-sessions/booking.ops.server");
      const r = await booking.bookMeeting(c, {
        clientId: p.client_id,
        hostCoachId: p.host_coach_id,
        date: p.date,
        startTime: p.time,
        minutes: p.minutes,
        method: p.method,
        joinUrl: p.join_url ?? null,
        location: p.location ?? null,
        phoneDirection: p.phone_direction ?? null,
        purpose: p.purpose ?? null,
        sessionId: p.session_id ?? null,
        suggestionId: p.suggestion_id ?? null,
        formId: p.form_id ?? null,
        note: p.note ?? null,
        key,
      });
      // read back the booking itself: theirs, on, and how it happens
      const { data: row } = await admin
        .from("pt_sessions")
        .select("id, client_id, status, host_coach_id, meeting_method, wants_meet, starts_at, ends_at, timezone, meet_link, join_url, phone_direction, location")
        .eq("id", r.ptSessionId)
        .maybeSingle();
      const pt = row as any;
      if (!pt || pt.client_id !== p.client_id || pt.status !== "Scheduled") throw new Error("The booking couldn't be read back. Check Calls & Meetings before booking again.");
      const method = (methodOf(pt) ?? r.method) as MeetingMethod;
      let formTitle: string | null = null;
      if (p.form_id) {
        const { data: f } = await admin.from("nf_forms").select("title").eq("id", p.form_id).maybeSingle();
        formTitle = (f as any)?.title ?? "The form";
      }
      return {
        result: bookResult({
          existing: !!r.existing,
          when: callWhen(pt),
          hostName: (await coachName(admin, pt.host_coach_id)) ?? "the host",
          minutes: minutesOf(pt.starts_at, pt.ends_at) ?? p.minutes,
          method,
          meet: r.meet,
          howLine: howWords({ method, joinUrl: pt.join_url ?? pt.meet_link, phoneDirection: pt.phone_direction, location: pt.location }),
          meeting: !!r.sessionId && r.verified.meeting,
          form: formTitle ? { title: formTitle, sent: r.verified.form } : null,
          notes: r.notes ?? [],
        }),
        link: r.sessionId ? meetingLink(r.sessionId) : WORKSPACE_LINK,
        made: { pt_session_id: pt.id, ...(r.sessionId ? { session_id: r.sessionId } : {}) },
      };
    }
    case "send_meeting_form": {
      const { PRE_CALL_FORM } = await import("@/lib/coaching-sessions/meeting-forms");
      const formId: string = p.form_id ?? PRE_CALL_FORM;
      if (actor.asRequester) await assertFormInLibrary(admin, formId, actor);
      const forms = await import("@/lib/coaching-sessions/forms.ops.server");
      const r = await forms.linkMeetingForm(c, { sessionId: p.session_id, formId, send: true, note: p.note ?? null, required: p.required });
      if (!r.linkId) throw new Error("It didn't send. Try again from the meeting.");
      // read back: the link was sent for this meeting, and its message is in their chat
      const { data: link } = await admin.from("coaching_session_forms").select("id, session_id, client_id, sent_at, message_id, status").eq("id", r.linkId).maybeSingle();
      const l = link as any;
      if (!l || l.session_id !== p.session_id || !l.sent_at || l.status === "cancelled") throw new Error("The form couldn't be read back on the meeting. Check it before sending again.");
      const messageId: string | null = l.message_id ?? r.messageId ?? null;
      if (formId === PRE_CALL_FORM && !messageId) {
        const { data: s } = await admin.from("coaching_sessions").select("questionnaire").eq("id", p.session_id).maybeSingle();
        if (!(s as any)?.questionnaire?.message_id) throw new Error("The questions' message couldn't be found in their chat. Check the meeting before sending again.");
      } else if (messageId) {
        const { data: msg } = await admin.from("messages").select("id, client_id").eq("id", messageId).maybeSingle();
        if (!msg || (msg as any).client_id !== l.client_id) throw new Error("The form's message couldn't be found in their chat. Check the meeting before sending again.");
      } else if (!r.already) throw new Error("The form's message couldn't be found in their chat. Check the meeting before sending again.");
      const [{ data: f }, cl] = await Promise.all([admin.from("nf_forms").select("title").eq("id", formId).maybeSingle(), clientOf(admin, l.client_id)]);
      return { result: sendFormResult({ already: !!r.already, formTitle: (f as any)?.title ?? "The form", firstName: cl.first }), link: meetingLink(p.session_id), made: { session_id: p.session_id, link_id: l.id } };
    }
    case "link_booking_to_meeting": {
      const booking = await import("@/lib/coaching-sessions/booking.ops.server");
      const r = await booking.linkBooking(c, { sessionId: p.session_id, ptSessionId: p.pt_session_id });
      const { data: row } = await admin.from("coaching_sessions").select("id, pt_session_id, status, event, purpose").eq("id", r.sessionId).maybeSingle();
      const m = row as any;
      if (!m || m.pt_session_id !== p.pt_session_id) throw new Error("The meeting couldn't be read back on that call. Check Calls & Meetings before trying again.");
      const { data: pt } = await admin.from("pt_sessions").select("starts_at, timezone").eq("id", p.pt_session_id).maybeSingle();
      return { result: linkResult({ meetingTitle: meetingTitle(m), when: (pt as any)?.starts_at ? callWhen(pt as any) : "booked" }), link: meetingLink(m.id), made: { session_id: m.id } };
    }
  }
}

/** The records a meeting card made, kept on the card (`_made`) so the read-back finds them. */
export type MeetingMade = { session_id?: string; pt_session_id?: string; link_id?: string };

type MeetingCheck = { label: string; ok: boolean; detail?: string | null };
type MeetingChange = { label: string; before?: string | null; after?: string | null; kind?: "added" | "removed" | "changed" };

/**
 * The second read-back (cleo-verify.server.ts): what the card made is still
 * there, for this client, as it said. Reads by the ids the run kept, never by a guess.
 */
export async function verifyMeetingAction(db: any, kind: MeetingActionKind, p: any, made: MeetingMade | null): Promise<{ checks: MeetingCheck[]; changes: MeetingChange[] }> {
  const sessionId = made?.session_id ?? (kind === "send_meeting_form" || kind === "link_booking_to_meeting" ? p.session_id : null);
  const meeting = sessionId
    ? ((await db.from("coaching_sessions").select("id, client_id, status, pt_session_id").eq("id", sessionId).maybeSingle()).data as any)
    : null;
  switch (kind) {
    case "prepare_meeting": {
      const ok = !!meeting && meeting.client_id === p.client_id && meeting.status !== "cancelled";
      return { checks: [{ label: "Meeting on their record", ok, detail: ok ? null : "It wasn't found after preparing it." }], changes: ok ? [{ kind: "added", label: "Meeting", after: p.purpose ?? "Prepared" }] : [] };
    }
    case "book_meeting": {
      const ptId = made?.pt_session_id ?? null;
      const pt = ptId ? ((await db.from("pt_sessions").select("id, client_id, status, host_coach_id").eq("id", ptId).maybeSingle()).data as any) : null;
      const booked = !!pt && pt.client_id === p.client_id && pt.status === "Scheduled";
      const checks: MeetingCheck[] = [
        { label: `Booked ${p.date} ${p.time}`, ok: booked, detail: booked ? null : "The booking wasn't found after making it." },
        { label: "With the host asked for", ok: booked && (!p.host_coach_id || pt.host_coach_id === p.host_coach_id) },
      ];
      if (meeting) checks.push({ label: "Meeting on the booking", ok: meeting.pt_session_id === ptId });
      return { checks, changes: booked ? [{ kind: "added", label: "Booking", after: `${p.date} ${p.time}` }] : [] };
    }
    case "send_meeting_form": {
      const link = made?.link_id ? ((await db.from("coaching_session_forms").select("id, session_id, sent_at, status").eq("id", made.link_id).maybeSingle()).data as any) : null;
      const ok = !!link && link.session_id === p.session_id && !!link.sent_at && link.status !== "cancelled";
      return { checks: [{ label: "Form sent for the meeting", ok, detail: ok ? null : "The form wasn't found on the meeting." }], changes: ok ? [{ kind: "added", label: "Pre-meeting form", after: "Sent" }] : [] };
    }
    case "link_booking_to_meeting": {
      const ok = !!meeting && meeting.pt_session_id === p.pt_session_id;
      return { checks: [{ label: "Meeting on the booking", ok }], changes: ok ? [{ kind: "changed", label: "Meeting", after: "On the booking" }] : [] };
    }
  }
}

/* ─────────────────────────────── The meetings lookup ─────────────────────────────── */

export type MeetingsReadCtx = { db: Db; caller: string; scopeClientId?: string | null };
export type MeetingsReadArgs = {
  mode?: "done" | "upcoming" | "suggested" | "detail" | "booking";
  client_id?: string;
  session_id?: string;
  host_coach_id?: string;
  minutes?: number;
  limit?: number;
};

export async function readMeetings(ctx: MeetingsReadCtx, args: MeetingsReadArgs): Promise<string> {
  const mode = args.mode ?? "done";
  if (!CALLS_MEETINGS_RELEASED && mode !== "done" && mode !== "detail") return MEETINGS_UNAVAILABLE;
  const scope = ctx.scopeClientId ?? null;
  // a client's conversation only ever reads that client
  if (scope && args.client_id && args.client_id !== scope) throw new Error("This conversation is restricted to its selected client.");
  const clientId = args.client_id ?? scope ?? null;
  const caller: Caller = { supabase: ctx.db, userId: ctx.caller };
  switch (mode) {
    case "done":
      if (!clientId) throw new Error("Give client_id.");
      return doneText(caller, clientId, args.limit ?? 5);
    case "upcoming":
      return clientId ? clientUpcomingText(caller, clientId) : workspaceUpcomingText(caller);
    case "suggested":
      return clientId ? clientSuggestedText(caller, clientId) : workspaceSuggestedText(caller);
    case "detail":
      if (!args.session_id) throw new Error("Give session_id (a meeting id from mode upcoming or suggested).");
      return detailText(caller, args.session_id, scope ?? args.client_id ?? null);
    case "booking":
      if (!clientId) throw new Error("Give client_id.");
      return bookingText(caller, clientId, args.host_coach_id ?? null, args.minutes ?? null);
  }
}

async function doneText(c: Caller, clientId: string, limit: number): Promise<string> {
  const db = c.supabase;
  await assertReach(db, c.userId, clientId);
  const cl = await clientOf(db, clientId);
  const res = await db
    .from("coaching_sessions")
    .select(meetingProjection("id, event, purpose, scheduled_at, created_at, analysis, analysis_status"))
    .eq("client_id", clientId)
    .eq("status", "done")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (res.error) throw new Error(`meetings: ${res.error.message}`);
  const sessions = (res.data ?? []) as any[];
  if (!sessions.length) return `${cl.name} has no completed meetings on file.`;
  const recRes = await db
    .from("coaching_session_recommendations")
    .select("session_id, title, status, decision_note, applied_at")
    .eq("client_id", clientId)
    .in("session_id", sessions.map((s) => s.id));
  if (recRes.error) throw new Error(`meeting follow-ups: ${recRes.error.message}`);
  const recs = (recRes.data ?? []) as any[];
  return sessions
    .map((s) => {
      const a = s.analysis ?? {};
      const items = (Array.isArray(a.items) ? a.items : [])
        .slice(0, 30)
        .map((i: any) => `- ${i.kind} (${i.basis}, ${i.speaker}): ${String(i.text ?? "").slice(0, 400)}${i.quote ? ` | source: ${String(i.quote).slice(0, 220)}` : ""}`);
      const followups = recs
        .filter((r) => r.session_id === s.id)
        .map((r) => `- Follow-up: ${r.title} (${r.status}${r.applied_at ? ", applied" : ""})${r.decision_note ? `: ${r.decision_note}` : ""}`);
      return [
        `${meetingTitle(s)} · ${String(s.scheduled_at ?? s.created_at).slice(0, 10)} · session ID ${s.id}`,
        s.analysis_status === "ready" ? String(a.summary ?? "No summary on file") : "Meeting analysis not ready",
        ...items,
        ...followups,
      ].join("\n");
    })
    .join("\n\n");
}

async function clientUpcomingText(c: Caller, clientId: string): Promise<string> {
  const db = c.supabase;
  await assertReach(db, c.userId, clientId);
  const cl = await clientOf(db, clientId);
  const now = Date.now();
  const [sessRes, callRes] = await Promise.all([
    db
      .from("coaching_sessions")
      .select("id, status, format, scheduled_at, minutes, event, purpose, pt_session_id, deck_updated_at, suggestion_id, coach_reviewed_at, created_at")
      .eq("client_id", clientId)
      .in("status", ["preparing", "ready", "live"])
      .order("created_at", { ascending: false })
      .limit(15),
    db
      .from("pt_sessions")
      .select("id, title, session_type, starts_at, ends_at, timezone, location, meet_link, join_url, meeting_method, wants_meet, phone_direction, host_coach_id, status, booked_via, client_confirmed_at, confirmation_requested_at")
      .eq("client_id", clientId)
      .eq("status", "Scheduled")
      .gte("ends_at", new Date(now).toISOString())
      .lte("starts_at", new Date(now + 30 * DAY).toISOString())
      .order("starts_at")
      .limit(15),
  ]);
  if (sessRes.error) throw new Error(`meetings: ${sessRes.error.message}`);
  if (callRes.error) throw new Error(`calls: ${callRes.error.message}`);
  const { isTrainingSessionType } = await import("@/lib/booking-types");
  const { appointmentState, SELF_BOOKED_VIA, STATE_WORDS } = await import("@/lib/coaching-sessions/lifecycle");
  const sessions = (sessRes.data ?? []) as any[];
  const calls = ((callRes.data ?? []) as any[]).filter((p) => !isTrainingSessionType(p.session_type));
  const byPt = new Map(sessions.filter((s) => s.pt_session_id).map((s) => [s.pt_session_id as string, s]));
  const hostIds = [...new Set(calls.map((p) => p.host_coach_id).filter(Boolean))] as string[];
  const names = new Map<string, string>();
  if (hostIds.length) {
    const { data } = await db.from("coaches").select("id, full_name, first_name").in("id", hostIds);
    for (const h of (data ?? []) as any[]) names.set(h.id, h.full_name || h.first_name || "Coach");
  }
  let options: any = null;
  try {
    const { clientMeetingOptions } = await import("@/lib/coaching-sessions/workspace.ops.server");
    options = await clientMeetingOptions(c, { clientId });
  } catch {
    options = null;
  }

  const lines = [`${cl.name} (client id ${cl.id}): meetings ahead`];
  lines.push("Booked calls (next 30 days):");
  if (!calls.length) lines.push("- none");
  for (const p of calls) {
    const m = byPt.get(p.id);
    const state = appointmentState({
      status: p.status,
      startsAt: p.starts_at,
      clientConfirmedAt: p.client_confirmed_at,
      confirmationRequestedAt: p.confirmation_requested_at,
      bookedByClient: SELF_BOOKED_VIA.has(String(p.booked_via ?? "")),
    });
    const how = howWords({ method: methodOf(p), joinUrl: p.meet_link ?? p.join_url, phoneDirection: p.phone_direction, location: p.location, showLink: true });
    const minutes = minutesOf(p.starts_at, p.ends_at);
    lines.push(
      `- ${callWhen(p)}${minutes ? `, ${minutes} min` : ""} · ${p.title || p.session_type || "Call"} · ${how} · host ${names.get(p.host_coach_id) ?? "not set"} · ${STATE_WORDS[state]} · booking id ${p.id} · ${
        m
          ? `meeting id ${m.id} (${m.status}${m.coach_reviewed_at ? ", plan reviewed" : ", plan not reviewed yet"}${m.deck_updated_at ? ", presentation edited" : ""})`
          : "no meeting yet (prepare_meeting with this pt_session_id, or link_booking_to_meeting for one already prepared)"
      }`,
    );
  }
  const unbooked = sessions.filter((s) => !s.pt_session_id && s.format !== "retrospective");
  lines.push("Prepared, not booked:");
  if (!unbooked.length) lines.push("- none");
  for (const s of unbooked) {
    lines.push(
      `- "${meetingTitle(s)}" (${s.status}, made ${String(s.created_at).slice(0, 10)}${s.scheduled_at ? `, planned for ${whenIn(s.scheduled_at, BUSINESS_TZ)}` : ""}) · meeting id ${s.id}${s.deck_updated_at ? " · presentation edited" : ""}${s.suggestion_id ? " · from a suggestion" : ""}`,
    );
  }
  const events = ((options?.events ?? []) as any[]).filter((e) => e.daysOut == null || e.daysOut >= 0);
  if (events.length) {
    lines.push("Events a meeting can be about (event_key for prepare_meeting):");
    for (const e of events.slice(0, 8)) lines.push(`- ${e.title} (${e.kind}${e.date ? `, ${e.date}` : ""}${e.daysOut != null ? `, ${e.daysOut} days out` : ""}) · event key ${e.key}`);
  }
  if (options?.suggestion) {
    lines.push("Suggested:");
    lines.push(suggestionLine({ ...options.suggestion, reasons: options.suggestion.reasons ?? [] }));
  }
  lines.push("Links: a meeting is /admin/meetings/<meeting id>; Calls & Meetings is /admin/meetings.");
  return lines.join("\n");
}

async function workspaceUpcomingText(c: Caller): Promise<string> {
  const { getMeetingsWorkspace } = await import("@/lib/coaching-sessions/workspace.ops.server");
  const ws = await getMeetingsWorkspace(c, {});
  const { STATE_WORDS } = await import("@/lib/coaching-sessions/lifecycle");
  const lines = [`Meetings ahead (${ws.upcoming.length}):`];
  if (!ws.upcoming.length) lines.push("- none");
  for (const u of ws.upcoming.slice(0, 25)) {
    lines.push(
      `- ${u.name} (client id ${u.clientId}): ${whenIn(u.at, BUSINESS_TZ)} · ${u.title}${u.minutes ? `, ${u.minutes} min` : ""} · ${howWords({ method: u.method, joinUrl: u.joinUrl, phoneDirection: u.phoneDirection, location: u.location })} · ${u.state ? STATE_WORDS[u.state] : u.status}${u.sessionId ? ` · meeting id ${u.sessionId}` : " · no meeting yet"}${u.ptSessionId ? ` · booking id ${u.ptSessionId}` : " · not booked"}${u.forms.linked ? ` · forms ${u.forms.answered} of ${u.forms.linked} answered` : ""}`,
    );
  }
  if (ws.upcoming.length > 25) lines.push(`- +${ws.upcoming.length - 25} more`);
  const unbooked = ws.presentations.filter((x) => !x.booked);
  if (unbooked.length) {
    lines.push(`Prepared, not booked (${unbooked.length}):`);
    for (const x of unbooked.slice(0, 10)) lines.push(`- ${x.name} (client id ${x.clientId}): "${x.title}" · meeting id ${x.sessionId}${x.hasDeck ? " · presentation edited" : ""}`);
  }
  if (ws.counts.needsLogging) lines.push(`${ws.counts.needsLogging} past meeting${ws.counts.needsLogging === 1 ? "" : "s"} still to log (Calls & Meetings, History).`);
  lines.push(`Times are ${tzWords(BUSINESS_TZ)}. Calls & Meetings: /admin/meetings.`);
  return lines.join("\n");
}

async function clientSuggestedText(c: Caller, clientId: string): Promise<string> {
  const db = c.supabase;
  await assertReach(db, c.userId, clientId);
  const cl = await clientOf(db, clientId);
  const { data, error } = await db
    .from("meeting_suggestions")
    .select("id, client_id, coach_user_id, kind, level, purpose, reasons, evidence, minutes, timing, window_from, window_to, form_id, form_reason, priority, status, snooze_until, session_id, created_at, nf_forms(title)")
    .eq("client_id", clientId)
    .in("status", ["open", "snoozed"])
    .order("priority", { ascending: false })
    .limit(5);
  if (error) throw new Error(`suggestions: ${error.message}`);
  const rows = (data ?? []) as any[];
  if (!rows.length) return `Nothing is suggested for ${cl.name} right now. (Suggestions come from their records: a meet coming, a program ending, a concern, a long gap since the last meeting.)`;
  const { suggestedItemOf } = await import("@/lib/coaching-sessions/workspace.ops.server");
  return [`Suggested meetings for ${cl.name}:`, ...rows.map((r) => suggestionLine(suggestedItemOf(r, cl.first)))].join("\n");
}

async function workspaceSuggestedText(c: Caller): Promise<string> {
  const { getMeetingsWorkspace } = await import("@/lib/coaching-sessions/workspace.ops.server");
  const ws = await getMeetingsWorkspace(c, {});
  const all = [...ws.suggested, ...ws.snoozed];
  if (!all.length) return "Nothing is suggested right now.";
  return [`Suggested meetings (${ws.suggested.length} open${ws.snoozed.length ? `, ${ws.snoozed.length} snoozed` : ""}):`, ...all.slice(0, 20).map((s) => suggestionLine(s))].join("\n");
}

async function detailText(c: Caller, sessionId: string, scopeClient: string | null): Promise<string> {
  const db = c.supabase;
  const { data: head, error } = await db.from("coaching_sessions").select("id, client_id").eq("id", sessionId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!head) throw new Error("I couldn't find that meeting.");
  if (scopeClient && (head as any).client_id !== scopeClient) throw new Error("That meeting is another client's; this conversation is restricted to its selected client.");
  const ops = await import("@/lib/coaching-sessions/sessions.ops.server");
  const r = await ops.getSession(c, { sessionId });
  const s = r.session as any;
  let links: any[] = [];
  let formsRead = true;
  try {
    const forms = await import("@/lib/coaching-sessions/forms.ops.server");
    links = (await forms.getMeetingForms(c, { sessionId })).links as any[];
  } catch {
    formsRead = false;
  }
  const { deckOf, normalizeDeck } = await import("@/lib/coaching-sessions/deck");
  const { summaryStatus } = await import("@/lib/coaching-sessions/meeting-forms");
  const summaries = links
    .map((l) => {
      const status = summaryStatus(l.status);
      return status ? { linkId: l.id, formId: l.formId, title: l.title, status, required: l.required, answers: l.answers, unanswered: l.unanswered, submittedAt: l.submittedAt } : null;
    })
    .filter(Boolean) as any[];
  const stored = !!normalizeDeck(s.deck);
  const deck = deckOf(s, { firstName: r.firstName, forms: summaries });
  const { STATE_WORDS } = await import("@/lib/coaching-sessions/lifecycle");

  const lines = [
    `Meeting "${meetingTitle(s)}" · ${s.status} · ${s.format === "touch_base" ? "touch-base" : s.format} · ${s.minutes ?? s.agenda?.minutes ?? "?"} min · meeting id ${s.id}`,
    `Client: ${r.clientName ?? r.firstName ?? "Client"} (client id ${s.client_id})${r.hasApp ? "" : " · doesn't have the app yet"}`,
  ];
  if (s.purpose) lines.push(`For: ${s.purpose}`);
  const a = r.appointment as any;
  if (a) {
    const host = await coachName(db, a.hostCoachId);
    const tz = a.timezone ?? BUSINESS_TZ;
    const change = a.pendingChange
      ? a.pendingChange.kind === "cancel"
        ? " · they asked to cancel"
        : ` · they asked to move it${a.pendingChange.proposedDate ? ` to ${a.pendingChange.proposedDate}${a.pendingChange.proposedStart ? ` ${String(a.pendingChange.proposedStart).slice(0, 5)}` : ""}` : ""}`
      : "";
    lines.push(
      `Booking: ${a.title} · ${a.startsAt ? `${whenIn(a.startsAt, tz)} (${tzWords(tz)})` : "no time"} · ${howWords({ method: a.method, joinUrl: a.joinUrl, phoneDirection: a.phoneDirection, location: a.location, showLink: true })}${a.method === "phone" && a.phone ? ` · number to dial: ${a.phone}` : ""} · host ${host ?? "not set"} · ${STATE_WORDS[a.state as keyof typeof STATE_WORDS] ?? a.status}${change} · booking id ${a.ptSessionId}`,
    );
  } else lines.push(s.scheduled_at ? `When: ${whenIn(s.scheduled_at, BUSINESS_TZ)} (${tzWords(BUSINESS_TZ)}), no booking linked` : "Not booked yet");
  if (r.readiness) lines.push(`Readiness: ${r.readiness.headline}. ${(r.readiness.items as any[]).map((i) => `${i.label}: ${i.value}`).join("; ")}`);
  const q = s.questionnaire;
  lines.push(`Pre-call questions: ${q?.submitted_at ? `answered ${String(q.submitted_at).slice(0, 10)}` : q?.sent_at ? `sent ${String(q.sent_at).slice(0, 10)}, no answers yet` : "not sent"}`);
  if (s.status === "done" && s.analysis?.summary) lines.push(`What was discussed: ${String(s.analysis.summary).slice(0, 600)}`);
  lines.push(...planLines(s.agenda));
  lines.push(...deckLines(deck, stored));
  lines.push(...(formsRead ? formLines(links) : ["Forms: couldn't be read just now"]));
  lines.push(`Open it: /admin/meetings/${s.id} · presentation: /admin/meetings/${s.id}/deck`);
  return lines.join("\n");
}

async function bookingText(c: Caller, clientId: string, hostId: string | null, minutes: number | null): Promise<string> {
  const booking = await import("@/lib/coaching-sessions/booking.ops.server");
  const o = await booking.getBookingOptions(c, { clientId, hostCoachId: hostId, minutes });
  const yes = (b: boolean) => (b ? "yes" : "no");
  const lines = [
    `Booking a call with ${o.client.name} (client id ${o.client.id})`,
    `Has the app: ${yes(o.client.hasApp)} · phone on file: ${yes(o.client.hasPhone)} · can see the coach's number: ${yes(o.client.callAccess)}`,
    "Hosts (name host_coach_id every time):",
  ];
  for (const h of o.hosts as any[]) {
    const tags = [h.id === o.hostId ? "the default for this client" : null, h.id === o.youCoachId ? "you" : null].filter(Boolean);
    lines.push(
      `- ${h.name} (coach id ${h.id})${tags.length ? ` [${tags.join(", ")}]` : ""} · prefers ${METHOD_WORDS[defaultMethod(h.settings)]} · ${h.settings.defaultMinutes} min default · Google: ${h.google.label} · Meet: ${h.meet.ok ? "available" : `not available (${h.meet.reason})`} · business phone: ${h.businessPhone ? "on file" : "none"}${h.settings.customUrl ? " · own video link on file" : ""}${h.settings.inPersonLocation ? ` · meets in person at ${h.settings.inPersonLocation}` : ""}`,
    );
  }
  lines.push(`Lengths: ${(o.lengths as number[]).join(", ")} min (default ${o.defaultMinutes})`);
  if (o.slots) {
    const host = (o.hosts as any[]).find((h) => h.id === o.hostId);
    lines.push(`Open times for ${host?.name ?? "the host"}, ${o.minutes} min, in ${o.slots.tz} (date and time go in that time zone):`);
    if (o.slots.suggested.length) lines.push(`Suggested: ${o.slots.suggested.map((t: any) => `${t.date} ${t.time}`).join(", ")}`);
    for (const d of o.slots.days.slice(0, 10)) lines.push(`- ${d.date}: ${d.times.slice(0, 10).map((t: any) => t.time).join(", ")}${d.times.length > 10 ? ` (+${d.times.length - 10} more)` : ""}`);
    if (!o.slots.days.length) lines.push("- no open times in their hours over the next 14 days");
    lines.push(o.slots.googleChecked ? "Their Google calendar was checked for clashes." : `Google couldn't be checked for clashes${o.slots.googleReason ? `: ${o.slots.googleReason}` : ""}.`);
  }
  if ((o.openMeetings as any[]).length) {
    lines.push("Prepared meetings with no booking yet (session_id to put on the call):");
    for (const m of o.openMeetings as any[]) lines.push(`- "${m.title}" · meeting id ${m.id}${m.hasDeck ? " · presentation edited" : ""}${m.fromSuggestion ? " · from a suggestion" : ""}`);
  }
  lines.push("Book with propose_book_meeting.");
  return lines.join("\n");
}
