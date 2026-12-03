/**
 * Fixing a fact by hand (pure, shared by the sheet and the tests): which
 * facts a coach can correct, what the boxes start with, and the correction
 * as only what was changed. An untouched box is never sent, so a value the
 * form can't show (a weight whose unit couldn't be told) is never wiped by a
 * tap on Done; the server checks every number again (`cleanCorrection`).
 */
import type { Fact, Lift } from "./types";

export const TEXT_KINDS = ["cue", "technique", "instruction", "preference", "taper", "note"] as const;
const FIXABLE = new Set<string>(["training", "attempt_plan", "warmup", "meet", "bodyweight", "equipment", "risk", ...TEXT_KINDS]);

/** Whether a fact has a Fix: anything current, except a meet detail (confirmed in the meet-file review). */
export function canFix(f: Pick<Fact, "kind" | "status" | "data">): boolean {
  if (f.status !== "active") return false;
  if ((f.data as any)?.meetLogistics) return false;
  return FIXABLE.has(f.kind);
}

export type FixValues = Record<string, string>;

const s = (v: unknown) => (v == null ? "" : String(v));

/** Warm-up rows as the coach reads and types them: "20×5, 60×3, 80%×1". */
export function warmupText(rows: Array<{ kg: number | null; pct: number | null; reps: number }> | null | undefined): string {
  return (rows ?? []).map((r) => (r.kg != null ? `${r.kg}×${r.reps}` : r.pct != null ? `${r.pct}%×${r.reps}` : `?×${r.reps}`)).join(", ");
}

/** Typed warm-up rows read back ("bar" is the 20 kg bar, as the reader reads it); null when a row doesn't read. */
export function parseWarmupRows(text: string): Array<{ kg: number | null; pct: number | null; reps: number }> | null {
  const rows: Array<{ kg: number | null; pct: number | null; reps: number }> = [];
  for (const part of text.split(/[;\n]+|,(?!\d{1,2}\s*[x×*])|(?<=[x×*]\s*\d{1,2}),/)) {
    const t = part.trim().toLowerCase();
    if (!t) continue;
    const m = /^(bar|empty bar|\d{1,3}(?:[.,]\d{1,2})?)\s*(%|kg)?\s*[x×*]\s*(\d{1,2})$/.exec(t);
    if (!m) return null;
    const reps = Number(m[3]);
    if (m[1] === "bar" || m[1] === "empty bar") rows.push({ kg: 20, pct: null, reps });
    else {
      const n = Number(m[1].replace(",", "."));
      rows.push(m[2] === "%" ? { kg: null, pct: n, reps } : { kg: n, pct: null, reps });
    }
  }
  return rows.length ? rows : null;
}

/** What the boxes start with. */
export function fixStart(f: Pick<Fact, "kind" | "lift" | "data">): FixValues {
  const d: any = f.data ?? {};
  switch (f.kind) {
    case "training": {
      // a weight whose unit couldn't be told is shown as written, with no unit picked
      const unitless = d.loadKg == null && d.load != null;
      return { load: unitless ? s(d.load) : s(d.loadKg), unit: unitless ? s(d.unit) : "kg", reps: s(d.reps), rpe: s(d.rpe) };
    }
    case "attempt_plan":
      return { opener: s(d.opener), second: s(d.second), third: s(d.third), lift: s(f.lift) };
    case "warmup":
      return { rows: warmupText(d.rows), lift: s(f.lift) };
    case "meet":
      return { squat: s(d.squat), bench: s(d.bench), deadlift: s(d.deadlift), bodyweightKg: s(d.bodyweightKg) };
    case "bodyweight":
      return { kg: s(d.kg) };
    case "equipment":
      return { rackHeight: s(d.rackHeight), safety: s(d.safety), footBlocks: s(d.footBlocks) };
    case "risk":
      return { status: s(d.status || "current"), text: s(d.text) };
    default:
      return { text: s(d.text) };
  }
}

export type FixPatch = { data: Record<string, unknown>; lift?: Lift } | { problem: string } | null;

const changed = (a: string | undefined, b: string | undefined) => (a ?? "").trim() !== (b ?? "").trim();
const blankable = (v: string) => (v.trim() === "" ? null : v.trim());

/**
 * The correction to send: only the fields the coach changed (`extra` adds a
 * choice made with a button, like Done / Prescribed). Null when nothing
 * changed; `problem` when what's typed can't be sent as it is.
 */
export function fixPatch(f: Pick<Fact, "kind" | "lift" | "data">, start: FixValues, now: FixValues, extra: Record<string, unknown> = {}): FixPatch {
  const data: Record<string, unknown> = { ...extra };
  let lift: Lift | undefined;
  switch (f.kind) {
    case "training": {
      const unitless = (f.data as any)?.loadKg == null && (f.data as any)?.load != null;
      if (changed(start.load, now.load) || changed(start.unit, now.unit)) {
        if (!now.load?.trim()) data.loadKg = null;
        else if (now.unit === "kg" && !unitless) data.loadKg = now.load.trim();
        else if (now.unit === "kg" || now.unit === "lb") Object.assign(data, { load: now.load.trim(), unit: now.unit });
        else return { problem: "Pick kg or lb for that weight" };
      }
      if (changed(start.reps, now.reps) && now.reps?.trim()) data.reps = now.reps.trim();
      if (changed(start.rpe, now.rpe)) data.rpe = blankable(now.rpe ?? "");
      break;
    }
    case "attempt_plan":
      for (const k of ["opener", "second", "third"]) if (changed(start[k], now[k])) data[k] = blankable(now[k] ?? "");
      if (changed(start.lift, now.lift) && (now.lift === "squat" || now.lift === "bench" || now.lift === "deadlift")) lift = now.lift;
      break;
    case "warmup":
      if (changed(start.rows, now.rows)) {
        const rows = parseWarmupRows(now.rows ?? "");
        if (!rows) return { problem: "Write the warm-ups like 20×5, 60×3, 80%×1" };
        data.rows = rows;
      }
      if (changed(start.lift, now.lift) && (now.lift === "squat" || now.lift === "bench" || now.lift === "deadlift")) lift = now.lift;
      break;
    case "meet":
      for (const k of ["squat", "bench", "deadlift", "bodyweightKg"]) if (changed(start[k], now[k])) data[k] = blankable(now[k] ?? "");
      break;
    case "bodyweight":
      if (changed(start.kg, now.kg)) data.kg = now.kg?.trim() ?? "";
      break;
    case "equipment":
      for (const k of ["rackHeight", "safety", "footBlocks"]) if (changed(start[k], now[k])) data[k] = now[k]?.trim() ?? "";
      break;
    case "risk":
      if (changed(start.status, now.status)) data.status = now.status;
      if (changed(start.text, now.text) && now.text?.trim()) data.text = now.text.trim();
      break;
    default:
      if (changed(start.text, now.text)) {
        if (!now.text?.trim()) return { problem: "Say what it should read, or dismiss it" };
        data.text = now.text.trim();
      }
  }
  if (!Object.keys(data).length && !lift) return null;
  return lift ? { data, lift } : { data };
}
