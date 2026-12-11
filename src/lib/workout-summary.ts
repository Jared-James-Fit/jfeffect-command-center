// Auto-derive a workout summary from logged set results and the prescription.

import { formatDuration } from "@/lib/duration";
import { displayExerciseName } from "@/lib/exercise-display-name";
import { planCheck, type PlanCheck } from "@/lib/workouts/plan-vs-actual";
import { isPlanCardioRow } from "@/lib/workouts/workout-cardio";

export type SummaryRow = {
  id: string;
  sets?: number | null;
  exercises?: { id?: string | null; name?: string | null } | null;
  exercise_name_override?: string | null;
  /** Row was explicitly marked as skipped. Doesn't count against completion. */
  skipped?: boolean | null;
  is_optional?: boolean | null;
  /** The day's cardio (the cardio plan's row): done any time that day, so not logged yet is never missed. */
  cardio_target_id?: string | null;
  /** Present for timed exercises (planks, holds, cardio). */
  measurement_type?: string | null;
  tracking_type?: string | null;
};

export type SummaryResult = {
  row_id: string;
  set_index?: number | null;
  actual_load: number | null;
  actual_reps: number | null;
  actual_load_unit: "kg" | "lb" | null;
  actual_rpe: number | null;
  completed_at: string | null;
  /** Set duration for timed exercises. A set counts as completed when >0. */
  completed_duration_seconds?: number | null;
  /** external | bodyweight | assisted — only external load counts as tonnage. */
  load_type?: string | null;
  is_bodyweight?: boolean | null;
  /** false = explicitly a warm-up (excluded from tonnage). */
  is_working_set?: boolean | null;
};

/**
 * Tonnage rule shared with the server records (workout_records RPC):
 * completed, reps > 0, external load > 0, not a warm-up. Assisted
 * (assistance kg) and bodyweight sets never count as lifted weight.
 */
export function countsTowardTonnage(r: Pick<SummaryResult, "actual_load" | "actual_reps" | "completed_at" | "load_type" | "is_bodyweight" | "is_working_set">): boolean {
  if (r.completed_at === null) return false;
  if ((r.load_type ?? "external") !== "external" || r.is_bodyweight) return false;
  if (r.is_working_set === false) return false;
  return Number(r.actual_load ?? 0) > 0 && Number(r.actual_reps ?? 0) > 0;
}

const KG_PER_LB = 0.45359237;
const LB_PER_KG = 1 / KG_PER_LB;

function toUnit(load: number, from: "kg" | "lb" | null | undefined, to: "kg" | "lb"): number {
  if (!from || from === to) return load;
  return from === "kg" ? load * LB_PER_KG : load * KG_PER_LB;
}

export type WorkoutSummary = {
  displayUnit: "kg" | "lb";
  prescribedSets: number;
  completedSets: number;
  /** Working sets credited against each required exercise’s own prescription. */
  creditedSets?: number;
  completionPct: number;
  totalReps: number;
  totalLifted: number;          // in displayUnit
  totalLiftedFmt: string;       // "18,450 lb"
  exercisesTotal: number;
  exercisesCompleted: number;
  missedExercises: string[];
  /** One actual working set from the first named exercise, available offline too. */
  featuredSet?: { name: string; performance: string };
  timedSeconds?: number;
  avgRpe: number | null;
  score: number;                // 0-100
  /** The workout against its prescription (sets, reps, effort): plan-vs-actual.ts. */
  plan?: PlanCheck;
};

type Opts = {
  displayUnit?: "kg" | "lb";
  hasPain?: boolean;
  hasNote?: boolean;
};

