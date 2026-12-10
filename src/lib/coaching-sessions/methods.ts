/**
 * How a call happens and when it can (Calls & Meetings, Dec 2 2026; pure,
 * tested in src/test/meetings-booking.test.ts). One place for:
 *
 *   * the method of a booked call (Google Meet, a phone call, in person, or
 *     the coach's own video link) and how each side joins it: a custom link is
 *     its own column (the Google sync manages meet_link and clears it), a
 *     phone call says who dials, and the coach's business phone is only ever
 *     shown to a client the coach lets call or text (my_coach's rule);
 *   * each coach's way of meeting (coach_meeting_settings), read with
 *     defaults and checked before it's saved (https links only, real hours);
 *   * who can host a Meet: the business owner through the workspace Google
 *     connection; anyone else only through their own connected Google, never
 *     silently the owner's account;
 *   * the open times a coach can be booked at: their work days and hours, in
 *     their time zone, minus what's already on (with their buffer);
 *   * how sure a Google event is a call with a client (the calendar import).
 *
 * No I/O here: the server reads the rows and hands them in.
 */
import { addDaysISO, DEFAULT_TZ, localDateISO, localTimeHM, wallTimeToUtc } from "@/lib/schedule-time";

export type MeetingMethod = "meet" | "phone" | "in_person" | "custom";
export type PhoneDirection = "coach_calls" | "client_calls";

export const MEETING_METHODS: ReadonlyArray<{ key: MeetingMethod; label: string; hint: string }> = [
  { key: "meet", label: "Google Meet", hint: "A Meet link is made with the booking." },
  { key: "phone", label: "Phone call", hint: "One of you calls the other." },
  { key: "in_person", label: "In person", hint: "At a place you set." },
  { key: "custom", label: "Your link", hint: "Zoom, Teams or any https link." },
];

export const METHOD_WORDS: Record<MeetingMethod, string> = {
  meet: "Google Meet",
  phone: "Phone call",
  in_person: "In person",
  custom: "Video link",
};

const METHOD_KEYS = new Set<MeetingMethod>(["meet", "phone", "in_person", "custom"]);
export const isMeetingMethod = (v: unknown): v is MeetingMethod => METHOD_KEYS.has(v as MeetingMethod);

/* ─────────────────────────────── A coach's way of meeting ─────────────────────────────── */

export type MeetingSettings = {
  preferredMethod: MeetingMethod;
  defaultMinutes: number;
  /** the lengths offered when booking, shortest first (the default is always one of them) */
  durations: number[];
  businessPhone: string | null;
  phoneDirection: PhoneDirection;
  inPersonLocation: string | null;
  customUrl: string | null;
  /** IANA zone; null = the business's (America/Winnipeg) */
  timezone: string | null;
  /** ISO weekdays, 1 = Monday … 7 = Sunday */
  workDays: number[];
  /** "HH:MM" */
  dayStart: string;
  dayEnd: string;
  bufferMinutes: number;
  reminderMinutes: number;
  formReminders: boolean;
};

/** A coach_meeting_settings row as the database has it. */
export type MeetingSettingsRow = {
  coach_id?: string;
  preferred_method?: string | null;
  default_minutes?: number | null;
  durations?: unknown;
  business_phone?: string | null;
  phone_direction?: string | null;
  in_person_location?: string | null;
  custom_url?: string | null;
  timezone?: string | null;
  work_days?: unknown;
  day_start?: string | null;
  day_end?: string | null;
  buffer_minutes?: number | null;
  reminder_minutes?: number | null;
  form_reminders?: boolean | null;
  updated_at?: string | null;
};

export const DEFAULT_MEETING_SETTINGS: MeetingSettings = Object.freeze({
  preferredMethod: "meet",
  defaultMinutes: 30,
  durations: [15, 30, 45, 60],
  businessPhone: null,
  phoneDirection: "coach_calls",
  inPersonLocation: null,
  customUrl: null,
  timezone: null,
  workDays: [1, 2, 3, 4, 5],
  dayStart: "09:00",
  dayEnd: "17:00",
  bufferMinutes: 10,
  reminderMinutes: 15,
  formReminders: true,
}) as MeetingSettings;

