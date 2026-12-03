// Server-only: keeps PT sessions mirrored in the coach's Google Calendar and
// reads Google for double-booking checks. Never import from client code.
//
// Flow: any insert/edit of a session sets pt_sessions.gcal_dirty (DB trigger).
// syncPtSessionsToGoogle() claims dirty rows (pt_gcal_claim, so the 5-minute
// tick and an on-save kick never push the same row twice), creates / updates /
// deletes the Google event, and clears the flag only if the row didn't change
// meanwhile. Hard deletes go through pt_session_gcal_deletes.
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  GATEWAY_BASE,
  gatewayHeaders,
  gcalListEvents,
  workspaceCalendarConfigured,
} from "@/lib/google-cal.server";
import { dropOwnGuestsFromSeries, eventHome, loadCoachCalendars, ownGuestDrop, type CoachCalendars } from "@/lib/gcal-own-guests.server";
import { GCAL_PT_SESSION_KEY, googleEventBlocksTime, type BusyItem } from "@/lib/session-conflicts";
import { DEFAULT_TZ } from "@/lib/schedule-time";

type Admin = SupabaseClient<any, any, any>;

const MAX_ATTEMPTS = 5;
/** Sessions that ended longer ago than this are never pushed to Google (but see LATE_ADD_MAX_MS). */
const HISTORY_CUTOFF_MS = 2 * 24 * 60 * 60 * 1000;
/** How far back a done session added after the fact still gets its Google event. */
const LATE_ADD_MAX_MS = 30 * 24 * 60 * 60 * 1000;

export type GcalAction = "write" | "remove" | "keep";

/**
 * What the sync does with one session in Google: write it (create, or update
 * the event it has), take it off, or leave Google as it is. A booked session is
 * written until 2 days after it ends. A done session added in the last 2 days
 * (`time_set_at`) that has no event yet is written too, if it ended in the last
 * 30: it was logged or put back after the fact and the coach's calendar should
 * show it happened (Marc's Nov 9 session, put back on Nov 11 after a request
 * moved it away, never reached Google). A cancel, late cancel or move comes off
 * Google only before the session ends; everything else in the past is history.
 */
export function gcalAction(
  row: { status: string; ends_at: string; time_set_at?: string | null; google_event_id?: string | null },
  now = Date.now(),
): GcalAction {
  const ends = new Date(row.ends_at).getTime();
  if (row.status === "Scheduled") return ends < now - HISTORY_CUTOFF_MS ? "keep" : "write";
  if (row.status === "Completed") {
    const setAt = row.time_set_at ? new Date(row.time_set_at).getTime() : NaN;
    const addedLate = !row.google_event_id && setAt > now - HISTORY_CUTOFF_MS && ends > now - LATE_ADD_MAX_MS;
    return addedLate ? "write" : "keep";
  }
  if ((row.status === "Cancelled" || row.status === "Rescheduled" || row.status === "Missed") && ends > now && row.google_event_id) {
    return "remove";
  }
  return "keep";
}

export function appOrigin(): string {
  return (process.env.PUBLIC_APP_URL || process.env.SITE_URL || "https://jfeffect.com").replace(/\/$/, "");
}

