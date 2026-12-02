/**
 * Rules for the newer native form question types (pure, tested in
 * form-fields-extra.test.ts): time, slider, signature, acknowledgement,
 * image (photos), exercise and sets. Kept apart from form-fields.ts so the
 * shared answer readers stay small.
 *
 * Stored like the rest: a time and an exercise as text, a slider as a number,
 * a signature / acknowledgement as {agreed, name?, image?, at} and a sets
 * table as [{label, weight, unit, reps, rpe}] in value_json, photos as files.
 */

export type SignatureValue = { agreed: true; name?: string; image?: string | null; at: string };
export type SetRow = { label?: string; weight?: string; unit: "kg" | "lb"; reps?: string; rpe?: string };

export type SliderSpec = { min: number; max: number; step: number; minLabel: string | null; maxLabel: string | null };

const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : d);

export function sliderSpec(validation: Record<string, unknown> | null | undefined): SliderSpec {
  const v = validation ?? {};
  let min = num(v.min, 1);
  let max = num(v.max, 10);
  if (max <= min) { min = 1; max = 10; }
  const step = Math.max(0.1, Math.min(num(v.step, 1), max - min));
  const label = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : null);
  return { min, max, step, minLabel: label(v.min_label), maxLabel: label(v.max_label) };
}

/** A slider value kept in range and on its step. */
export function clampSlider(n: number, s: SliderSpec): number {
  if (!Number.isFinite(n)) return s.min;
  const snapped = Math.round((n - s.min) / s.step) * s.step + s.min;
  return Math.min(s.max, Math.max(s.min, Number(snapped.toFixed(4))));
}

export function emptySetRow(unit: "kg" | "lb"): SetRow {
  return { unit, weight: "", reps: "", rpe: "" };
}

/** The rows on screen: what's saved, else the question's starting rows (validation.rows, 1–12). */
export function setRowsFor(value: unknown, validation: Record<string, unknown> | null | undefined, unit: "kg" | "lb"): SetRow[] {
  if (Array.isArray(value) && value.length) {
    return value.map((r: any) => ({
      label: typeof r?.label === "string" ? r.label : undefined,
      weight: r?.weight == null ? "" : String(r.weight),
      unit: r?.unit === "lb" ? "lb" : r?.unit === "kg" ? "kg" : unit,
      reps: r?.reps == null ? "" : String(r.reps),
      rpe: r?.rpe == null ? "" : String(r.rpe),
    }));
  }
  const n = Math.max(1, Math.min(12, Math.round(num(validation?.rows, 1))));
  const label = typeof validation?.row_label === "string" ? validation.row_label : undefined;
  return Array.from({ length: n }, () => ({ ...emptySetRow(unit), ...(label ? { label } : {}) }));
}

/** Whether a newer question type has an answer (required checks). Null for types this file doesn't own. */
export function extraAnswered(type: string, value: unknown, fileCount: number): boolean | null {
  switch (type) {
    case "image":
      return fileCount > 0;
    case "signature":
      return !!value && typeof value === "object" && typeof (value as any).name === "string" && (value as any).name.trim() !== "";
    case "acknowledgement":
      return !!value && typeof value === "object" && (value as any).agreed === true;
    case "sets":
      return Array.isArray(value) && value.some((r: any) => [r?.weight, r?.reps, r?.rpe].some((x) => x != null && String(x).trim() !== ""));
    case "slider":
      return value !== "" && value != null && Number.isFinite(Number(value));
    case "time":
    case "exercise":
      return typeof value === "string" && value.trim() !== "";
    default:
      return null;
  }
}

/** One line for a newer type's answer (summaries, the chat card, the AI). Null for types this file doesn't own. */
export function extraAnswerText(type: string, json: unknown): string | null {
  if (type === "signature" || type === "acknowledgement") {
    if (!json || typeof json !== "object") return "";
    const j = json as any;
    if (typeof j.name === "string" && j.name.trim()) return `Signed by ${j.name.trim()}`;
    return j.agreed ? "Agreed" : "";
  }
  if (type === "sets") {
    if (!Array.isArray(json)) return "";
    return json
      .map((r: any) => {
        const w = r?.weight != null && String(r.weight).trim() !== "" ? `${r.weight}${r.unit ? ` ${r.unit}` : ""}` : "";
        const reps = r?.reps != null && String(r.reps).trim() !== "" ? `${w ? "× " : ""}${r.reps}${w ? "" : " reps"}` : "";
        const rpe = r?.rpe != null && String(r.rpe).trim() !== "" ? `@ ${r.rpe}` : "";
        return [w, reps, rpe].filter(Boolean).join(" ");
      })
      .filter(Boolean)
      .join(", ");
  }
  return null;
}
