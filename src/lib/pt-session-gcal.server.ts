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
  const [{ data: conns }, owners] = await Promise.all([
    admin
      .from("google_calendar_connections")
      .select("coach_id, selected_calendar_id, refresh_token, updated_at")
      .order("updated_at", { ascending: false }),
    import("@/lib/coaching-sessions/calendar.ops.server")
      .then((m) => m.ownerCoachIds(admin))
      .catch(() => new Set<string>()),
  ]);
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
  return Object.assign(resolve, { owners, ownHosts, known });
}

/**
 * Which account one booking's event lives in. A call booked from Calls &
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
  if (!host || !row.meeting_method || !hosts.known || row.booked_via === "google_calendar") return "workspace";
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
    // A host's own Google (their token), read once per host per run, only when a booking needs it.
    const ownByHost = new Map<string, Promise<OwnGoogleRoute | null>>();
    const ownGoogle = (hostId: string | null) => {
      if (!hostId) return Promise.resolve(null);
      if (!ownByHost.has(hostId))
        ownByHost.set(
          hostId,
          import("@/lib/coaching-sessions/calendar.ops.server").then((m) => m.ownGoogleFor(admin, hostId, resolveCalendar.owners)),
        );
      return ownByHost.get(hostId)!;
    };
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
      if (rateLimited) {
        await admin.from("pt_sessions").update({ gcal_claimed_at: null } as any).eq("id", row.id);
        return;
      }
      try {
        const client = clientById.get(row.client_id);
        const action = gcalAction(row);
        // The account its event lives in: the workspace (the owner's), or the host's own Google.
        const route = syncRoute(row, resolveCalendar);
        if (route === "refuse_meet" && action === "write" && !eventId)
          throw new Error("The host hasn't connected their own Google, so this call's Meet can't be made.");
        const own = route === "own" ? await ownGoogle(row.host_coach_id ?? null) : null;
        if (route === "own" && !own) throw new Error("The host's own Google isn't connected any more.");
        const api = own
          ? (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, b?: unknown) => ownApiCall(own.token, method, path, b)
          : gapi;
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
              // Removed in Google: recreate (with a fresh Meet; the old one went with it).
              eventId = null;
              meetLink = null;
            }
            else throw new Error(r.data?.error?.message || `Google update failed (${r.status})`);
          }
          if (!eventId) {
            // Video-call sessions get a Meet link made with the event. If the
            // calendar won't add one, the session still goes in without it.
            let r = row.wants_meet && !meetLink && route !== "refuse_meet"
              ? await api("POST", `${eventPath(target)}&conferenceDataVersion=1`, { ...body, conferenceData: MEET_REQUEST(row.id) })
              : null;
            // Only a clear "no" (4xx) falls back to a plain event. A 5xx may have
            // created the event anyway, so that retries later instead of doubling it.
            if (r && !r.ok && r.status >= 500) throw new Error(r.data?.error?.message || `Google create failed (${r.status})`);
            if (!r?.ok || !r.data?.id) r = await api("POST", eventPath(target), body);
            if (!r.ok || !r.data?.id) throw new Error(r.data?.error?.message || `Google create failed (${r.status})`);
            eventId = r.data.id as string;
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
          result.removed++;
        }
        // Otherwise past sessions keep whatever is in Google as history.

        const now = new Date().toISOString();
        const { data: done } = await admin
          .from("pt_sessions")
          .update({
            gcal_dirty: false,
            gcal_claimed_at: null,
            gcal_synced_at: now,
            gcal_error: null,
            gcal_attempts: 0,
            google_event_id: eventId,
            google_calendar_id: eventId ? calendarId : null,
            meet_link: meetLink,
          } as any)
          .eq("id", row.id)
          .eq("updated_at", row.updated_at)
          .select("id");
        if (!done?.length) {
          // Edited while we were syncing: keep the event link, stay dirty, next run catches up.
          const { data: still } = await admin
            .from("pt_sessions")
            .update({ google_event_id: eventId, google_calendar_id: eventId ? calendarId : null, gcal_claimed_at: null, meet_link: meetLink } as any)
            .eq("id", row.id)
            .select("id");
          if (!still?.length && eventId && calendarId) {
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
            google_calendar_id: eventId ? calendarId : row.google_calendar_id,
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

  // Sessions deleted from the app.
  const { data: deletes } = await (admin as any).rpc("pt_gcal_pop_deletes", { _limit: limit });
  if (deletes?.length) {
    const resolveCalendar = await makeCalendarResolver(admin);
    let writableIds: Promise<Set<string>> | null = null;
    const writable = () =>
      (writableIds ??= loadCoachCalendars(admin).then((c) => c.writable).catch(() => new Set<string>()));
    for (const d of deletes as any[]) {
      const linked = d.google_calendar_id || resolveCalendar(null);
      const home = await eventHome(linked, d.google_event_id, await writable());
      const r = await gapi("DELETE", eventPath(home?.calendarId ?? linked, d.google_event_id));
      if (r.ok || r.status === 404 || r.status === 410) {
        result.removed++;
      } else {
        result.failed++;
        await admin.from("pt_session_gcal_deletes" as any).insert({
          google_event_id: d.google_event_id,
          google_calendar_id: d.google_calendar_id,
          attempts: Number(d.attempts ?? 0) + 1,
          last_error: String(r.data?.error?.message ?? r.status).slice(0, 500),
        });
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
