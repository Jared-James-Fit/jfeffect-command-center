/**
 * Where a Nutrition Update plan (or a coach's update of one) is while it's
 * written, from the run's own record (`nutrition_ai_plans.progress`: the
 * answers it already has and the call it's waiting on), never a timer. The
 * time left is only from measured past calls of the same step (ai_call_log),
 * and only when every step still to come has been measured. Pure.
 */
import { typicalDuration, type TaskStep } from "@/lib/tasks/task-model";

type Progress = {
  kind?: "plan" | "update";
  targetsPrompt?: string;
  calls?: Record<string, unknown>;
  pending?: Record<string, { at?: number; startedAt?: number } | undefined>;
} | null | undefined;

export type NutritionRun = {
  steps: TaskStep[];
  /** When the step being worked on started (its call was sent), for the time left. */
  startedAt: string | null;
  /** The measured usual length of what's left, from the current step's start (null when any of it isn't measured). */
  typicalMs: number | null;
};

const PLAN_STEPS = [
  { key: "read", label: "Reading their answers and records", call: null },
  { key: "targets", label: "Setting the targets", call: "targets" },
  { key: "meals", label: "Writing the meal plan", call: "meals" },
  { key: "check", label: "Checking allergies, meal prep and totals", call: null },
] as const;

const UPDATE_STEPS = [
  { key: "read", label: "Reading the plan and your instructions", call: null },
  { key: "targets", label: "Updating the targets", call: "update_targets" },
  { key: "meals", label: "Updating the meal plan", call: "update_meals" },
  { key: "check", label: "Checking it against what's on file", call: null },
] as const;

const iso = (ms: number | undefined | null) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : null);

/**
 * `status`: the plan row's (pending = queued, generating = being written).
 * `samples`: measured call lengths (ms) by call key ("targets", "meals"…).
 * `update`: a coach's "Change something" rather than a whole plan.
 */
export function nutritionRun(status: string | null | undefined, progress: Progress, samples: Record<string, number[]> = {}, update = false): NutritionRun | null {
  if (status !== "pending" && status !== "generating") return null;
  const defs = update || progress?.kind === "update" ? UPDATE_STEPS : PLAN_STEPS;
  const calls = progress?.calls ?? {};
  const pending = progress?.pending ?? {};
  const doneOf = (d: (typeof defs)[number]): boolean => {
    if (d.key === "read") return !!progress?.targetsPrompt || Object.keys(calls).length > 0 || Object.keys(pending).length > 0;
    if (d.call) {
      // an update that only changes the meals never asks for targets: past it once the meals are under way
      if (d.key === "targets" && (update || progress?.kind === "update") && !calls[d.call] && (calls.update_meals || pending.update_meals)) return true;
      return !!calls[d.call];
    }
    return false;
  };
  let current = defs.findIndex((d) => !doneOf(d));
  if (current < 0) current = defs.length - 1;
  const queued = status === "pending" && current === 0;
  const steps: TaskStep[] = defs.map((d, i) => ({
    key: d.key,
    label: i === current && queued ? "Waiting to start" : d.label,
    state: i < current ? "done" : i === current ? "working" : "pending",
    startedAt: i === current && d.call ? iso(pending[d.call]?.at ?? pending[d.call]?.startedAt) : null,
    doneAt: null,
  }));
  const cur = defs[current];
  const startedAt = cur.call ? iso(pending[cur.call]?.at ?? pending[cur.call]?.startedAt) : null;
  // The time left: only the model calls are measured; reading and checking are seconds.
  let typicalMs: number | null = null;
  if (startedAt) {
    let total = 0;
    for (const d of defs.slice(current)) {
      if (!d.call) continue;
      const t = typicalDuration(samples[d.call] ?? []);
      if (t == null) {
        total = NaN;
        break;
      }
      total += t;
    }
    typicalMs = Number.isFinite(total) && total > 0 ? total : null;
  }
  return { steps, startedAt, typicalMs };
}

export const NUTRITION_CALL_KEYS = ["targets", "meals", "update_targets", "update_meals"] as const;
