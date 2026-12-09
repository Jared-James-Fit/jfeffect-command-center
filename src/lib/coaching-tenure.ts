export type CoachingPeriod = {
  id: string;
  coach_id: string;
  coach_name: string | null;
  start_on: string;
  end_on: string | null;
  source: "tracked" | "legacy_unverified" | "manual";
};

const DAY_MS = 86400000;
export const todayUtc = () => new Date().toISOString().slice(0, 10);
const dateMs = (value: string) => Date.parse(value + "T00:00:00Z");

export function periodDays(period: Pick<CoachingPeriod, "start_on" | "end_on">, today: string): number {
  const value = (dateMs(period.end_on ?? today) - dateMs(period.start_on)) / DAY_MS;
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

export function totalCoachingDays(periods: CoachingPeriod[], today: string): number {
  return periods.reduce((total, period) => total + periodDays(period, today), 0);
}

// Month/year labels are deliberately approximate; exact days are kept in the ledger.
export function tenureLabel(days: number): string {
  if (days < 1) return "Less than 1 day";
  if (days < 30) return days + (days === 1 ? " day" : " days");
  const years = Math.floor(days / 365);
  const months = Math.floor((days % 365) / 30);
  return [years ? years + " yr" : "", months ? months + " mo" : ""].filter(Boolean).join(" ");
}

export function coachingDateLabel(value: string): string {
  const d = new Date(dateMs(value));
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "Unknown";
}

// Subtract calendar months, clamping end-of-month dates, then exact days.
export function priorCoachingStart(anchor: string, years: number, months: number, days: number): string | null {
  if (![years, months, days].every(n => Number.isSafeInteger(n) && n >= 0) || years > 100 || months > 1200 || days > 36525) return null;
  const d = new Date(dateMs(anchor));
  if (!Number.isFinite(d.getTime())) return null;
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - years * 12 - months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay) - days);
  if (d.getUTCFullYear() < 1900) return null;
  return d.toISOString().slice(0, 10);
}
