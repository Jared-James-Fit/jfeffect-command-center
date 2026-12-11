/**
 * Post-workout PR collection + "positive takeaway" lines.
 *
 * PRs reuse the exact same detection used by the in-logger trophy badges
 * (`detectSetPR` / `detectAssistedSetPR`) so the celebration screen can never
 * disagree with the set rows. No PR is fabricated — a lift with no history
 * simply produces no PR.
 */
import { recordedLoad } from "@/lib/dual-weight";
import { displayExerciseName } from "@/lib/exercise-display-name";
import { detectAssistedSetPR, detectSetPR } from "./workout-pr";
import type { PreviousLift, PreviousLiftLog } from "./workout-previous-lift";
import { countsTowardTonnage, type SummaryResult, type WorkoutSummary } from "./workout-summary";
import { comparableE1rm } from "@/lib/analytics/strength-read";
import { loggedRpe } from "@/lib/workouts/plan-vs-actual";

export type SessionPR = {
  exerciseName: string;
  reps: number;
  amount: number;
  unit: "kg" | "lb";
  assisted: boolean;
};

type PRRow = {
  id: string;
  exercises?: { name?: string | null } | null;
  exercise_name_override?: string | null;
};

type PRResult = {
  row_id: string;
  actual_reps: number | null;
  actual_load: number | null;
  actual_load_unit: "kg" | "lb" | null;
  completed_at: string | null;
  load_type?: string | null;
  is_bodyweight?: boolean | null;
};

/** Best PR per exercise for the current session. */
export function collectSessionPRs(
  rows: PRRow[],
  results: PRResult[],
  repMaxBestsByRow: Map<string, Map<number, PreviousLiftLog>>,
  assistedBestsByRow: Map<string, Map<number, PreviousLiftLog>>,
  displayUnit: "kg" | "lb",
): SessionPR[] {
  const nameByRow = new Map<string, string>();
  for (const r of rows) {
    nameByRow.set(r.id, displayExerciseName(r));
  }

  const bestByExercise = new Map<string, SessionPR>();
  for (const res of results) {
    if (!res.completed_at) continue;
    const name = nameByRow.get(res.row_id);
    if (!name) continue;
    const loadType = res.load_type ?? (res.is_bodyweight ? "bodyweight" : "external");
    if (loadType === "bodyweight") continue;
    const setInput = {
      reps: res.actual_reps != null ? Number(res.actual_reps) : null,
      load: res.actual_load != null ? Number(res.actual_load) : null,
      loadUnit: res.actual_load_unit === "kg" || res.actual_load_unit === "lb"
        ? res.actual_load_unit
        : displayUnit,
    };
    let pr: SessionPR | null = null;
    if (loadType === "assisted") {
      const bests = assistedBestsByRow.get(res.row_id);
      const hit = bests ? detectAssistedSetPR(setInput, bests, displayUnit) : null;
      if (hit) pr = { exerciseName: name, reps: hit.reps, amount: hit.amount, unit: hit.unit, assisted: true };
    } else {
      const bests = repMaxBestsByRow.get(res.row_id);
      const hit = bests ? detectSetPR(setInput, bests, displayUnit) : null;
      if (hit) pr = { exerciseName: name, reps: hit.reps, amount: hit.amount, unit: hit.unit, assisted: false };
    }
    if (!pr) continue;
    const prev = bestByExercise.get(name);
    if (!prev || pr.amount > prev.amount) bestByExercise.set(name, pr);
  }
  return [...bestByExercise.values()].sort((a, b) => b.amount - a.amount);
}

export function formatPR(pr: SessionPR): string {
  return pr.assisted
    ? `${pr.exerciseName} — ${pr.reps} reps at ${pr.amount} ${pr.unit} less assistance`
    : `${pr.exerciseName} — ${pr.reps}-rep ATPR, +${pr.amount} ${pr.unit}`;
}

export type CardioTakeawayInput = {
  status: "not_started" | "logged" | "skipped";
  minutes?: number | null;
  distance?: number | null;
  distanceUnit?: string | null;
  avgHeartRate?: number | null;
} | null;

/**
 * Up to three short positive/actionable lines. Always returns at least one —
 * showing up is itself the takeaway on a rough day.
 */