/** "09:00:00" / "9:00" → "09:00"; anything else → null. */
export function hm(v: unknown): string | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v ?? "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

const toMinutes = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h! * 60 + m!;
};

/** An https link (the only kind a call or a custom method may carry). */
export function isHttpsUrl(v: unknown): boolean {
  const s = String(v ?? "").trim();
  if (!/^https:\/\//i.test(s) || s.length > 500) return false;
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !!u.hostname && u.hostname.includes(".");
  } catch {
    return false;
  }
}

/** Is this a real IANA zone this runtime knows? */
export function isTimeZone(tz: unknown): boolean {
  if (typeof tz !== "string" || !tz.trim() || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const cleanDurations = (v: unknown): number[] => {
  const arr = Array.isArray(v) ? v : [];
  const out = [...new Set(arr.map(Number).filter((n) => Number.isInteger(n) && n >= 5 && n <= 120))].sort((a, b) => a - b);
  return out.slice(0, 6);
};

const cleanDays = (v: unknown): number[] => {
  const arr = Array.isArray(v) ? v : [];
  return [...new Set(arr.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7))].sort((a, b) => a - b);
};

/** A coach's settings with every gap filled from the defaults (a missing row is the defaults). */
export function settingsOf(row: MeetingSettingsRow | null | undefined): MeetingSettings {
  if (!row) return { ...DEFAULT_MEETING_SETTINGS, durations: [...DEFAULT_MEETING_SETTINGS.durations], workDays: [...DEFAULT_MEETING_SETTINGS.workDays] };
  const d = DEFAULT_MEETING_SETTINGS;
  const durations = cleanDurations(row.durations);
  const defaultMinutes = Number.isInteger(row.default_minutes) && Number(row.default_minutes) >= 10 && Number(row.default_minutes) <= 120 ? Number(row.default_minutes) : d.defaultMinutes;
  const lens = durations.length ? durations : [...d.durations];
  const workDays = cleanDays(row.work_days);
  const start = hm(row.day_start) ?? d.dayStart;
  const end = hm(row.day_end) ?? d.dayEnd;
  const ordered = toMinutes(end) > toMinutes(start);
  return {
    preferredMethod: isMeetingMethod(row.preferred_method) ? row.preferred_method : d.preferredMethod,
    defaultMinutes,
    durations: lens.includes(defaultMinutes) ? lens : [...lens, defaultMinutes].sort((a, b) => a - b),
    businessPhone: row.business_phone?.trim() || null,
    phoneDirection: row.phone_direction === "client_calls" ? "client_calls" : "coach_calls",
    inPersonLocation: row.in_person_location?.trim() || null,
    customUrl: isHttpsUrl(row.custom_url) ? String(row.custom_url).trim() : null,
    timezone: isTimeZone(row.timezone) ? (row.timezone as string) : null,
    workDays: workDays.length ? workDays : [...d.workDays],
    dayStart: ordered ? start : d.dayStart,
    dayEnd: ordered ? end : d.dayEnd,
    bufferMinutes: Number.isInteger(row.buffer_minutes) && Number(row.buffer_minutes) >= 0 && Number(row.buffer_minutes) <= 120 ? Number(row.buffer_minutes) : d.bufferMinutes,
    reminderMinutes: Number.isInteger(row.reminder_minutes) && Number(row.reminder_minutes) >= 0 && Number(row.reminder_minutes) <= 1440 ? Number(row.reminder_minutes) : d.reminderMinutes,
    formReminders: row.form_reminders !== false,
  };
}

/** The zone a coach books in: theirs, else the business's. */
export const zoneOf = (s: Pick<MeetingSettings, "timezone"> | null | undefined, fallback?: string | null) =>
  (s?.timezone && isTimeZone(s.timezone) ? s.timezone : null) ?? (fallback && isTimeZone(fallback) ? fallback : null) ?? DEFAULT_TZ;

/** What the coach typed, checked: the settings to save, or what's wrong in plain words. */
export function cleanSettings(
  input: Partial<MeetingSettings>,
): { ok: true; settings: MeetingSettings } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const d = DEFAULT_MEETING_SETTINGS;
  const preferredMethod = input.preferredMethod ?? d.preferredMethod;
  if (!isMeetingMethod(preferredMethod)) problems.push("Pick how you usually meet.");
  const durations = cleanDurations(input.durations ?? d.durations);
  if (!durations.length) problems.push("Pick at least one length between 5 and 120 minutes.");
  const defaultMinutes = Number(input.defaultMinutes ?? d.defaultMinutes);
  if (!Number.isInteger(defaultMinutes) || defaultMinutes < 10 || defaultMinutes > 120) problems.push("The usual length has to be between 10 and 120 minutes.");
  const phone = (input.businessPhone ?? "").trim();
  if (phone && (phone.length > 40 || (phone.match(/\d/g) ?? []).length < 7)) problems.push("That phone number doesn't look right.");
  const phoneDirection: PhoneDirection = input.phoneDirection === "client_calls" ? "client_calls" : "coach_calls";
  const location = (input.inPersonLocation ?? "").trim();
  if (location.length > 300) problems.push("Keep the place under 300 characters.");
  const url = (input.customUrl ?? "").trim();
  if (url && !isHttpsUrl(url)) problems.push("Your link has to start with https://");
  if (preferredMethod === "custom" && !url) problems.push("Add your link to meet by it.");
  const tz = input.timezone?.trim() || null;
  if (tz && !isTimeZone(tz)) problems.push("That time zone isn't one we know.");
  const workDays = cleanDays(input.workDays ?? d.workDays);
  if (!workDays.length) problems.push("Pick at least one day you take calls.");
  const dayStart = hm(input.dayStart ?? d.dayStart);
  const dayEnd = hm(input.dayEnd ?? d.dayEnd);
  if (!dayStart || !dayEnd) problems.push("Set when your day starts and ends.");
  else if (toMinutes(dayEnd) <= toMinutes(dayStart)) problems.push("Your day has to end after it starts.");
  const bufferMinutes = Number(input.bufferMinutes ?? d.bufferMinutes);
  if (!Number.isInteger(bufferMinutes) || bufferMinutes < 0 || bufferMinutes > 120) problems.push("The gap between calls has to be 0 to 120 minutes.");
  const reminderMinutes = Number(input.reminderMinutes ?? d.reminderMinutes);
  if (!Number.isInteger(reminderMinutes) || reminderMinutes < 0 || reminderMinutes > 1440) problems.push("The reminder has to be 0 to 1440 minutes before.");
  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    settings: {
      preferredMethod: preferredMethod as MeetingMethod,
      defaultMinutes,
      durations: durations.includes(defaultMinutes) ? durations : [...durations, defaultMinutes].sort((a, b) => a - b).slice(-6),
      businessPhone: phone || null,
      phoneDirection,
      inPersonLocation: location || null,
      customUrl: url || null,
      timezone: tz,
      workDays,
      dayStart: dayStart!,
      dayEnd: dayEnd!,
      bufferMinutes,
      reminderMinutes,
      formReminders: input.formReminders !== false,
    },
  };
}

