/**
 * Time-zone math for scheduling, with no dependencies (browser and server safe).
 *
 * PT sessions are stored as a local date + wall-clock time + IANA zone. These
 * helpers turn that into real instants and back, so reminders, conflict checks
 * and Google sync all agree on when a session actually happens.
 */

export const DEFAULT_TZ = "America/Winnipeg";

/**
 * Order two start times by the moment they happen. Never compare them as text:
 * the app writes "…13:30:00.000Z" and Google "…10:00:00-05:00", so as text
 * Google's 10 AM and 1:30 PM sort before an 8:30 AM session. Missing or
 * unreadable times sort first.
 */
export function compareInstants(a: string | null | undefined, b: string | null | undefined): number {
  const ms = (s: string | null | undefined) => {
    if (!s) return -Infinity;
    const t = Date.parse(s.length === 10 ? `${s}T00:00:00` : s);
    return Number.isNaN(t) ? -Infinity : t;
  };
  const x = ms(a);
  const y = ms(b);
  return x === y ? 0 : x < y ? -1 : 1;
}

function safeTz(tz: string | null | undefined): string {
  if (!tz) return DEFAULT_TZ;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TZ;
  }
}

type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

const MANITOBA_ZONES = new Set(["America/Winnipeg", "America/Rainy_River", "Canada/Central"]);
const MANITOBA_FIXED_FROM = Date.parse("2026-11-01T07:00:00Z");

function partsIn(tz: string, at: Date): Parts {
  const zone = safeTz(tz);
  const fixedManitoba = MANITOBA_ZONES.has(zone) && at.getTime() >= MANITOBA_FIXED_FROM;
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: fixedManitoba ? "Etc/GMT+5" : zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const out: Record<string, number> = {};
  for (const p of fmt.formatToParts(at)) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return {
    year: out.year,
    month: out.month,
    day: out.day,
    hour: out.hour % 24,
    minute: out.minute,
    second: out.second,
  };
}

/** Milliseconds the zone is ahead of UTC at that instant (negative west of Greenwich). */
export function tzOffsetMs(tz: string, at: Date): number {
  const p = partsIn(tz, at);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - (at.getTime() - at.getUTCMilliseconds());
}

/** "2026-10-12" + "11:00" in America/Winnipeg → the real instant (2026-10-12T16:00Z). */
export function wallTimeToUtc(dateISO: string, timeHM: string, tz: string | null | undefined): Date {
  const zone = safeTz(tz);
  const [y, m, d] = dateISO.split("-").map(Number);
  const [hh, mm] = timeHM.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh || 0, mm || 0);
  const first = tzOffsetMs(zone, new Date(guess));
  let t = guess - first;
  const second = tzOffsetMs(zone, new Date(t));
  if (second !== first) t = guess - second;
  return new Date(t);
}

/** Calendar date (yyyy-mm-dd) of an instant in a zone. */
export function localDateISO(at: Date, tz: string | null | undefined): string {
  const p = partsIn(safeTz(tz), at);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Wall-clock "HH:MM" (24h) of an instant in a zone. */
export function localTimeHM(at: Date, tz: string | null | undefined): string {
  const p = partsIn(safeTz(tz), at);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

/** Hour of day (0-23) of an instant in a zone. */
export function localHour(at: Date, tz: string | null | undefined): number {
  return partsIn(safeTz(tz), at).hour;
}

/** Plain date arithmetic on yyyy-mm-dd strings (no zone involved). */
export function addDaysISO(dateISO: string, days: number): string {
  const [y, m, d] = dateISO.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/** Today's yyyy-mm-dd in the device's own zone (not UTC). */
export function deviceTodayISO(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** The device's own wall-clock "HH:MM" (24h), beside deviceTodayISO. */
export function deviceNowHM(now: Date = new Date()): string {
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

/** "HH:MM" + minutes, clamped to the same day. */
export function addMinutesHM(timeHM: string, minutes: number): string {
  const [h, m] = timeHM.split(":").map(Number);
  const total = Math.min(23 * 60 + 59, Math.max(0, (h || 0) * 60 + (m || 0) + minutes));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/** Minutes between two "HH:MM" strings (end - start). */
export function minutesBetweenHM(startHM: string, endHM: string): number {
  const [sh, sm] = startHM.split(":").map(Number);
  const [eh, em] = endHM.split(":").map(Number);
  return (eh * 60 + em) - (sh * 60 + sm);
}

/** "Mon Oct 12" for an instant, in a zone. */
export function fmtDayLabel(at: Date, tz: string | null | undefined): string {
  const s = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTz(tz),
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(at);
  return s.replace(",", "");
}

/** "11:00 AM" for an instant, in a zone. */
export function fmtClock(at: Date, tz: string | null | undefined): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: safeTz(tz),
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
}

/** "11:00 AM" for a bare "HH:MM[:SS]" wall time. */
export function fmtWallClock(timeHM: string | null | undefined): string {
  if (!timeHM) return "";
  const [h, m] = timeHM.split(":").map(Number);
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m || 0).padStart(2, "0")} ${suffix}`;
}

/** Half-open interval overlap: back-to-back sessions (11-12, 12-1) don't clash. */
export function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

function clockParts(at: Date, tz?: string | null): { h: number; m: number } {
  if (tz) {
    const p = partsIn(safeTz(tz), at);
    return { h: p.hour, m: p.minute };
  }
  return { h: at.getHours(), m: at.getMinutes() };
}

function shortClock(h: number, m: number, withSuffix: boolean): string {
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${m ? `:${String(m).padStart(2, "0")}` : ""}${withSuffix ? (h >= 12 ? " PM" : " AM") : ""}`;
}

/**
 * Start and end of something on the calendar, short: "9 AM–5 PM", "10–11:30 AM",
 * "12–1 PM". Device zone unless one is given.
 */
export function compactTimeRange(startISO: string, endISO: string | null | undefined, tz?: string | null): string {
  const s = clockParts(new Date(startISO), tz);
  if (!endISO) return shortClock(s.h, s.m, true);
  const e = clockParts(new Date(endISO), tz);
  const sameHalf = (s.h < 12) === (e.h < 12);
  return `${shortClock(s.h, s.m, !sameHalf)}–${shortClock(e.h, e.m, true)}`;
}

/** "45 min", "1 hr", "1 hr 30 min", "8 hr". Null for nothing sensible. */
export function durationLabel(startISO: string, endISO: string | null | undefined): string | null {
  if (!endISO) return null;
  const min = Math.round((Date.parse(endISO) - Date.parse(startISO)) / 60_000);
  if (!Number.isFinite(min) || min <= 0) return null;
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}