async function gapi(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown) {
  const res = await fetch(`${GATEWAY_BASE}${path}`, {
    method,
    headers: gatewayHeaders(body ? { "Content-Type": "application/json" } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  const data: any = res.status === 204 ? {} : await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

type OwnGoogleRoute = { coachId: string; calendarId: string; token: string };

/** The Calendar API with a host's own token (their own Google), never the workspace connector. */
async function ownApiCall(token: string, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown) {
  const { ownApi } = await import("@/lib/coaching-sessions/calendar.ops.server");
  return ownApi(token, method, path, body);
}

type GoogleCall = (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown) => ReturnType<typeof gapi>;

/** The Calendar API through one coach's own Google. */
function ownCall(own: OwnGoogleRoute): GoogleCall {
  return (method, path, body) => ownApiCall(own.token, method, path, body);
}

/**
 * Coaches' own Google (their tokens), read once per coach per run. `forHost`:
 * where a host's new call goes (null for an owner, whose calls go through the
 * workspace, or a coach who never connected). `holding`: the coach's own
 * Google an event already lives in, whoever they are now (an owner's own event
 * included), null only when it isn't connected any more. Both throw when the
 * connection couldn't be read or the token won't refresh.
 */
function ownGoogleReader(admin: Admin, owners: Set<string>) {
  const cache = new Map<string, Promise<OwnGoogleRoute | null>>();
  const read = (key: string, coachId: string, notOwn: Set<string>) => {
    if (!cache.has(key))
      cache.set(
        key,
        import("@/lib/coaching-sessions/calendar.ops.server").then((m) => m.ownGoogleFor(admin, coachId, notOwn)),
      );
    return cache.get(key)!;
  };
  return {
    forHost: (hostId: string | null) => (hostId ? read(`host:${hostId}`, hostId, owners) : Promise.resolve(null)),
    holding: (coachId: string) => read(`held:${coachId}`, coachId, new Set<string>()),
  };
}

function eventPath(calendarId: string, eventId?: string) {
  const base = `/calendars/${encodeURIComponent(calendarId)}/events`;
  // sendUpdates=none: the app never adds guests, and nobody is ever emailed by Google
  // (an event the coach made in Google keeps its own guests and their invitations).
  return eventId ? `${base}/${encodeURIComponent(eventId)}?sendUpdates=none` : `${base}?sendUpdates=none`;
}

type SessionRow = {
  id: string;
  client_id: string;
  title: string | null;
  session_type: string | null;
  starts_at: string;
  ends_at: string;
  timezone: string | null;
  location: string | null;
  notes: string | null;
  status: string;
  updated_at: string;
  google_event_id: string | null;
  google_calendar_id: string | null;
  gcal_attempts: number | null;
  wants_meet?: boolean | null;
  meet_link?: string | null;
  time_set_at?: string | null;
  host_coach_id?: string | null;
  meeting_method?: string | null;
  booked_via?: string | null;
  /** The Google account its event lives in (see `parseGcalAccount`); absent until the column exists. */
  gcal_account?: string | null;
};

// Unique per attempt: Google ignores a repeated requestId, so a restored
// session would otherwise come back without a new Meet.
const MEET_REQUEST = (sessionId: string) => ({
  createRequest: {
    requestId: `pt-${sessionId}-${Date.now().toString(36)}`,
    conferenceSolutionKey: { type: "hangoutsMeet" },
  },
});

function meetLinkOf(event: any): string | null {
  return event?.hangoutLink || event?.conferenceData?.entryPoints?.find((e: any) => e.entryPointType === "video")?.uri || null;
}

export function sessionEventBody(s: SessionRow, clientName: string | null) {
  const tz = s.timezone || DEFAULT_TZ;
  const title = s.title || s.session_type || "PT Session";
  return {
    summary: clientName ? `${clientName} · ${title}` : title,
    location: s.location || undefined,
    description: [
      s.session_type && s.session_type !== title ? s.session_type : null,
      s.notes || null,
      `Open in JF Effect: ${appOrigin()}/admin/clients/${s.client_id}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    start: { dateTime: s.starts_at, timeZone: tz },
    end: { dateTime: s.ends_at, timeZone: tz },
    transparency: "opaque",
    // A booked session is on the calendar: an event deleted in Google (a cancelled
    // instance of a repeating one still answers an update with 200) comes back
    // instead of the update "succeeding" on something nobody can see.
    status: "confirmed",
    extendedProperties: { private: { [GCAL_PT_SESSION_KEY]: s.id } },
  };
}

/**
 * The calendar the app writes sessions to: the booking's host's pick (an admin
 * can book a call another coach hosts, pt_sessions.host_coach_id), else the
 * client's coach's, else the owner's workspace pick. Only picks made in the
 * workspace account (the owner's own Google) count: a coach who signed in with
 * their own Google keeps their own calendar, reached with their own token
 * (`owners` / `ownHosts`, `syncRoute`), never by its id in the owner's account.
 */
async function makeCalendarResolver(admin: Admin) {
  const [{ data: conns, error: connsError }, ownersRead] = await Promise.all([
    admin
      .from("google_calendar_connections")
      .select("coach_id, selected_calendar_id, refresh_token, updated_at")
      .order("updated_at", { ascending: false }),
    import("@/lib/coaching-sessions/calendar.ops.server")
      .then((m) => m.ownerCoachIds(admin))
      .then((ids) => ({ ok: true as const, ids }))
      .catch((e: unknown) => {
        console.warn("[gcal] the business owner couldn't be read", e);
        return { ok: false as const, ids: new Set<string>() };
      }),
  ]);
  if (connsError) console.warn("[gcal] the Google connections couldn't be read", connsError.message);
  const owners = ownersRead.ids;
  // Whose Google a booking goes to, and which calendar a new event goes in,
  // rest on both reads. One that failed is never read as "no owner" or "nobody
  // connected": the rows that depend on it wait for the next run (`readOk`).
  const readOk = ownersRead.ok && !connsError;
  const rows = (conns ?? []) as any[];
  // Who the owner is unknown (no business_owners row): every pick reads as before.
  const known = owners.size > 0;
  const workspace = rows.filter((c) => !known || owners.has(c.coach_id) || !c.refresh_token);
  const byCoach = new Map<string, string>();
  for (const c of workspace) if (c.selected_calendar_id && !byCoach.has(c.coach_id)) byCoach.set(c.coach_id, c.selected_calendar_id);
  const fallback =
    workspace.find((c) => owners.has(c.coach_id) && c.selected_calendar_id)?.selected_calendar_id ??
    workspace.find((c) => c.selected_calendar_id)?.selected_calendar_id ??
    "primary";
  const ownHosts = new Set<string>(known ? rows.filter((c) => !owners.has(c.coach_id) && c.refresh_token).map((c) => c.coach_id) : []);
  const resolve = (coachId: string | null | undefined) => (coachId && byCoach.get(coachId)) || fallback;
  return Object.assign(resolve, { owners, ownHosts, known, readOk });
}

/**
 * Which Google account holds a booking's event (pt_sessions.gcal_account):
 * the workspace connector (the owner's account) or a coach's own Google
 * (`own:<coaches.id>`). NULL is the workspace: every event made before the
 * column was. An event is always changed and removed through the account it
 * was made in, whatever the host's Google is today; anything unreadable is
 * null, never a guess.
 */
export type GcalAccount = { kind: "workspace" } | { kind: "own"; coachId: string };

export function parseGcalAccount(value: string | null | undefined): GcalAccount | null {
  if (value == null || value === "workspace") return { kind: "workspace" };
  const own = /^own:([0-9a-f-]{36})$/.exec(value);
  return own ? { kind: "own", coachId: own[1] } : null;
}

export function gcalAccountValue(account: GcalAccount): string {
  return account.kind === "own" ? `own:${account.coachId}` : "workspace";
}

/** A call booked from Calls & Meetings, whose account follows its host (`syncRoute`). */
export function routedByHost(row: { host_coach_id?: string | null; meeting_method?: string | null; booked_via?: string | null }): boolean {
  return !!row.host_coach_id && !!row.meeting_method && row.booked_via !== "google_calendar";
}

const HELD_OWN_GONE =
  "This call's event is in the host's own Google, which isn't connected any more. Connect it again so the event can be changed there.";

/**
 * Which account a booking's new event is made in (an event already made stays
 * in the account that holds it, `gcal_account`). A call booked from Calls &
 * Meetings (it has a meeting method) hosted by a coach with their own Google
 * goes through that coach's own Google; a Meet for a coach with neither the
 * workspace (the owner) nor their own is refused, never made in the owner's
 * account; everything else, every booking from before methods were stored and
 * every event brought in from the workspace calendar, goes through the
 * workspace as it always has.
 */
export function syncRoute(
  row: { host_coach_id?: string | null; meeting_method?: string | null; booked_via?: string | null },
  hosts: { owners: Set<string>; ownHosts: Set<string>; known: boolean },
): "workspace" | "own" | "refuse_meet" {
  const host = row.host_coach_id ?? null;
  if (!host || !routedByHost(row) || !hosts.known) return "workspace";
  if (hosts.owners.has(host)) return "workspace";
  if (hosts.ownHosts.has(host)) return "own";
  return row.meeting_method === "meet" ? "refuse_meet" : "workspace";
}

/** Google's "slow down" (403 rateLimitExceeded / 429): a wait, not a failure. */
export function isRateLimit(e: unknown): boolean {
  return /rate ?limit|quota exceeded|too many requests/i.test(String((e as any)?.message ?? e));
}

async function runPool<T>(items: T[], size: number, fn: (item: T) => Promise<void>) {
  let i = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

export type GcalSyncResult = {
  skipped?: string;
  claimed: number;
  created: number;
  updated: number;
  removed: number;
  failed: number;
  /** Events that had the coach's own calendar as a guest (a second copy in their Google), taken off. */
  guestsDropped?: number;
};

export async function syncPtSessionsToGoogle(admin: Admin, limit = 12): Promise<GcalSyncResult> {
  const result: GcalSyncResult = { claimed: 0, created: 0, updated: 0, removed: 0, failed: 0 };
  if (!workspaceCalendarConfigured()) return { ...result, skipped: "google_not_configured" };

  const { data: claimed, error } = await (admin as any).rpc("pt_gcal_claim", { _limit: limit });
  if (error) throw new Error(`pt_gcal_claim: ${error.message}`);
  const rows = (claimed ?? []) as SessionRow[];
  result.claimed = rows.length;

  if (rows.length) {
    const resolveCalendar = await makeCalendarResolver(admin);
    // A coach's own Google (their token), read once per coach per run, only when a booking needs it.
    const ownGoogle = ownGoogleReader(admin, resolveCalendar.owners);
    const clientIds = Array.from(new Set(rows.map((r) => r.client_id)));
    const { data: clients } = await admin
      .from("clients")
      .select("id, full_name, assigned_coach_id")
      .in("id", clientIds);
    const clientById = new Map(((clients ?? []) as any[]).map((c) => [c.id, c]));
    // The coach's calendars (which they can write to, which are their own), read once per run and only if needed.
    let calendarsRead: Promise<CoachCalendars> | null = null;
    const calendars = () =>
      (calendarsRead ??= loadCoachCalendars(admin).catch(() => ({ writable: new Set<string>(), own: new Set<string>() })));
    // Repeating events whose guest list held the coach's own calendar: the series is checked once, after the run.
    const series = new Map<string, { calendarId: string; masterId: string }>();

    // A few at a time: fast enough for a bulk booking, gentle on the request time limit.
    // Google's per-minute write limit: once it says so, the rest of this run waits
    // for the next one (released, not counted as a failed try).
    let rateLimited = false;
    // Two at a time: a repeating series takes its updates one instance at a time,
    // and four in parallel (with the organizer lookups) tripped the limit.
    await runPool(rows, 2, async (row) => {
      let eventId = row.google_event_id;
      let calendarId = row.google_calendar_id;
      let meetLink: string | null = row.meet_link ?? null;
      // The account the event (eventId) lives in, kept on the row once the column exists.
      const tracksAccount = Object.prototype.hasOwnProperty.call(row, "gcal_account");
      let account: string | null = row.gcal_account ?? null;
      let api: GoogleCall = gapi;
      if (rateLimited) {
        await admin.from("pt_sessions").update({ gcal_claimed_at: null } as any).eq("id", row.id);
        return;
      }
      // Who the owner is, or who connected their own Google, couldn't be read: a call that goes
      // through its host's Google, or a new event's calendar, would be guessed (and land in the
      // owner's account). It waits for the next run, released and not counted as a failed try.
      if (!resolveCalendar.readOk && (routedByHost(row) || !calendarId)) {
        await admin.from("pt_sessions").update({ gcal_claimed_at: null } as any).eq("id", row.id);
        return;
      }
      try {
        const client = clientById.get(row.client_id);
        const action = gcalAction(row);
        // Where a new event goes: the workspace (the owner's), or the host's own Google.
        const route = syncRoute(row, resolveCalendar);
        // An event already made is changed and removed only in the account that holds it,
        // whatever the host's Google is today: never written through another account.
        let own: OwnGoogleRoute | null = null;
        if (eventId && action !== "keep") {
          const held = parseGcalAccount(row.gcal_account);
          if (!held) throw new Error(`This booking names a Google account the app doesn't know (${row.gcal_account}).`);
          if (held.kind === "own") {
            own = await ownGoogle.holding(held.coachId);
            if (!own) throw new Error(HELD_OWN_GONE);
            api = ownCall(own);
          }
        }
        // A Meet for a host with neither the workspace nor their own Google: nothing for it
        // is ever written through the workspace (a new event, or one the workspace holds).
        if (route === "refuse_meet" && action === "write" && !own)
          throw new Error("The host hasn't connected their own Google, so this call's Meet can't be made.");
        if (action === "write") {
          let target: string = calendarId || (own ? own.calendarId : resolveCalendar(row.host_coach_id ?? client?.assigned_coach_id));
          const body = sessionEventBody(row, client?.full_name ?? null);
          let patch: Record<string, unknown> = body;
          if (eventId && !own) {
            // Write to the event itself, never an invitation copy of it: Google carries
            // the event's changes to every copy.
            const cals = await calendars();
            const home = await eventHome(target, eventId, cals.writable);
            if (home) {
              target = home.calendarId;
              // The coach's own calendar as a guest is a second copy of the session in their
              // Google (Nicolas's series): off the guest list in the same write. Clients stay.
              const drop = await ownGuestDrop(admin, home, cals.own, { sessionId: row.id, sessionCalendar: row.google_calendar_id });
              if (drop) {
                patch = { ...body, attendees: drop.attendees };
                const masterId = home.event.recurringEventId;
                if (masterId) series.set(`${target}|${masterId}`, { calendarId: target, masterId });
              }
            }
          }
          calendarId = target;
          if (eventId) {
            const r = await api("PATCH", eventPath(target, eventId), patch);
            if (r.ok && patch !== body) result.guestsDropped = (result.guestsDropped ?? 0) + 1;
            if (r.ok) result.updated++;
            else if (r.status === 404 || r.status === 410) {
              // Removed in Google (in the account that held it): recreate (with a fresh Meet;
              // the old one went with it), where the host's new events go now.
              eventId = null;
              meetLink = null;
              account = null;
            }
            else throw new Error(r.data?.error?.message || `Google update failed (${r.status})`);
          }
          if (!eventId) {
            // A new event is made where the booking's host meets now (`syncRoute`).
            if (route === "refuse_meet")
              throw new Error("The host hasn't connected their own Google, so this call's Meet can't be made.");
            const fresh = route === "own" ? await ownGoogle.forHost(row.host_coach_id ?? null) : null;
            if (route === "own" && !fresh) throw new Error("The host's own Google isn't connected any more.");
            // The calendar an event that was just found gone lived on is kept only in the same
            // account (a calendar id means nothing in another account).
            if (own?.coachId !== fresh?.coachId)
              target = fresh ? fresh.calendarId : resolveCalendar(row.host_coach_id ?? client?.assigned_coach_id);
            own = fresh;
            api = fresh ? ownCall(fresh) : gapi;
            // Video-call sessions get a Meet link made with the event. If the
            // calendar won't add one, the session still goes in without it.
            let r = row.wants_meet && !meetLink
              ? await api("POST", `${eventPath(target)}&conferenceDataVersion=1`, { ...body, conferenceData: MEET_REQUEST(row.id) })
              : null;
            // Only a clear "no" (4xx) falls back to a plain event. A 5xx may have
            // created the event anyway, so that retries later instead of doubling it.
            if (r && !r.ok && r.status >= 500) throw new Error(r.data?.error?.message || `Google create failed (${r.status})`);
            if (!r?.ok || !r.data?.id) r = await api("POST", eventPath(target), body);
            if (!r.ok || !r.data?.id) throw new Error(r.data?.error?.message || `Google create failed (${r.status})`);
            eventId = r.data.id as string;
            calendarId = target;
            account = gcalAccountValue(fresh ? { kind: "own", coachId: fresh.coachId } : { kind: "workspace" });
            meetLink = meetLink || meetLinkOf(r.data);
            result.created++;
          }
        } else if (action === "remove" && eventId && own) {
          // The host's own Google: the event goes from their calendar.
          const r = await api("DELETE", eventPath(calendarId || own.calendarId, eventId));
          if (!r.ok && r.status !== 404 && r.status !== 410) {
            throw new Error(r.data?.error?.message || `Google delete failed (${r.status})`);
          }
          eventId = null;
          meetLink = null;
          account = null;
          result.removed++;
        } else if (action === "remove" && eventId) {
          // Off the calendar before it's over: a cancel or late cancel frees the slot. A session
          // banked or changed after it ended stays in Google as history (it's the coach's own record).
          // The event itself goes (its invitations with it), never only an invitation copy of it.
          const linked = calendarId || resolveCalendar(row.host_coach_id ?? client?.assigned_coach_id);
          const home = await eventHome(linked, eventId, (await calendars()).writable);
          const r = await gapi("DELETE", eventPath(home?.calendarId ?? linked, eventId));
          if (!r.ok && r.status !== 404 && r.status !== 410) {
            throw new Error(r.data?.error?.message || `Google delete failed (${r.status})`);
          }
          eventId = null;
          meetLink = null; // the Meet went with the event; a restored session gets a new one
          account = null;
          result.removed++;
        }
        // Otherwise past sessions keep whatever is in Google as history.

        const now = new Date().toISOString();
        // The event, its calendar and the account it's in go together: no event, neither.
        const where = {
          google_event_id: eventId,
          google_calendar_id: eventId ? calendarId : null,
          ...(tracksAccount ? { gcal_account: eventId ? account : null } : {}),
        };
        const { data: done } = await admin
          .from("pt_sessions")
          .update({
            gcal_dirty: false,
            gcal_claimed_at: null,
            gcal_synced_at: now,
            gcal_error: null,
            gcal_attempts: 0,
            ...where,
            meet_link: meetLink,
          } as any)
          .eq("id", row.id)
          .eq("updated_at", row.updated_at)
          .select("id");
        if (!done?.length) {
          // Edited while we were syncing: keep the event link, stay dirty, next run catches up.
          const { data: still, error: stillError } = await admin
            .from("pt_sessions")
            .update({ ...where, gcal_claimed_at: null, meet_link: meetLink } as any)
            .eq("id", row.id)
            .select("id");
          if (!stillError && !still?.length && eventId && calendarId) {
            // Deleted while we were syncing: don't leave an orphan behind in Google.
            await api("DELETE", eventPath(calendarId, eventId));
          }
        }
      } catch (e: any) {
        result.failed++;
        const limited = isRateLimit(e);
        if (limited) rateLimited = true;
        await admin
          .from("pt_sessions")
          .update({
            gcal_error: String(e?.message ?? e).slice(0, 500),
            gcal_attempts: limited
              ? Number(row.gcal_attempts ?? 0)
              : Math.min(MAX_ATTEMPTS, Number(row.gcal_attempts ?? 0) + 1),
            gcal_claimed_at: null,
            // An event we just created must not be created again on retry.
            google_event_id: eventId,
            // One found gone in Google takes its calendar and account with it.
            google_calendar_id: eventId ? calendarId : row.google_event_id ? null : row.google_calendar_id,
            ...(tracksAccount ? { gcal_account: eventId ? account : null } : {}),
            meet_link: meetLink,
          } as any)
          .eq("id", row.id);
      }
    });

    // A repeating event the coach made in Google with themselves as a guest: take them off the
    // series too, so its other repeats stop showing twice. Only when every copy on their own
    // calendar says what the event says (gcal-own-guests.server.ts); never fails the sync.
    for (const { calendarId, masterId } of series.values()) {
      if (rateLimited) break;
      try {
        await dropOwnGuestsFromSeries(admin, calendarId, masterId, (await calendars()).own, { apply: true, instances: false });
      } catch {
        // The next write of one of its sessions tries again.
      }
    }
  }

  // Sessions deleted from the app: each event leaves the account that holds it.
  const { data: deletes } = await (admin as any).rpc("pt_gcal_pop_deletes", { _limit: limit });
  if (deletes?.length) {
    const resolveCalendar = await makeCalendarResolver(admin);
    const ownGoogle = ownGoogleReader(admin, resolveCalendar.owners);
    let writableIds: Promise<Set<string>> | null = null;
    const writable = () =>
      (writableIds ??= loadCoachCalendars(admin).then((c) => c.writable).catch(() => new Set<string>()));
    // Back on the queue for the next run; a try is counted, so it stops after MAX_ATTEMPTS.
    const putBack = async (d: any, why: unknown) => {
      await admin.from("pt_session_gcal_deletes" as any).insert({
        google_event_id: d.google_event_id,
        google_calendar_id: d.google_calendar_id,
        ...(Object.prototype.hasOwnProperty.call(d, "gcal_account") ? { gcal_account: d.gcal_account ?? null } : {}),
        attempts: Number(d.attempts ?? 0) + 1,
        last_error: String((why as any)?.message ?? why).slice(0, 500),
      });
    };
    for (const d of deletes as any[]) {
      try {
        const held = parseGcalAccount(d.gcal_account);
        if (!held) {
          console.warn("[gcal] a deleted booking names a Google account the app doesn't know; its event is left", d.gcal_account, d.google_event_id);
          result.failed++;
          continue;
        }
        if (held.kind === "own") {
          // The coach's own Google (whoever they are now), with their own token.
          const own = await ownGoogle.holding(held.coachId);
          if (!own) {
            // Their Google isn't connected any more: the app can't reach the event, and
            // retrying won't change that. Said once in the log, never tried again.
            console.warn("[gcal] a deleted call's event is in a coach's own Google that isn't connected any more; left there", held.coachId, d.google_event_id);
            result.failed++;
            continue;
          }
          const r = await ownApiCall(own.token, "DELETE", eventPath(d.google_calendar_id || own.calendarId, d.google_event_id));
          if (r.ok || r.status === 404 || r.status === 410) result.removed++;
          else {
            result.failed++;
            await putBack(d, r.data?.error?.message ?? r.status);
          }
          continue;
        }
        if (!d.google_calendar_id && !resolveCalendar.readOk) {
          // No calendar on file and the workspace picks couldn't be read: no guessing where it is.
          result.failed++;
          await putBack(d, "The calendar couldn't be worked out just now.");
          continue;
        }
        const linked = d.google_calendar_id || resolveCalendar(null);
        const home = await eventHome(linked, d.google_event_id, await writable());
        const r = await gapi("DELETE", eventPath(home?.calendarId ?? linked, d.google_event_id));
        if (r.ok || r.status === 404 || r.status === 410) {
          result.removed++;
        } else {
          result.failed++;
          await putBack(d, r.data?.error?.message ?? r.status);
        }
      } catch (e) {
        // A token that won't refresh, a read or a request that failed: tried again next run.
        result.failed++;
        await putBack(d, e);
      }
    }
  }
  return result;
}

/**
 * Google events that block time in [timeMin, timeMax], for double-booking
 * checks. `checked` is false when Google couldn't be read, so the UI can say so
 * instead of implying the slot is free.
 */
export async function listGoogleBusy(
  coachId: string | null,
  timeMinISO: string,
  timeMaxISO: string,
): Promise<{ checked: boolean; items: BusyItem[] }> {
  if (!workspaceCalendarConfigured()) return { checked: false, items: [] };
  try {
    const events = await gcalListEvents(coachId, timeMinISO, timeMaxISO, undefined, { strict: true });
    const items: BusyItem[] = events
      .filter((e) => googleEventBlocksTime(e.raw))
      .map((e) => ({
        source: "google" as const,
        id: e.id,
        title: e.summary || "Busy",
        start: new Date(e.start).getTime(),
        end: new Date(e.end).getTime(),
      }));
    return { checked: true, items };
  } catch {
    return { checked: false, items: [] };
  }
}