/** The row to write for a coach's checked settings. */
export function settingsRowOf(coachId: string, s: MeetingSettings, updatedBy: string | null) {
  return {
    coach_id: coachId,
    preferred_method: s.preferredMethod,
    default_minutes: s.defaultMinutes,
    durations: s.durations,
    business_phone: s.businessPhone,
    phone_direction: s.phoneDirection,
    in_person_location: s.inPersonLocation,
    custom_url: s.customUrl,
    timezone: s.timezone,
    work_days: s.workDays,
    day_start: s.dayStart,
    day_end: s.dayEnd,
    buffer_minutes: s.bufferMinutes,
    reminder_minutes: s.reminderMinutes,
    form_reminders: s.formReminders,
    updated_by: updatedBy,
  };
}

/** How a coach meets unless they say otherwise (their own link only when they have one). */
export function defaultMethod(settings: Pick<MeetingSettings, "preferredMethod" | "customUrl"> | null | undefined): MeetingMethod {
  const m = settings?.preferredMethod;
  if (!m || !isMeetingMethod(m)) return "meet";
  if (m === "custom" && !settings?.customUrl) return "meet";
  return m;
}

/* ─────────────────────────────── A booked call ─────────────────────────────── */

export type BookedCall = {
  meeting_method?: string | null;
  wants_meet?: boolean | null;
  meet_link?: string | null;
  join_url?: string | null;
  location?: string | null;
  phone_direction?: string | null;
  /** the booking type's mode, when it was read with it */
  location_mode?: string | null;
  booking_cards?: { location_mode?: string | null } | null;
};

