/**
 * One workout pasted or uploaded into the logger (Smart Import, Dec 12 2026):
 * the program importer's own parser reads it on the phone (no AI, no
 * credits), and each exercise keeps the numbers it was written with. A number
 * the source doesn't give is left empty for the person to fill in, never
 * guessed. Pure.
 */
import { parseSource } from "./parse";
import { exerciseNote } from "./review";
import type { ImportedExercise, SourceDoc, WeightUnit } from "./types";

export const MAX_WORKOUT_EXERCISES = 20;

export type PastedDay = { title: string; exercises: ImportedExercise[] };

/** The days in what was pasted (one for a single workout), each with what it lists. */
export function pastedDays(doc: SourceDoc): { days: PastedDay[]; unit: WeightUnit | null } {
  const { program } = parseSource(doc);
  const weeks = program.blocks.flatMap((b) => b.weeks);
  const many = weeks.length > 1;
  const days: PastedDay[] = [];
  weeks.forEach((w, wi) =>
    w.days.forEach((d, di) => {
      if (!d.exercises.length) return;
      const title = d.title?.trim() || `Day ${di + 1}`;
      days.push({ title: many ? `${w.label?.trim() || `Week ${wi + 1}`} · ${title}` : title, exercises: d.exercises.slice(0, MAX_WORKOUT_EXERCISES) });
    }),
  );
  return { days, unit: program.unit };
}

/** What a row needs before it can go in: a library exercise, its sets and its reps. */
export function rowMissing(x: { exerciseId: string | null; sets: number | null; reps: string | null }): "exercise" | "numbers" | null {
  if (!x.exerciseId) return "exercise";
  if (!x.sets || x.sets < 1 || x.sets > 20 || !x.reps?.trim()) return "numbers";
  return null;
}

/** One exercise as a row of the workout, in the shape the program rows are written from. */
export function toWorkoutRow(
  e: ImportedExercise,
  x: { exerciseId: string; sets: number; reps: string },
  unit: WeightUnit | null,
): Record<string, unknown> & { exercise_id: string; sets: number; reps: string } {
  return {
    exercise_id: x.exerciseId,
    sets: x.sets,
    reps: x.reps.trim(),
    rpe: e.rpe,
    rir: e.rpe ? null : e.rir,
    load: e.pct != null ? null : e.load,
    unit: e.pct != null || e.load == null ? null : (e.unit ?? unit ?? "lb"),
    pct: e.pct,
    pct_of: e.pct != null ? e.pct_of ?? "1rm" : null,
    rest_seconds: e.rest_seconds,
    tempo: e.tempo,
    notes: exerciseNote(e).text,
  };
}

/** "3 × 5 · 225 lb · RPE 8": what a row prescribes, as written. */
export function rowSummary(e: ImportedExercise, unit: WeightUnit | null): string {
  const parts: string[] = [];
  if (e.sets || e.reps) parts.push(`${e.sets ?? "?"} × ${e.reps ?? "?"}`);
  if (e.pct != null) parts.push(`${e.pct}%${e.pct_of === "top_set" ? " of top set" : ""}`);
  else if (e.load != null) parts.push(`${e.load} ${e.unit ?? unit ?? "lb"}`);
  if (e.rpe) parts.push(`RPE ${e.rpe}`);
  else if (e.rir) parts.push(`${e.rir} RIR`);
  return parts.join(" · ");
}