export function buildWorkoutTakeaways(
  summary: WorkoutSummary,
  prs: SessionPR[],
  cardio: CardioTakeawayInput = null,
): string[] {
  const out: string[] = [];

  if (prs.length === 1) out.push(`🏆 New ATPR: ${formatPR(prs[0])}.`);
  else if (prs.length > 1) out.push(`🏆 ${prs.length} new ATPRs today — led by ${formatPR(prs[0])}.`);

  if (summary.completionPct >= 100 && summary.prescribedSets > 0) {
    out.push(`✅ Every prescribed set completed (${summary.creditedSets ?? summary.completedSets}/${summary.prescribedSets}).`);
  } else if (summary.completionPct >= 80) {
    out.push(`✅ ${summary.completionPct}% of the plan completed — the important work got done.`);
  }

  if (summary.totalLifted > 0) {
    out.push(`💪 ${summary.totalLiftedFmt} moved across ${summary.completedSets} set${summary.completedSets === 1 ? "" : "s"}.`);
  }

  if (cardio?.status === "logged") {
    out.push(
      cardio.minutes && cardio.minutes > 0
        ? `❤️ Cardio logged — ${cardio.minutes} min in the bank.`
        : "❤️ Prescribed cardio logged.",
    );
  } else if (cardio?.status === "not_started") {
    out.push("❤️ Cardio is still open for today — log it when it's done.");
  }

  if (summary.avgRpe != null && summary.avgRpe >= 8 && out.length < 3) {
    out.push(`🔥 Average RPE ${summary.avgRpe} — you worked close to the top end.`);
  }

  if (out.length === 0) out.push("✅ Session logged. Showing up is the habit that compounds.");
  return out.slice(0, 3);
}
/** A matched, loaded working set can show progress in effort or estimated strength. */
export function recapTrainingDiscovery(
  sets: ReadonlyArray<SummaryResult & {
    normalized_kg?: number | null;
    equipment_id?: string | null;
    mean_concentric_velocity_mps?: number | null;
    velocity_source?: string | null;
    velocity_excluded?: boolean;
  }>,
  previous: ReadonlyMap<string, PreviousLift>,
  phase?: string | null,
) {
  const discoveries = sets.flatMap((set) => {
    const last = previous.get(set.row_id);
    if (!last || last.otherEquipment || last.match !== "exercise_id" || last.reps !== set.actual_reps ||
        (last.equipmentId ?? null) !== (set.equipment_id ?? null) ||
        (phase && last.phase && phase.trim().toLowerCase() !== last.phase.trim().toLowerCase()) ||
        /\b(deload|recovery|taper|rehab)\b/i.test(last.phase ?? "") ||
        (last.loadType ?? "external") !== "external" || !countsTowardTonnage(set)) return [];
    const name = last.exerciseName;
    const reps = Number(set.actual_reps);
    const load = Number(set.normalized_kg);
    const prior = Number(last.normalizedKg);
    const rpe = loggedRpe(set);
    const beforeRpe = loggedRpe({ actual_rpe: last.rpe, actual_rir: last.rir });
    if (!name || !(load > 0 && prior > 0) || rpe == null || beforeRpe == null || beforeRpe < 7) return [];
    const sameLoad = Math.abs(load - prior) <= Math.max(0.15, load * 0.002);
    const speed = Number(set.mean_concentric_velocity_mps);
    const priorSpeed = Number(last.velocity);
    const speedGain = speed - priorSpeed;
    if (sameLoad && !set.velocity_excluded && set.velocity_source === "device" && last.velocitySource === "device" &&
        priorSpeed >= 0.1 && speed <= 2.5 && speedGain >= 0.08 && speedGain / priorSpeed >= 0.12 &&
        Math.abs(rpe - beforeRpe) <= 1) {
      return [{ score: 17, title: "The same load moved faster", value: `+${speedGain.toFixed(2)} m/s`,
        detail: `${name} · ${priorSpeed.toFixed(2)} → ${speed.toFixed(2)} m/s on the same ${reps}-rep set, measured by a velocity device.` }];
    }
    const lighterEffort = beforeRpe - rpe;
    if (sameLoad && lighterEffort >= 1.5) {
      return [{ score: 15 + lighterEffort, title: "Same work, less effort", value: `−${lighterEffort.toFixed(1).replace(/\.0$/, "")} RPE`,
        detail: `${name} · RPE ${beforeRpe} → ${rpe} at the same load for ${reps} ${reps === 1 ? "rep" : "reps"}.` }];
    }
    if (Math.abs(rpe - beforeRpe) > 1) return [];
    const now = comparableE1rm({ load, reps, rpe });
    const then = comparableE1rm({ load: prior, reps, rpe: beforeRpe });
    if (!now || !then || load <= prior) return [];
    const gain = Math.round((now / then - 1) * 100);
    if (gain < 3 || gain > 30) return [];
    const oldLoad = recordedLoad(prior, set.actual_load_unit, "kg").primary;
    const newLoad = recordedLoad(load, set.actual_load_unit, "kg").primary;
    return [{ score: gain, title: "Estimated strength rose", value: `+${gain}%`,
      detail: `${name} · ${oldLoad} → ${newLoad} for ${reps} ${reps === 1 ? "rep" : "reps"} at similar effort.` }];
  });
  return discoveries.sort((a, b) => b.score - a.score)[0] ?? null;
}