/**
 * How a booked call happens. The stored method wins; a booking from before it
 * was stored is read from wants_meet and its Meet link, then its booking
 * type's mode, then the words of its place. Null when nothing says.
 */
export function methodOf(pt: BookedCall | null | undefined): MeetingMethod | null {
  if (!pt) return null;
  if (isMeetingMethod(pt.meeting_method)) return pt.meeting_method;
  if (pt.wants_meet || pt.meet_link) return "meet";
  if (pt.join_url && isHttpsUrl(pt.join_url)) return "custom";
  const mode = pt.location_mode ?? pt.booking_cards?.location_mode ?? null;
  if (mode === "video") return "meet";
  if (mode === "phone") return "phone";
  if (mode === "in_person") return "in_person";
  const where = String(pt.location ?? "").trim();
  if (/^phone call/i.test(where)) return "phone";
  if (/^video call|google meet/i.test(where)) return "meet";
  if (where) return "in_person";
  return null;
}

export type JoinInfo = {
  kind: MeetingMethod | "unknown";
  /** what to show: "Join Google Meet", "Coach calls you", "Call 204-555-0100", the place */
  label: string;
  url: string | null;
  phone: string | null;
  who: PhoneDirection | null;
};

/**
 * How someone joins the call. A Meet joins by its link (null until Google has
 * made it); a custom method by the coach's link; a phone call says who dials,
 * with the coach's number only when the client calls and the number is
 * visible (`coachPhone` is null when the coach hasn't let this client call or
 * text: my_coach's rule); in person by its place. `opts.audience: "coach"`
 * gives the coach the client's number when the coach is the one calling.
 */
export function joinInfo(
  pt: BookedCall | null | undefined,
  settings: Pick<MeetingSettings, "phoneDirection" | "customUrl" | "inPersonLocation"> | null | undefined,
  coachPhone: string | null | undefined,
  opts: { audience?: "coach" | "client"; clientPhone?: string | null; coachName?: string | null } = {},
): JoinInfo {
  const kind = methodOf(pt);
  const coach = opts.coachName?.trim() || "Your coach";
  if (kind === "meet") {
    const url = pt?.meet_link && isHttpsUrl(pt.meet_link) ? pt.meet_link : null;
    return { kind, label: url ? "Join Google Meet" : "Google Meet (link coming)", url, phone: null, who: null };
  }
  if (kind === "custom") {
    const raw = pt?.join_url ?? settings?.customUrl ?? null;
    const url = raw && isHttpsUrl(raw) ? raw : null;
    return { kind, label: url ? "Join the call" : "Video link (not set)", url, phone: null, who: null };
  }
  if (kind === "phone") {
    const who: PhoneDirection = pt?.phone_direction === "client_calls" || pt?.phone_direction === "coach_calls"
      ? pt.phone_direction
      : settings?.phoneDirection ?? "coach_calls";
    if (who === "client_calls") {
      const phone = coachPhone?.trim() || null;
      return { kind, label: phone ? `Call ${phone}` : opts.audience === "coach" ? "They call you" : `Call ${coach === "Your coach" ? "your coach" : coach}`, url: null, phone, who };
    }
    if (opts.audience === "coach") {
      const phone = opts.clientPhone?.trim() || null;
      return { kind, label: phone ? `You call ${phone}` : "You call them", url: null, phone, who };
    }
    return { kind, label: `${coach} calls you`, url: null, phone: null, who };
  }
  if (kind === "in_person") {
    const place = String(pt?.location ?? "").trim() || settings?.inPersonLocation || null;
    return { kind, label: place ?? "In person", url: null, phone: null, who: null };
  }
  return { kind: "unknown", label: "Call", url: null, phone: null, who: null };
}

/** May the client see the coach's number? my_coach's rule: only when call or text is on for them. */
export const coachPhoneVisible = (c: { coach_call_access_enabled?: boolean | null; coach_sms_access_enabled?: boolean | null } | null | undefined) =>
  !!(c?.coach_call_access_enabled || c?.coach_sms_access_enabled);

