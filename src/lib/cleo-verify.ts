/**
 * What Cleo's changes did, read back from the database: the checks that say a
 * change is saved as intended, and the before → after lines a card shows.
 * Pure (cleo-verify.server.ts does the reading).
 *
 * A check compares the record as it is now with what the card asked for,
 * never with what the code that ran it said it did.
 */
import { rxText, rxToRow, type Rx } from "@/lib/cleo-program";
import type { TaskChange, TaskCheck } from "@/lib/tasks/task-model";

export type DayRows = { id: string; label?: string | null; rows: any[] };

const PRESCRIPTION_FIELDS = ["sets", "reps_text", "rpe", "rir", "load_unit", "load_kg", "load_lb", "percentage", "percentage_basis", "rest_seconds", "tempo", "notes"] as const;

function same(a: unknown, b: unknown): boolean {
  const na = a === undefined || a === "" ? null : a;
  const nb = b === undefined || b === "" ? null : b;
  if (na === null || nb === null) return na === nb;
  // a clock time the database stores with seconds ("08:00:00") is the one asked for ("08:00")
  const clock = /^\d{2}:\d{2}(:\d{2})?$/;
  if (typeof na === "string" && typeof nb === "string" && clock.test(na) && clock.test(nb)) return na.slice(0, 5) === nb.slice(0, 5);
  const fa = typeof na === "number" ? na : Number(na);
  const fb = typeof nb === "number" ? nb : Number(nb);
  if (Number.isFinite(fa) && Number.isFinite(fb) && String(na).trim() !== "" && String(nb).trim() !== "") return Math.abs(fa - fb) < 1e-6;
  return String(na).trim() === String(nb).trim();
}

/** The fields a prescription change set on a row that don't match the row as it is now. */
export function mismatchedFields(change: Rx, row: Record<string, unknown>): string[] {
  const want = rxToRow(change);
  return Object.entries(want)
    .filter(([k]) => k !== "rest_seconds_override" && k !== "manual_override")
    .filter(([k, v]) => !same(row[k], v))
    .map(([k]) => k);
}

function nameOf(row: any, names: Map<string, string>): string {
  return String(row?.exercise_name_override || names.get(row?.exercise_id) || "Exercise");
}

function rowText(row: any): string {
  return rxText(row) || "no prescription";
}

/**
 * The checks for an edit_program_day card on the day it was made on (later
 * weeks follow by slot and are reported, not required: a week the coach
 * changed by hand is meant to be left alone).
 */
