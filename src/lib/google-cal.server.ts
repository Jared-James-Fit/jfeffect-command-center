// Server-only helpers for per-coach Google Calendar OAuth + Calendar API.
// Do not import this from client code.

import { createHmac, timingSafeEqual } from "crypto";
import { appSessionIdOf, mergeGoogleCalendarLists, type GoogleEventLike } from "@/lib/session-conflicts";
import { linkSigningKey } from "@/lib/link-signing-key.server";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_API_BASE = "https://www.googleapis.com/calendar/v3";
/** Lovable's Google Calendar connector: only used until the owner signs in to Google from the app. */
export const GATEWAY_BASE = "https://connector-gateway.lovable.dev/google_calendar/calendar/v3";
/** The scope that lets the app read the calendar list and free/busy as well as write events. */
export const FULL_CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar";

export function gatewayHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const lov = process.env.LOVABLE_API_KEY;
  const key = process.env.GOOGLE_CALENDAR_API_KEY;
  if (!lov || !key) throw new Error("Google Calendar connector is not configured.");
  return {
    Authorization: `Bearer ${lov}`,
    "X-Connection-Api-Key": key,
    ...extra,
  };
}

/** The Lovable connector's keys are set (the fallback path). */
export function connectorConfigured(): boolean {
  return !!(process.env.LOVABLE_API_KEY && process.env.GOOGLE_CALENDAR_API_KEY);
}

/* ───────────────────────── The workspace Google: the owner's sign-in, else the connector ───────────────────────── */

/**
 * How a call reaches the workspace Google Calendar (the business owner's
 * account). `base` + the usual Calendar API path; `headers` carry the auth.
 */
export type CalendarAccess = {
  base: string;
  headers: (extra?: Record<string, string>) => Record<string, string>;
  /** oauth: the owner's (or an admin's) own Google sign-in; connector: Lovable's connector */
  via: "oauth" | "connector";
  /** the calendar the app writes to for the coach asked about ("primary" when none) */
  calendarId: string;
  /** whose connection row holds the token (oauth only) */
  accountCoachId: string | null;
};

type WorkspaceCredential = { via: "oauth"; token: string; accountCoachId: string; expiresAt: number } | { via: "connector" };

type TokenRow = {
  coach_id: string;
  user_id?: string | null;
  access_token?: string | null;
  refresh_token?: string | null;
  token_expires_at?: string | null;
  scopes?: string | null;
};

/** A stored access token good for at least another minute. */
export function storedTokenFresh(row: { access_token?: string | null; token_expires_at?: string | null }, now = Date.now()): boolean {
  return !!(row.access_token && row.token_expires_at && Date.parse(row.token_expires_at) > now + 60_000);
}

/** The sign-in granted the full calendar scope (an unknown scope list is taken as granted: the connect flow asks for it). */
export function hasFullCalendarScope(scopes: string | null | undefined): boolean {
  if (!scopes) return true;
  return scopes.split(/\s+/).includes(FULL_CALENDAR_SCOPE);
}

/**
 * A new access token from a connection's refresh token, kept on its row
 * (with the error instead when Google refuses, then thrown).
 */
export async function refreshConnectionToken(sb: any, coachId: string, refreshToken: string): Promise<{ token: string; expiresAt: number }> {
  try {
    const t = await refreshAccessToken(refreshToken);
    const expiresAt = Date.now() + (t.expires_in - 30) * 1000;
    await sb
      .from("google_calendar_connections")
      .update({ access_token: t.access_token, token_expires_at: new Date(expiresAt).toISOString(), last_error: null })
      .eq("coach_id", coachId);
    return { token: t.access_token, expiresAt };
  } catch (e: any) {
    const msg = String(e?.message ?? e).slice(0, 300);
    await sb.from("google_calendar_connections").update({ last_error: msg }).eq("coach_id", coachId);
    throw e;
  }
}

/**
 * The connection whose token is the workspace Google: the business owner's
 * sign-in (an admin's only when no owner is on file at all); never another
 * coach's, whose own Google is theirs (calendar.ops.server.ts `ownGoogleFor`).
 * It needs a refresh token and the full calendar scope. Null when there's
 * none; throws when a read fails.
 */