/**
 * The words a booking's place holds (pt_sessions.location, which the client
 * and Google both read): the coach's number only when the client may see it.
 */
export function bookingLocation(x: {
  method: MeetingMethod;
  phoneDirection?: PhoneDirection | null;
  clientPhone?: string | null;
  coachPhone?: string | null;
  coachPhoneVisible?: boolean;
  location?: string | null;
  joinUrl?: string | null;
  settings?: Pick<MeetingSettings, "inPersonLocation"> | null;
}): string | null {
  if (x.method === "meet") return "Video call (Google Meet)";
  if (x.method === "custom") return x.joinUrl && isHttpsUrl(x.joinUrl) ? `Video call · ${x.joinUrl}` : "Video call";
  if (x.method === "phone") {
    if (x.phoneDirection === "client_calls") {
      const phone = x.coachPhoneVisible ? x.coachPhone?.trim() : null;
      return phone ? `Phone call · call ${phone}` : "Phone call";
    }
    const phone = x.clientPhone?.trim();
    return phone ? `Phone call · ${phone}` : "Phone call";
  }
  const place = x.location?.trim() || x.settings?.inPersonLocation?.trim() || null;
  return place ? place.slice(0, 300) : null;
}

/* ─────────────────────────────── Who can host a Meet ─────────────────────────────── */

export type HostConnection = {
  /** their own Google sign-in, with a refresh token the app can use */
  hasRefreshToken: boolean;
  email?: string | null;
} | null;

export type MeetHost =
  | { ok: true; via: "workspace" | "own" }
  | { ok: false; reason: string; code: "no_host" | "workspace_off" | "not_connected" };

/**
 * May this coach host a Google Meet, and through which account? The business
 * owner's Meets come from the workspace Google connection (which is the
 * owner's own account); any other coach needs their own connected Google, or
 * Meet is refused with the reason. Never silently the owner's account.
 */
export function meetHostCheck(x: {
  hostCoachId: string | null | undefined;
  ownerCoachId: string | null | undefined;
  connection: HostConnection;
  /** the workspace Google can be reached: the owner's own sign-in from the app, or the Lovable connector (google-cal.server.ts `calendarAccess`) */
  workspace?: boolean;
  hostName?: string | null;
}): MeetHost {
  const who = x.hostName?.trim() || "This coach";
  if (!x.hostCoachId) return { ok: false, code: "no_host", reason: "Pick who's hosting the call first." };
  if (x.ownerCoachId && x.hostCoachId === x.ownerCoachId) {
    if (x.workspace === false)
      return { ok: false, code: "workspace_off", reason: "Google Calendar isn't connected, so a Meet link can't be made. Use a phone call or your own link." };
    return { ok: true, via: "workspace" };
  }
  if (x.connection?.hasRefreshToken) return { ok: true, via: "own" };
  return {
    ok: false,
    code: "not_connected",
    reason: `${who} hasn't connected their own Google, so a Meet link can't be made for them. Use a phone call, their own link, or connect Google in their meeting settings.`,
  };
}

/* ─────────────────────────────── Open times ─────────────────────────────── */

export type Busy = { start: number; end: number };
export type OpenSlot = { date: string; time: string; startsAt: string; endsAt: string };

/** ISO weekday of a calendar date: 1 = Monday … 7 = Sunday. */
export function isoWeekday(dateISO: string): number {
  const [y, m, d] = dateISO.split("-").map(Number);
  const dow = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  return dow === 0 ? 7 : dow;
}

/**
 * The times this coach is free for a call of `minutes`: the next `days` days
 * (today first) on their work days, between their day's start and end, in
 * their time zone, every `stepMin`, at least `noticeMin` from now, clear of
 * everything busy by their buffer on both sides.
 */
