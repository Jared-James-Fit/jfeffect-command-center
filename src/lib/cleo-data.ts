/**
 * Pure helpers behind Cleo's lookups (cleo-tools.server.ts): matching an
 * exercise name the way people say it, writing a logged set the way a coach
 * reads it, grouping sets into sessions, and merging body weight sources.
 * No I/O, so the same rules hold in tests.
 */

import { inWorkoutOrder } from "@/lib/logged-set-order";
import { setEstimate, type Confidence } from "@/lib/strength-intel/evidence";

const LB_PER_KG = 2.2046226218;

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * "high bar squat" matches "High-Bar Back Squat"; "highbar" matches too.
 * Every word asked for has to be in the name.
 */
export function matchesExercise(name: string | null | undefined, query: string | null | undefined): boolean {
  if (!query?.trim()) return true;
  const n = norm(name ?? "");
  const q = norm(query);
  if (!n || !q) return false;
  if (n.replace(/ /g, "").includes(q.replace(/ /g, ""))) return true;
  return q.split(" ").every((w) => n.includes(w));
}

export type LoggedSet = {
  completed_at: string;
  /** The program row the set was logged against (to correct its exercise). */
  row_id?: string | null;
  /** The workout (pl_days id) and the row's place in it: the order sets were done. */
  day_id?: string | null;
  row_order?: number | null;
  exercise: string;
  day_title: string | null;
  /** 1-based set number. */
  set_index: number | null;
  entered_value: number | null;
  entered_unit: string | null;
  normalized_kg: number | null;
  normalized_lb: number | null;
  reps: number | null;
  rpe: string | number | null;
  rir: string | null;
  is_working_set: boolean | null;
  load_type: string | null;
  is_bodyweight: boolean | null;
  notes: string | null;
  /** The set's bar speed (m/s): typed from a device, or read from its video; never one left out of analytics. */
  velocity_mps?: number | null;
  /** "estimated" when the video read was an estimate (≈), "manual" when corrected by hand. */
  velocity_quality?: string | null;
};

function round(n: number, step = 0.5): number {
  const decimals = step < 1 ? (String(step).split(".")[1]?.length ?? 1) : 0;
  return Number((Math.round(n / step) * step).toFixed(decimals));
}

/** The load as the client typed it, or in `unit` when only the normalised value exists. */
export function formatLoad(s: Pick<LoggedSet, "entered_value" | "entered_unit" | "normalized_kg" | "normalized_lb" | "load_type" | "is_bodyweight">, unit: "kg" | "lb" = "lb"): string {
  let value: number | null = null;
  let u: string = unit;
  if (s.entered_value != null && s.entered_unit) {
    value = Number(s.entered_value);
    u = s.entered_unit;
  } else if (unit === "kg" && s.normalized_kg != null) value = Number(s.normalized_kg);
  else if (unit === "lb" && s.normalized_lb != null) value = Number(s.normalized_lb);
  else if (s.normalized_kg != null) value = unit === "lb" ? Number(s.normalized_kg) * LB_PER_KG : Number(s.normalized_kg);
  const shown = value != null && Number.isFinite(value) ? `${round(value, 0.5)} ${u}` : null;
  if (s.load_type === "assisted") return shown ? `assisted ${shown}` : "assisted";
  if (s.load_type === "bodyweight" || s.is_bodyweight) return shown && value ? `BW + ${shown}` : "BW";
  return shown ?? "no load";
}

export function formatSet(s: LoggedSet, unit: "kg" | "lb" = "lb"): string {
  const effort = s.rpe != null && `${s.rpe}`.trim() ? ` @RPE ${s.rpe}` : s.rir ? ` @${s.rir} RIR` : "";
  const reps = s.reps != null ? ` x ${s.reps}` : "";
  const warm = s.is_working_set === false ? " (warm-up)" : "";
  const note = s.notes?.trim() ? ` "${s.notes.trim().slice(0, 80)}"` : "";
  const v = s.velocity_mps != null && Number(s.velocity_mps) > 0 ? Number(s.velocity_mps) : null;
  const speed = v != null ? ` | ${s.velocity_quality === "estimated" ? "≈" : ""}${v.toFixed(2)} m/s` : "";
  return `${formatLoad(s, unit)}${reps}${effort}${speed}${warm}${note}`;
}

/** Calendar day of an instant in `tz` (YYYY-MM-DD). */
export function dayIn(iso: string, tz: string): string {
  try {
    return new Date(iso).toLocaleDateString("en-CA", { timeZone: tz });
  } catch {
    return iso.slice(0, 10);
  }
}

export type Session = { date: string; title: string | null; exercises: Array<{ name: string; rowId?: string | null; sets: LoggedSet[] }> };

/**
 * Sets grouped by training day (newest first), then by exercise in the order
 * they were done: the row's place in the workout, then the set number. Never
 * by save time: sets filled down together save in any order.
 */