export async function workspaceTokenRow(sb: any): Promise<TokenRow | null> {
  const { data, error } = await sb
    .from("google_calendar_connections")
    .select("coach_id, user_id, access_token, refresh_token, token_expires_at, scopes");
  if (error) throw new Error(`Couldn't read the Google connections: ${error.message}`);
  const rows = ((data ?? []) as TokenRow[])
    .filter((r) => !!r.refresh_token && hasFullCalendarScope(r.scopes))
    .sort((a, b) => String(a.coach_id).localeCompare(String(b.coach_id)));
  if (!rows.length) return null;

  const { data: owners, error: ownersError } = await sb.from("business_owners").select("user_id");
  if (ownersError) throw new Error(`Couldn't read the business owner: ${ownersError.message}`);
  const ownerUsers = new Set(((owners ?? []) as any[]).map((o) => o.user_id).filter(Boolean));
  if (ownerUsers.size) {
    const { data: coaches, error: coachError } = await sb.from("coaches").select("id").in("user_id", [...ownerUsers]);
    if (coachError) throw new Error(`Couldn't read the business owner's coach record: ${coachError.message}`);
    const ownerCoaches = new Set(((coaches ?? []) as any[]).map((c) => c.id));
    // an owner on file: the workspace is their account, so only their own sign-in stands in for it
    return rows.find((r) => ownerCoaches.has(r.coach_id) || (!!r.user_id && ownerUsers.has(r.user_id))) ?? null;
  }

  const users = [...new Set(rows.map((r) => r.user_id).filter(Boolean))] as string[];
  if (!users.length) return null;
  const { data: admins, error: rolesError } = await sb.from("user_roles").select("user_id, role").eq("role", "admin").in("user_id", users);
  if (rolesError) throw new Error(`Couldn't read who the admin is: ${rolesError.message}`);
  const adminUsers = new Set(((admins ?? []) as any[]).map((r) => r.user_id));
  return rows.find((r) => r.user_id && adminUsers.has(r.user_id)) ?? null;
}

async function resolveWorkspaceCredential(): Promise<WorkspaceCredential | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const sb = supabaseAdmin as any;
  let row: TokenRow | null;
  try {
    row = await workspaceTokenRow(sb);
  } catch (e) {
    if (!connectorConfigured()) throw e;
    console.warn("[google-cal] connection read failed, using the connector", e);
    return { via: "connector" };
  }
  if (row?.refresh_token) {
    if (storedTokenFresh(row)) return { via: "oauth", token: row.access_token!, accountCoachId: row.coach_id, expiresAt: Date.parse(row.token_expires_at!) };
    try {
      const t = await refreshConnectionToken(sb, row.coach_id, row.refresh_token);
      return { via: "oauth", token: t.token, accountCoachId: row.coach_id, expiresAt: t.expiresAt };
    } catch (e) {
      if (!connectorConfigured()) throw new Error("The owner's Google sign-in needs connecting again before calendar calls can reach it.");
      console.warn("[google-cal] the owner's Google token won't refresh, using the connector", e);
      return { via: "connector" };
    }
  }
  return connectorConfigured() ? { via: "connector" } : null;
}

/** Resolved once a minute at most per isolate (a token is reused until a minute before it ends). */
const CREDENTIAL_TTL_MS = 60_000;
let credentialCache: { value: Promise<WorkspaceCredential | null>; until: number } | null = null;

/** Forget the resolved workspace credential (after a new sign-in, and in tests). */
export function resetCalendarAccessCache() {
  credentialCache = null;
}

async function workspaceCredential(): Promise<WorkspaceCredential | null> {
  const now = Date.now();
  if (credentialCache && credentialCache.until > now) return credentialCache.value;
  const value = resolveWorkspaceCredential();
  const entry = { value, until: now + CREDENTIAL_TTL_MS };
  credentialCache = entry;
  try {
    const cred = await value;
    if (cred?.via === "oauth") entry.until = Math.min(entry.until, cred.expiresAt - 60_000);
    return cred;
  } catch (e) {
    if (credentialCache === entry) credentialCache = null;
    throw e;
  }
}

/**
 * How to reach the workspace Google Calendar for `coachId` (whose selected
 * calendar is `calendarId`): the owner's own Google sign-in (a token on their
 * google_calendar_connections row) when there is one, else Lovable's connector,
 * else null. Throws only when the connection can't be read or its token won't
 * refresh and there's no connector to fall back on.
 */