export function openSlots(x: {
  settings: Pick<MeetingSettings, "workDays" | "dayStart" | "dayEnd" | "bufferMinutes">;
  tz: string;
  minutes: number;
  busy: Busy[];
  now: Date;
  days?: number;
  stepMin?: number;
  noticeMin?: number;
}): OpenSlot[] {
  const days = Math.max(1, Math.min(31, x.days ?? 14));
  const step = Math.max(5, x.stepMin ?? (x.minutes <= 15 ? 15 : 30));
  const notice = Math.max(0, x.noticeMin ?? 60);
  const buffer = Math.max(0, x.settings.bufferMinutes) * 60_000;
  const lengthMs = Math.max(5, x.minutes) * 60_000;
  const earliest = x.now.getTime() + notice * 60_000;
  const busy = x.busy.filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end) && b.end > b.start);
  const work = new Set(x.settings.workDays);
  const dayStart = toMinutes(hm(x.settings.dayStart) ?? "09:00");
  const dayEnd = toMinutes(hm(x.settings.dayEnd) ?? "17:00");
  const today = localDateISO(x.now, x.tz);
  const out: OpenSlot[] = [];
  for (let i = 0; i < days; i++) {
    const date = addDaysISO(today, i);
    if (!work.has(isoWeekday(date))) continue;
    for (let t = dayStart; t + x.minutes <= dayEnd; t += step) {
      const time = `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
      const start = wallTimeToUtc(date, time, x.tz).getTime();
      // a clock change can make a wall time that doesn't exist: keep only times that read back as written
      if (localTimeHM(new Date(start), x.tz) !== time) continue;
      if (start < earliest) continue;
      const end = start + lengthMs;
      if (busy.some((b) => b.start - buffer < end && b.end + buffer > start)) continue;
      out.push({ date, time, startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() });
    }
  }
  return out;
}

/** Open times by day, in order (only days with something open). */
export function slotsByDay(slots: OpenSlot[]): Array<{ date: string; times: OpenSlot[] }> {
  const by = new Map<string, OpenSlot[]>();
  for (const s of slots) {
    if (!by.has(s.date)) by.set(s.date, []);
    by.get(s.date)!.push(s);
  }
  return [...by.entries()].map(([date, times]) => ({ date, times }));
}

/**
 * A few times worth one tap: the first open time on each of the next days
 * that have one, but never before 9 in the morning when later ones are open
 * that day (a first call at 7:00 is rarely the one wanted).
 */
export function suggestedSlots(slots: OpenSlot[], n = 4): OpenSlot[] {
  const out: OpenSlot[] = [];
  for (const day of slotsByDay(slots)) {
    if (out.length >= n) break;
    const morning = day.times.find((t) => toMinutes(t.time) >= 9 * 60) ?? day.times[0]!;
    out.push(morning);
  }
  return out;
}

/** Is this start clear of what's busy (with the buffer)? For a time the coach typed. */
export function clearOfBusy(startMs: number, minutes: number, busy: Busy[], bufferMinutes: number): boolean {
  const end = startMs + minutes * 60_000;
  const buffer = Math.max(0, bufferMinutes) * 60_000;
  return !busy.some((b) => b.start - buffer < end && b.end + buffer > startMs);
}

/* ─────────────────────────────── Calls already in Google ─────────────────────────────── */

export type CallConfidence = "high" | "medium" | "low";

const CALL_WORDS = /\b(call|calls|consult|consultation|meeting|check[\s-]?in|catch[\s-]?up|zoom|facetime|phone)\b/i;
const TRAINING_WORDS = /\b(pt|session|sessions|training|train|workout|lift|lifting|gym)\b/i;

/**
 * How sure an event in the coach's Google is a call with this client: who it
 * names (a guest's email is surest, the full name next, a first name least)
 * and whether it reads like a call (call words or a Meet link) rather than a
 * training session.
 */
export function callConfidence(x: {
  summary: string | null | undefined;
  hasMeet: boolean;
  matchedBy: "email" | "full_name" | "first_name";
}): CallConfidence {
  const s = String(x.summary ?? "");
  const callish = CALL_WORDS.test(s) || x.hasMeet;
  const trainingish = TRAINING_WORDS.test(s) && !CALL_WORDS.test(s);
  if (trainingish && !x.hasMeet) return "low";
  if (callish && x.matchedBy !== "first_name") return "high";
  if (callish) return "medium";
  return x.matchedBy === "first_name" ? "low" : "medium";
}

/** The minutes between two instants, rounded (an event's length). */
export const minutesBetween = (startISO: string, endISO: string) =>
  Math.max(0, Math.round((Date.parse(endISO) - Date.parse(startISO)) / 60_000));