export function checkDayEdit(
  changes: Array<Rx & { op: string; row_id?: string; exercise_id?: string }>,
  before: DayRows | null,
  after: DayRows | null,
  names: Map<string, string>,
): TaskCheck[] {
  if (!after) return [{ label: "The workout is still there", ok: false, detail: "It couldn't be read back." }];
  const byId = new Map(after.rows.map((r) => [r.id, r]));
  const beforeById = new Map((before?.rows ?? []).map((r) => [r.id, r]));
  const checks: TaskCheck[] = [];
  const addsByExercise = new Map<string, number>();
  for (const ch of changes) {
    if (ch.op === "add" && ch.exercise_id) addsByExercise.set(ch.exercise_id, (addsByExercise.get(ch.exercise_id) ?? 0) + 1);
  }
  for (const ch of changes) {
    const was = ch.row_id ? beforeById.get(ch.row_id) : null;
    const label = was ? nameOf(was, names) : ch.exercise_id ? names.get(ch.exercise_id) ?? "Exercise" : "Exercise";
    if (ch.op === "remove") {
      checks.push({ label: `${label} removed`, ok: !!ch.row_id && !byId.has(ch.row_id) });
    } else if (ch.op === "swap") {
      const now = ch.row_id ? byId.get(ch.row_id) : null;
      const off = now ? mismatchedFields(ch, now) : [];
      checks.push({
        label: `${label} swapped for ${names.get(ch.exercise_id ?? "") ?? "the new exercise"}`,
        ok: !!now && now.exercise_id === ch.exercise_id && off.length === 0,
        detail: !now ? "The row is gone." : now.exercise_id !== ch.exercise_id ? "Still the old exercise." : off.length ? `Not saved: ${off.join(", ")}` : null,
      });
    } else if (ch.op === "update") {
      const now = ch.row_id ? byId.get(ch.row_id) : null;
      const off = now ? mismatchedFields(ch, now) : ["row"];
      checks.push({ label: `${label}: ${rxText(ch) || "updated"}`, ok: !!now && off.length === 0, detail: off.length ? `Not saved: ${off.join(", ")}` : null });
    }
  }
  const moves = changes.filter((c) => c.op === "move");
  if (moves.length) {
    const order = [...after.rows].sort((a, b) => ((a as any).sort_order ?? 0) - ((b as any).sort_order ?? 0)).map((r) => r.id);
    for (const ch of moves) {
      const was = ch.row_id ? beforeById.get(ch.row_id) : null;
      const label = was ? nameOf(was, names) : "Exercise";
      const at = ch.row_id ? order.indexOf(ch.row_id) : -1;
      // one move lands exactly where asked; with several, a later one can shift it, so only "still there" is required
      const want = Math.min((ch as any).position ?? order.length - 1, order.length - 1);
      const ok = at >= 0 && (moves.length > 1 || at === want);
      checks.push({ label: `${label} moved`, ok, detail: at < 0 ? "The row is gone." : ok ? null : `It's at position ${at + 1}.` });
    }
  }
  for (const [exerciseId, n] of addsByExercise) {
    const had = (before?.rows ?? []).filter((r) => r.exercise_id === exerciseId).length;
    const has = after.rows.filter((r) => r.exercise_id === exerciseId).length;
    checks.push({ label: `${names.get(exerciseId) ?? "Exercise"} added${n > 1 ? ` (${n})` : ""}`, ok: has - had >= n, detail: has - had < n ? `${has - had} of ${n} on the workout` : null });
  }
  return checks;
}

/** Row by row, what's different between two reads of the same days. */
export function diffDays(before: DayRows[], after: DayRows[], names: Map<string, string>): TaskChange[] {
  const out: TaskChange[] = [];
  const many = after.length > 1;
  for (const a of after) {
    const b = before.find((d) => d.id === a.id);
    if (!b) continue;
    const prefix = many && a.label ? `${a.label}: ` : "";
    const bById = new Map(b.rows.map((r) => [r.id, r]));
    const aIds = new Set(a.rows.map((r) => r.id));
    for (const r of a.rows) {
      const was = bById.get(r.id);
      if (!was) {
        out.push({ kind: "added", label: `${prefix}${nameOf(r, names)}`, after: rowText(r) });
        continue;
      }
      const exerciseChanged = was.exercise_id !== r.exercise_id || (was.exercise_name_override ?? null) !== (r.exercise_name_override ?? null);
      const rxChanged = PRESCRIPTION_FIELDS.some((k) => !same(was[k], r[k]));
      if (exerciseChanged) out.push({ kind: "changed", label: `${prefix}Exercise`, before: nameOf(was, names), after: nameOf(r, names) });
      if (rxChanged) out.push({ kind: "changed", label: `${prefix}${nameOf(r, names)}`, before: rowText(was), after: rowText(r) });
    }
    for (const r of b.rows) if (!aIds.has(r.id)) out.push({ kind: "removed", label: `${prefix}${nameOf(r, names)}`, before: rowText(r) });
    const kept = (rows: any[]) => [...rows].sort((x, y) => (x.sort_order ?? 0) - (y.sort_order ?? 0)).filter((r) => bById.has(r.id) && aIds.has(r.id));
    const was = kept(b.rows), now = kept(a.rows);
    if (was.map((r) => r.id).join() !== now.map((r) => r.id).join()) {
      out.push({ kind: "changed", label: `${prefix}Order`, before: was.map((r) => nameOf(r, names)).join(", ").slice(0, 140), after: now.map((r) => nameOf(r, names)).join(", ").slice(0, 140) });
    }
  }
  return out;
}

export type TargetDay = { day_label: string; calories?: number | null; protein?: number | null; carbs?: number | null; fats?: number | null; fibre?: number | null };