export async function calendarAccess(coachId?: string | null): Promise<CalendarAccess | null> {
  const cred = await workspaceCredential();
  if (!cred) return null;
  const calendarId = await selectedCalendarIdForCoach(coachId ?? null);
  if (cred.via === "oauth") {
    const token = cred.token;
    return {
      base: GOOGLE_API_BASE,
      headers: (extra = {}) => ({ Authorization: `Bearer ${token}`, ...extra }),
      via: "oauth",
      calendarId,
      accountCoachId: cred.accountCoachId,
    };
  }
  return { base: GATEWAY_BASE, headers: (extra = {}) => gatewayHeaders(extra), via: "connector", calendarId, accountCoachId: null };
}

/** `calendarAccess`, or the "not connected" error. */
export async function requireCalendarAccess(coachId?: string | null): Promise<CalendarAccess> {
  const access = await calendarAccess(coachId);
  if (!access) throw new Error("Google Calendar isn't connected.");
  return access;
}

/**
 * The workspace Google Calendar can be reached: the owner signed in to Google
 * from the app, or the Lovable connector is set up. Never throws (a connection
 * that couldn't be read is "not ready" unless the connector is there).
 */
export async function workspaceCalendarConfigured(): Promise<boolean> {
  if (connectorConfigured()) return true;
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return !!(await workspaceTokenRow(supabaseAdmin as any));
  } catch (e) {
    console.warn("[google-cal] couldn't read the Google connections", e);
    return false;
  }
}