export function groupSessions(sets: LoggedSet[], tz: string): Session[] {
  const byDay = new Map<string, Session>();
  const sorted = inWorkoutOrder(sets, (s) => ({
    workout: s.day_id ?? dayIn(s.completed_at, tz),
    at: s.completed_at,
    rowOrder: s.row_order,
    rowId: s.row_id,
    setIndex: s.set_index,
  }));
  for (const s of sorted) {
    const date = dayIn(s.completed_at, tz);
    let session = byDay.get(date);
    if (!session) {
      session = { date, title: s.day_title, exercises: [] };
      byDay.set(date, session);
    }
    if (!session.title && s.day_title) session.title = s.day_title;
    let ex = session.exercises.find((e) => e.name === s.exercise);
    if (!ex) {
      ex = { name: s.exercise, rowId: s.row_id ?? null, sets: [] };
      session.exercises.push(ex);
    }
    ex.sets.push(s);
  }
  return [...byDay.values()].sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * What a set says about a max, read the way every estimate in the app reads
 * one (Strength Intelligence's `setEstimate`: the RTS chart on the RPE they
 * logged). RPE 7+ at 10 reps or fewer can show a max; a light or unrated set
 * only says "at least"; a set under RPE 5 or past 12 reps says nothing. Kg.
 */
export function setMaxRead(s: Pick<LoggedSet, "normalized_kg" | "reps" | "rpe" | "rir" | "load_type" | "is_bodyweight" | "is_working_set">): { kg: number; confidence: Confidence } | null {
  if (s.is_working_set === false || s.load_type === "assisted" || s.load_type === "bodyweight" || s.is_bodyweight) return null;
  const kg = Number(s.normalized_kg);
  if (!(kg > 0) || s.reps == null) return null;
  const est = setEstimate({ load: kg, reps: Number(s.reps), rpe: s.rpe, rir: s.rir });
  return est ? { kg: est.e1rm, confidence: est.confidence } : null;
}

/**
 * One exercise's sets in a line, the way the strength read takes a session:
 * the best set that can show a max ("e1RM ~X"), else the best lower bound
 * ("at least ~X"), never a max from a light set.
 */
export function sessionMaxNote(sets: LoggedSet[], unit: "kg" | "lb" = "lb"): string {
  let exact: number | null = null;
  let floor: { kg: number; unrated: boolean } | null = null;
  for (const x of sets) {
    const r = setMaxRead(x);
    if (!r) continue;
    if (r.confidence === "high") exact = Math.max(exact ?? 0, r.kg);
    else if (!floor || r.kg > floor.kg) floor = { kg: r.kg, unrated: r.confidence === "low" };
  }
  const shown = (kg: number) => `${round(unit === "kg" ? kg : kg * LB_PER_KG, 1)} ${unit}`;
  // a lighter set that says more than the hard one is an RPE that doesn't add up: say both, decide neither
  if (exact != null) return ` (best hard set: e1RM ~${shown(exact)}${floor && floor.kg > exact * 1.02 ? `; a lighter set says at least ~${shown(floor.kg)}` : ""})`;
  if (floor) return ` (no hard set: at least ~${shown(floor.kg)}${floor.unrated ? ", unrated" : ""})`;
  return "";
}

export function formatSessions(sessions: Session[], unit: "kg" | "lb" = "lb"): string {
  const lines: string[] = [];
  for (const s of sessions) {
    lines.push(`${s.date}${s.title ? ` | ${s.title}` : ""}`);
    for (const ex of s.exercises) {
      const e1 = sessionMaxNote(ex.sets, unit);
      lines.push(`  ${ex.name}${e1}${ex.rowId ? ` (row id ${ex.rowId})` : ""}`);
      for (const set of ex.sets) lines.push(`    ${set.set_index != null ? `set ${set.set_index}: ` : ""}${formatSet(set, unit)}`);
    }
  }
  return lines.join("\n");
}

export type BodyweightEntry = { date: string; value: number; unit: "kg" | "lb"; source: string; note: string | null };

function toUnit(v: number, from: "kg" | "lb", to: "kg" | "lb"): number {
  if (from === to) return v;
  return to === "lb" ? v * LB_PER_KG : v / LB_PER_KG;
}

/** One entry per day, newest first. Earlier sources in the list win a tie (the portal log over coach-entered metrics). */
export function mergeBodyweight(...sources: BodyweightEntry[][]): BodyweightEntry[] {
  const byDate = new Map<string, BodyweightEntry>();
  for (const list of sources) for (const e of list) if (!byDate.has(e.date) && Number.isFinite(e.value) && e.value > 0) byDate.set(e.date, e);
  return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
}

/** Latest weigh-in plus the change in weekly average (last 7 days vs the 7 before), in the latest entry's unit. */
export function bodyweightSummary(entries: BodyweightEntry[], today: string): string {
  if (!entries.length) return "No body weight logged.";
  const latest = entries[0];
  const unit = latest.unit;
  const dayMs = 86_400_000;
  const t = Date.parse(`${today}T00:00:00Z`);
  const avg = (fromDays: number, toDays: number) => {
    const xs = entries.filter((e) => {
      const d = (t - Date.parse(`${e.date}T00:00:00Z`)) / dayMs;
      return d >= fromDays && d < toDays;
    });
    return xs.length ? xs.reduce((s, e) => s + toUnit(e.value, e.unit, unit), 0) / xs.length : null;
  };
  const thisWeek = avg(0, 7);
  const lastWeek = avg(7, 14);
  const parts = [`Latest: ${round(latest.value, 0.1)} ${latest.unit} on ${latest.date} (${latest.source}).`];
  if (thisWeek != null) parts.push(`7-day average ${round(thisWeek, 0.1)} ${unit}.`);
  if (thisWeek != null && lastWeek != null) {
    const d = round(thisWeek - lastWeek, 0.1);
    parts.push(`Change vs the week before: ${d > 0 ? "+" : ""}${d} ${unit}.`);
  }
  return parts.join(" ");
}