export function targetDayText(d: Partial<TargetDay> | null | undefined): string {
  if (!d) return "none";
  const parts = [d.calories != null ? `${Number(d.calories).toLocaleString("en-CA")} kcal` : null, d.protein != null ? `P ${d.protein}` : null, d.carbs != null ? `C ${d.carbs}` : null, d.fats != null ? `F ${d.fats}` : null];
  return parts.filter(Boolean).join(" · ") || "no numbers";
}

const key = (label: string) => label.trim().toLowerCase();

/** set_nutrition_targets: every day type asked for is on the plan now with its numbers. */
export function checkTargets(wanted: TargetDay[], current: TargetDay[] | null, phase?: { wanted?: string | null; now?: string | null }): TaskCheck[] {
  if (!current) return [{ label: "Nutrition targets saved", ok: false, detail: "No current targets could be read back." }];
  const byLabel = new Map(current.map((d) => [key(d.day_label), d]));
  const checks: TaskCheck[] = wanted.map((w) => {
    const now = byLabel.get(key(w.day_label));
    const off = !now ? ["day"] : (["calories", "protein", "carbs", "fats"] as const).filter((k) => w[k] != null && !same(w[k], now[k]));
    return { label: `${w.day_label}: ${targetDayText(w)}`, ok: !!now && off.length === 0, detail: !now ? "Day type isn't on the plan." : off.length ? `Not saved: ${off.join(", ")}` : null };
  });
  if (current.length !== wanted.length) {
    checks.push({ label: `${wanted.length} day type${wanted.length === 1 ? "" : "s"} on the plan`, ok: false, detail: `The plan has ${current.length}.` });
  }
  if (phase?.wanted) checks.push({ label: `Phase: ${phase.wanted}`, ok: same(phase.wanted, phase.now) });
  return checks;
}

export function diffTargets(before: TargetDay[] | null, after: TargetDay[] | null, phase?: { before?: string | null; after?: string | null }): TaskChange[] {
  const out: TaskChange[] = [];
  if (phase && phase.after && !same(phase.before, phase.after)) out.push({ kind: "changed", label: "Phase", before: phase.before ?? "none", after: phase.after });
  const b = new Map((before ?? []).map((d) => [key(d.day_label), d]));
  const a = new Map((after ?? []).map((d) => [key(d.day_label), d]));
  for (const [k, d] of a) {
    const was = b.get(k);
    if (!was) out.push({ kind: "added", label: d.day_label, after: targetDayText(d) });
    else if (targetDayText(was) !== targetDayText(d)) out.push({ kind: "changed", label: d.day_label, before: targetDayText(was), after: targetDayText(d) });
  }
  for (const [k, d] of b) if (!a.has(k)) out.push({ kind: "removed", label: d.day_label, before: targetDayText(d) });
  return out;
}

/** Field by field, what a record says now against what was asked (identity, meet logistics). */
export function checkFields(wanted: Record<string, unknown>, now: Record<string, unknown> | null, labels: Record<string, string> = {}): TaskCheck[] {
  if (!now) return [{ label: "The record is still there", ok: false, detail: "It couldn't be read back." }];
  return Object.entries(wanted)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => ({ label: `${labels[k] ?? k.replace(/_/g, " ")}: ${v ?? "cleared"}`, ok: same(now[k], v), detail: same(now[k], v) ? null : `Now: ${now[k] ?? "empty"}` }));
}

export function diffFields(before: Record<string, unknown> | null, after: Record<string, unknown> | null, labels: Record<string, string> = {}): TaskChange[] {
  if (!before || !after) return [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const out: TaskChange[] = [];
  for (const k of keys) {
    if (!(k in labels) && Object.keys(labels).length) continue;
    if (same(before[k], after[k])) continue;
    out.push({ kind: "changed", label: labels[k] ?? k.replace(/_/g, " "), before: before[k] == null ? "empty" : String(before[k]), after: after[k] == null ? "empty" : String(after[k]) });
  }
  return out;
}

/** Keep a card's change list readable: the first `max`, and how many more. */
export function capChanges(changes: TaskChange[], max = 40): TaskChange[] {
  if (changes.length <= max) return changes;
  return [...changes.slice(0, max), { label: `${changes.length - max} more change${changes.length - max === 1 ? "" : "s"}` }];
}