/** One Calendar API call to the workspace Google: `{ ok, status, data }` like the sync's own helpers. */
export async function workspaceApi(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown) {
  const access = await requireCalendarAccess();
  const res = await fetch(`${access.base}${path}`, {
    method,
    headers: access.headers(body ? { "Content-Type": "application/json" } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  const data: any = res.status === 204 ? {} : await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function selectedCalendarIdForCoach(coachId: string | null): Promise<string> {
  if (!coachId) return "primary";
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: conn } = await supabaseAdmin
    .from("google_calendar_connections")
    .select("selected_calendar_id")
    .eq("coach_id", coachId)
    .maybeSingle();
  return (conn?.selected_calendar_id as string) || "primary";
}
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/userinfo.email",
  "openid",
];

function signingSecret(): string {
  const s = process.env.GOOGLE_OAUTH_STATE_SECRET;
  if (s && s.length >= 32) return s;
  // No dedicated secret: derive one from the service role key (server-only),
  // so connecting Google only needs the client id and secret.
  const service = linkSigningKey();
  if (service && service.length >= 32) return createHmac("sha256", service).update("jf-google-oauth-state").digest("base64url");
  throw new Error("GOOGLE_OAUTH_STATE_SECRET is not configured (must be at least 32 chars).");
}

export function signOAuthState(payload: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify({ ...payload, ts: Date.now() })).toString("base64url");
  const sig = createHmac("sha256", signingSecret()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyOAuthState(token: string): Record<string, any> | null {
  if (!token || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const expected = createHmac("sha256", signingSecret()).update(body).digest("base64url");
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  } catch { return null; }
  try {
    const json = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (typeof json.ts !== "number" || Date.now() - json.ts > 10 * 60 * 1000) return null;
    return json;
  } catch { return null; }
}

/**
 * The Google sign-in app's id and secret, trimmed: a space or line break
 * pasted into the Lovable secret makes Google answer "OAuth client was not
 * found" (invalid_client).
 */
export function googleClientCreds(): { clientId: string; clientSecret: string } {
  return {
    clientId: (process.env.GOOGLE_OAUTH_CLIENT_ID ?? "").trim(),
    clientSecret: (process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? "").trim(),
  };
}

export function buildOAuthRedirectUri(origin: string): string {
  return `${origin.replace(/\/$/, "")}/api/public/google/oauth/callback`;
}

export function buildAuthorizeUrl(origin: string, state: string): string {
  const params = new URLSearchParams({
    client_id: googleClientCreds().clientId,
    redirect_uri: buildOAuthRedirectUri(origin),
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

export async function exchangeCode(code: string, origin: string): Promise<{
  access_token: string; refresh_token?: string; expires_in: number; id_token?: string; scope?: string;
}> {
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: googleClientCreds().clientId,
      client_secret: googleClientCreds().clientSecret,
      redirect_uri: buildOAuthRedirectUri(origin),
      grant_type: "authorization_code",
    }).toString(),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Google token exchange failed: ${data.error_description || data.error || res.status}`);
  return data;
}

export async function refreshAccessToken(refreshToken: string): Promise<{ access_token: string; expires_in: number; scope?: string; }> {
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: googleClientCreds().clientId,
      client_secret: googleClientCreds().clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }).toString(),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Google token refresh failed: ${data.error_description || data.error || res.status}`);
  return data;
}

function decodeIdTokenEmail(idToken?: string): string | null {
  if (!idToken) return null;
  try {
    const payload = idToken.split(".")[1];
    const json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return json.email || null;
  } catch { return null; }
}

export { decodeIdTokenEmail };

export async function gcalListCalendars(_accessToken?: string) {
  const access = await requireCalendarAccess();
  const res = await fetch(`${access.base}/users/me/calendarList`, {
    headers: access.headers(),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Google API error ${res.status}`);
  return (data.items ?? []) as Array<{ id: string; summary: string; primary?: boolean; accessRole: string; backgroundColor?: string }>;
}

export async function gcalCreateEvent(
  coachId: string | null,
  payload: {
    summary: string;
    description?: string;
    startISO?: string;
    endISO?: string;
    startDate?: string;
    endDate?: string;
    timezone?: string;
    location?: string;
    attendees?: Array<{ email: string; displayName?: string }>;
    meet?: boolean;
    transparency?: "opaque" | "transparent";
  },
): Promise<{ id: string; htmlLink?: string; meetLink?: string } | null> {
  const access = await calendarAccess(coachId);
  if (!access) return null;
  const calendarId = access.calendarId;
  const body: any = {
    summary: payload.summary,
    description: payload.description,
    location: payload.location,
    start: payload.startISO
      ? { dateTime: payload.startISO, timeZone: payload.timezone }
      : { date: payload.startDate },
    end: payload.endISO
      ? { dateTime: payload.endISO, timeZone: payload.timezone }
      : { date: payload.endDate },
    attendees: payload.attendees,
    transparency: payload.transparency ?? "opaque",
  };
  if (payload.meet) {
    body.conferenceData = {
      createRequest: { requestId: `meet-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, conferenceSolutionKey: { type: "hangoutsMeet" } },
    };
  }
  const url = `${access.base}/calendars/${encodeURIComponent(calendarId)}/events?conferenceDataVersion=1&sendUpdates=all`;
  const res = await fetch(url, {
    method: "POST",
    headers: access.headers({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Google create event failed ${res.status}`);
  const meetLink: string | undefined =
    data.hangoutLink ||
    data.conferenceData?.entryPoints?.find((e: any) => e.entryPointType === "video")?.uri;
  return { id: data.id, htmlLink: data.htmlLink, meetLink };
}

function normalizeEventPatch(patch: Record<string, unknown>) {
  if (patch.startISO || patch.endISO || patch.startDate || patch.endDate) {
    const { startISO, endISO, startDate, endDate, timezone, ...rest } = patch as any;
    return {
      ...rest,
      start: startISO ? { dateTime: startISO, timeZone: timezone } : { date: startDate },
      end: endISO ? { dateTime: endISO, timeZone: timezone } : { date: endDate },
    };
  }
  return patch;
}

export async function gcalUpdateEvent(coachId: string | null, eventId: string, patch: Record<string, unknown>) {
  const access = await calendarAccess(coachId);
  if (!access) return null;
  const url = `${access.base}/calendars/${encodeURIComponent(access.calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=all`;
  const res = await fetch(url, {
    method: "PATCH",
    headers: access.headers({ "Content-Type": "application/json" }),
    body: JSON.stringify(normalizeEventPatch(patch)),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error?.message || `Google update failed ${res.status}`);
  }
  return await res.json();
}

export async function gcalDeleteEvent(coachId: string | null, eventId: string) {
  const access = await calendarAccess(coachId);
  if (!access) return null;
  const url = `${access.base}/calendars/${encodeURIComponent(access.calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=all`;
  const res = await fetch(url, { method: "DELETE", headers: access.headers() });
  if (!res.ok && res.status !== 410 && res.status !== 404) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error?.message || `Google delete failed ${res.status}`);
  }
  return true;
}

// Returns busy windows from Google for a coach across a range.
export async function gcalFreeBusy(coachId: string, timeMinISO: string, timeMaxISO: string): Promise<Array<{ start: string; end: string }>> {
  const access = await calendarAccess(coachId);
  if (!access) return [];
  const calendarId = access.calendarId;
  const res = await fetch(`${access.base}/freeBusy`, {
    method: "POST",
    headers: access.headers({ "Content-Type": "application/json" }),
    body: JSON.stringify({ timeMin: timeMinISO, timeMax: timeMaxISO, items: [{ id: calendarId }] }),
  });
  const data = await res.json();
  if (!res.ok) return [];
  const cal = data.calendars?.[calendarId];
  return cal?.busy ?? [];
}

/**
 * Calendars that make up the coach's real schedule: the one the app writes to
 * (selected in Google Calendar settings) plus their main calendar, where
 * personal and other appointments usually live.
 */
export async function scheduleCalendarIds(coachId: string | null): Promise<string[]> {
  const selected = await selectedCalendarIdForCoach(coachId);
  return Array.from(new Set([selected, "primary"]));
}

export type GcalListedEvent = {
  id: string;
  calendarId: string;
  summary: string;
  start: string;
  end: string;
  allDay: boolean;
  htmlLink?: string;
  location?: string;
  status?: string;
  hangoutLink?: string;
  transparency?: string | null;
  /** Set when this event is the Google copy of an app PT session. */
  appSessionId: string | null;
  /** Raw shape for the double-booking rules. */
  raw: GoogleEventLike;
};

/** A busy coach's main calendar easily passes 250 events in a few months. */
const EVENTS_PAGE_SIZE = 2500;
const MAX_EVENT_PAGES = 4;

/**
 * Raw events of one calendar in a range, following Google's pages
 * (ok=false when the first page can't be read; a later page failing keeps
 * what was already read).
 */
export async function listCalendarEvents(
  calendarId: string,
  timeMinISO: string,
  timeMaxISO: string,
  access?: CalendarAccess,
): Promise<{ ok: boolean; items: any[] }> {
  const via = access ?? (await requireCalendarAccess());
  const items: any[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_EVENT_PAGES; page++) {
    const params = new URLSearchParams({
      timeMin: timeMinISO,
      timeMax: timeMaxISO,
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: String(EVENTS_PAGE_SIZE),
    });
    if (pageToken) params.set("pageToken", pageToken);
    const res = await fetch(`${via.base}/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`, {
      headers: via.headers(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return page === 0 ? { ok: false, items: [] } : { ok: true, items };
    items.push(...((data.items ?? []) as any[]));
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }
  return { ok: true, items };
}

// Returns Google Calendar events for a range across the coach's schedule
// calendars (read-only view). Same event in two calendars shows once.
export async function gcalListEvents(
  coachId: string | null,
  timeMinISO: string,
  timeMaxISO: string,
  calendarIds?: string[],
  opts: { strict?: boolean; requireAll?: boolean } = {},
): Promise<GcalListedEvent[]> {
  const access = await calendarAccess(coachId);
  if (!access) return [];
  const ids = calendarIds?.length ? calendarIds : await scheduleCalendarIds(coachId);
  const lists = await Promise.all(
    ids.map((id) => listCalendarEvents(id, timeMinISO, timeMaxISO, access).then((r) => ({ id, ...r }))),
  );
  // Strict callers (double-booking checks) must not mistake "Google unreachable" for "free".
  if (opts.strict && lists.every((l) => !l.ok)) throw new Error("Google Calendar could not be read.");
  // Online booking offers times to strangers: every calendar must have been read.
  if (opts.requireAll && lists.some((l) => !l.ok)) throw new Error("A Google calendar could not be read.");
  const out: GcalListedEvent[] = mergeGoogleCalendarLists(lists).map(({ calendarId, event: e }) => ({
    id: e.id,
    calendarId,
    summary: e.summary || "(busy)",
    start: e.start.dateTime || e.start.date,
    end: e.end?.dateTime || e.end?.date,
    allDay: !e.start.dateTime,
    htmlLink: e.htmlLink,
    location: e.location,
    status: e.status,
    hangoutLink: e.hangoutLink,
    transparency: e.transparency ?? null,
    appSessionId: appSessionIdOf(e),
    raw: e,
  }));
  // Sort by the real instant: "…-05:00" and "…Z" strings don't compare as text.
  const at = (s: string) => {
    const ms = Date.parse(s.length === 10 ? `${s}T00:00:00` : s);
    return Number.isNaN(ms) ? 0 : ms;
  };
  return out.sort((a, b) => at(a.start) - at(b.start));
}