export function computeWorkoutSummary(
  rows: SummaryRow[],
  results: SummaryResult[],
  opts: Opts = {},
): WorkoutSummary {
  const displayUnit = opts.displayUnit ?? "lb";

  const byRow = new Map<string, SummaryResult[]>();
  for (const r of results) {
    if (!byRow.has(r.row_id)) byRow.set(r.row_id, []);
    byRow.get(r.row_id)!.push(r);
  }

  let prescribedSets = 0;
  let completedSets = 0;
  let creditedSets = 0;
  let exercisesTotal = 0;
  let totalReps = 0;
  let totalLifted = 0;
  let timedSeconds = 0;
  let featuredSet: WorkoutSummary["featuredSet"];
  let rpeSum = 0;
  let rpeCount = 0;
  let exercisesCompleted = 0;
  const missedExercises: string[] = [];

  for (const row of rows) {
    // Explicitly skipped rows don't count for or against the score.
    if (row.skipped) continue;
    // A set counts as completed if it has reps logged OR duration logged
    // (timed exercises like planks/holds/cardio don't populate actual_reps).
    const rs = (byRow.get(row.id) ?? []).filter(
      (r) =>
        !!r.completed_at && r.is_working_set !== false &&
        (Number(r.actual_reps ?? 0) > 0 || Number(r.completed_duration_seconds ?? 0) > 0),
    );
    // The day's cardio is done before, after or later that day: not logged yet isn't missed.
    if (isPlanCardioRow(row) && rs.length === 0) continue;
    exercisesTotal += 1;
    const required = !row.is_optional && !isPlanCardioRow(row);
    if (required) {
      const sets = Math.max(1, Number(row.sets) || 1);
      const unique = new Set(rs.map((r, index) => r.set_index ?? `legacy:${index}`));
      prescribedSets += sets;
      creditedSets += Math.min(sets, unique.size);
    }
    if (rs.length > 0) {
      exercisesCompleted += 1;
      for (const r of rs) {
        completedSets += 1;
        const reps = Number(r.actual_reps ?? 0);
        totalReps += reps;
        const seconds = Number(r.completed_duration_seconds ?? 0);
        if (seconds > 0) timedSeconds += seconds;
        const loaded = countsTowardTonnage(r);
        if (!featuredSet && !isPlanCardioRow(row)) {
          const name = displayExerciseName(row, "");
          const performance = loaded
            ? `${r.actual_load} ${r.actual_load_unit ?? displayUnit} × ${reps}`
            : reps > 0 ? `${reps} ${reps === 1 ? "rep" : "reps"}` : formatDuration(seconds);
          if (name && performance) featuredSet = { name, performance };
        }
        const load = Number(r.actual_load ?? 0);
        if (loaded) {
          totalLifted += toUnit(load, r.actual_load_unit, displayUnit) * reps;
        }
        if (r.actual_rpe != null) {
          rpeSum += Number(r.actual_rpe);
          rpeCount += 1;
        }
      }
    } else if (required) {
      const name = displayExerciseName(row);
      missedExercises.push(name);
    }
  }

  const completionPct = prescribedSets > 0
    ? Math.round((creditedSets / prescribedSets) * 100)
    : (exercisesCompleted > 0 ? 100 : 0);

  const totalLiftedRounded = Math.round(totalLifted);

  return {
    displayUnit,
    prescribedSets,
    completedSets,
    creditedSets,
    completionPct,
    totalReps,
    timedSeconds,
    featuredSet,
    totalLifted: totalLiftedRounded,
    totalLiftedFmt: `${totalLiftedRounded.toLocaleString()} ${displayUnit}`,
    exercisesTotal,
    exercisesCompleted,
    missedExercises,
    avgRpe: rpeCount > 0 ? Math.round((rpeSum / rpeCount) * 10) / 10 : null,
    score: completionPct,
    // rows and results carry their prescription and set fields at runtime (full rows)
    plan: planCheck(rows.filter((row) => !row.is_optional) as any, results as any),
  };
}

/** Explain the completion score in the same terms as the prescribed set count. */
export function explainWorkoutScore(
  s: Pick<WorkoutSummary, "score" | "completedSets" | "creditedSets" | "prescribedSets" | "completionPct">,
  o: { pain?: boolean | null; ownRating?: number | null; stars?: boolean } = {},
): string[] {
  const lines = [
    s.prescribedSets > 0
      ? `Prescribed sets logged: ${s.creditedSets ?? Math.min(s.completedSets, s.prescribedSets)} of ${s.prescribedSets} (${s.completionPct}%).`
      : "This workout had no required sets to score.",
    "Each required exercise counts toward its own target. Optional work is tracked separately.",
    "Your prescribed load and effort can vary by session. Pain reports and notes are tracked separately.",
  ];
  if (o.stars !== false) lines.push(o.ownRating ? "Stars: the score out of 5, or your own rating when it's higher." : "Stars: the score out of 5.");
  return lines;
}
