import { useQuery } from "@tanstack/react-query";
import { displayExerciseName } from "@/lib/exercise-display-name";
import { movementFamilyStyle, resolveMovementFamily } from "@/lib/exercise-family";
import { ExerciseOrderBadge } from "@/components/exercise-order-badge";
import { Check, Circle, CircleDot, Clock, RefreshCw } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { derivePurposeLabels, purposeLabelBadgeClass, purposeLabelText } from "@/lib/exercise-metadata";
import { computeWorkoutProgress } from "@/lib/workout-progress";
import { WorkoutProgressRing } from "@/components/workout/shared/workout-progress-ring";
import { resolveEstimatedWorkoutMinutes } from "@/lib/workout-estimate";
import { errorMessage } from "@/lib/error-message";

/**
 * Read-only inline preview of a workout day. Shows exercise order,
 * classification chip, prescribed sets/reps/RPE, a small completion
 * indicator, and up to a handful of completed-set lines.
 *
 * Reused across coaching-client surfaces (WorkoutListCard,
 * WorkoutsExperience DayCard) so client and coach/admin views stay
 * synchronized. Do NOT expand this into an editor — the full
 * logging experience remains the WorkoutDayView route.
 */

type Row = {
  id: string;
  sort_order: number | null;
  exercise_name_override: string | null;
  purpose_label: string | null;
  time_profile: string | null;
  sets: number | null;
  rest_seconds?: number | null;
  estimated_seconds_override?: number | null;
  reps_text: string | null;
  rpe: number | string | null;
  load_kg: number | null;
  load_lb: number | null;
  measurement_type: string | null;
  card_color: string | null;
  movement_family: string | null;
  exercise_id: string | null;
  exercises:
    | {
        name: string | null;
        competition_lift_type?: string | null;
        is_competition_lift?: boolean | null;
        exercise_category?: string | null;
        movement_family?: string | null;
      }
    | null;
};

type Result = {
  row_id: string;
  set_index: number | null;
  actual_load: number | null;
  actual_load_unit: "kg" | "lb" | null;
  actual_reps: number | null;
  actual_rpe: number | string | null;
  actual_rir: number | string | null;
  completed_duration_seconds: number | null;
};

function formatSetLine(set: Result, kind: string | null): string {
  const rpeSuffix =
    set.actual_rpe != null && set.actual_rpe !== ""
      ? ` @${set.actual_rpe}`
      : set.actual_rir != null && set.actual_rir !== ""
        ? ` RIR ${set.actual_rir}`
        : "";
  if (kind === "time" || (set.completed_duration_seconds != null && set.actual_reps == null && set.actual_load == null)) {
    const s = Number(set.completed_duration_seconds ?? 0);
    if (s >= 60) {
      const m = Math.floor(s / 60);
      const r = s % 60;
      return r ? `${m}m ${r}s${rpeSuffix}` : `${m}m${rpeSuffix}`;
    }
    return `${s} sec${rpeSuffix}`;
  }
  const load = set.actual_load;
  const unit = set.actual_load_unit ?? "lb";
  const reps = set.actual_reps ?? 0;
  if (load == null || Number(load) <= 0) {
    return `${reps} rep${reps === 1 ? "" : "s"}${rpeSuffix}`;
  }
  return `${load} ${unit} × ${reps}${rpeSuffix}`;
}

function prescribedLine(row: Row): string | null {
  const parts: string[] = [];
  if (row.sets && row.reps_text) parts.push(`${row.sets} × ${row.reps_text}`);
  else if (row.sets) parts.push(`${row.sets} sets`);
  else if (row.reps_text) parts.push(row.reps_text);
  const load =
    row.load_kg != null ? `${row.load_kg} kg` : row.load_lb != null ? `${row.load_lb} lb` : null;
  if (load) parts.push(load);
  if (row.rpe != null && row.rpe !== "") parts.push(`RPE ${row.rpe}`);
  return parts.length ? parts.join(" | ") : null;
}

export function InlineWorkoutPreview({
  dayId,
  clientId,
  enabled = true,
  estimatedMinutes,
  scheduledWorkoutId,
  maxSetsShown = 6,
}: {
  dayId: string;
  clientId: string;
  enabled?: boolean;
  /** Explicit estimate from the day/block (canonical fields). When omitted,
   *  falls back to the deterministic row-based estimator. */
  estimatedMinutes?: number | null;
  /**
   * Show only the sets logged for THIS scheduled instance (the same day can
   * be on the calendar more than once). A string scopes to that instance,
   * null to the legacy no-instance sets, the same rule the workout logger
   * uses. Omitted: all of the client's sets for the day (older callers).
   */
  scheduledWorkoutId?: string | null;
  /** Logged set lines shown per exercise. */
  maxSetsShown?: number;
}) {
  // CANONICAL structure query. The exercise list renders from this alone —
  // logged sets are an optional overlay so a results failure can never keep
  // the preview from opening.
  const rowsQuery = useQuery({
    queryKey: ["inline-workout-preview-rows", dayId],
    enabled: enabled && !!dayId,
    staleTime: 60_000,
    retry: 1,
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const rowsRes = await supabase
        .from("pl_exercise_rows")
        .select(
          "id, sort_order, exercise_name_override, purpose_label, time_profile, sets, rest_seconds, estimated_seconds_override, reps_text, rpe, load_kg, load_lb, measurement_type, card_color, movement_family, exercise_id, exercises(name, competition_lift_type, is_competition_lift, exercise_category, movement_family)",
        )
        .eq("day_id", dayId)
        .order("sort_order", { ascending: true });
      if (rowsRes.error) throw rowsRes.error;
      return ((rowsRes.data ?? []) as unknown) as Row[];
    },
  });

  const rowIds = (rowsQuery.data ?? []).map((r) => r.id);
  const rowIdsKey = rowIds.join(",");

  // OPTIONAL overlay: the client's logged sets. Keeps previous data while
  // refetching (logging a set invalidates it) so the list never blanks out.
  const resultsQuery = useQuery({
    queryKey: ["inline-workout-preview-results", dayId, clientId, rowIdsKey, scheduledWorkoutId === undefined ? "any" : scheduledWorkoutId],
    enabled: enabled && !!clientId && rowIds.length > 0,
    staleTime: 10_000,
    retry: 1,
    placeholderData: (prev) => prev,
    queryFn: async () => {
      let q = supabase
        .from("pl_row_results")
        .select(
          "row_id, set_index, actual_load, actual_load_unit, actual_reps, actual_rpe, actual_rir, completed_duration_seconds",
        )
        .eq("client_id", clientId)
        .in("row_id", rowIds);
      if (scheduledWorkoutId) q = q.eq("scheduled_workout_id", scheduledWorkoutId);
      else if (scheduledWorkoutId === null) q = q.is("scheduled_workout_id", null);
      const resultsRes = await q.order("set_index", { ascending: true });
      if (resultsRes.error) throw resultsRes.error;
      return ((resultsRes.data ?? []) as unknown) as Result[];
    },
  });

  const resultsByRow = new Map<string, Result[]>();
  for (const r of resultsQuery.data ?? []) {
    const list = resultsByRow.get(r.row_id) ?? [];
    list.push(r);
    resultsByRow.set(r.row_id, list);
  }
  const resultsFailed = resultsQuery.isError;

  if (!enabled) return null;
  // Only a true first load (no cached structure at all) shows the skeleton.
  if (!rowsQuery.data && rowsQuery.isPending) {
    return (
      <div className="space-y-2 rounded-lg border border-border/60 bg-background/60 p-2.5">
        <div className="h-8 w-40 jf-skeleton rounded bg-muted" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="space-y-1.5 px-1.5 py-1.5">
            <div className="h-3.5 w-2/3 jf-skeleton rounded bg-muted" />
            <div className="h-3 w-1/3 jf-skeleton rounded bg-muted/70" />
          </div>
        ))}
        <span className="sr-only">Loading exercises…</span>
      </div>
    );
  }
  if (!rowsQuery.data && rowsQuery.isError) {
    const reason = errorMessage(rowsQuery.error);
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
        <span className="truncate">
          Couldn't load exercises{reason ? `: ${reason}` : "."}
        </span>
        <button
          type="button"
          onClick={() => rowsQuery.refetch()}
          className="inline-flex items-center gap-1 rounded-md border border-destructive/40 px-2 py-1 font-semibold hover:bg-destructive/10"
        >
          <RefreshCw className="h-3 w-3" /> Retry
        </button>
      </div>
    );
  }
  const rows = rowsQuery.data ?? [];
  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-border/60 bg-muted/20 p-3 text-xs text-muted-foreground">
        No exercises programmed yet.
      </div>
    );
  }

  const allResults: Result[] = [];
  resultsByRow.forEach((list) => list.forEach((r) => allResults.push(r)));
  const progress = computeWorkoutProgress(
    rows.map((r) => ({ id: r.id, sets: r.sets })),
    allResults.map((r) => ({
      row_id: r.row_id,
      actual_reps: r.actual_reps,
      actual_load: r.actual_load,
      completed_duration_seconds: r.completed_duration_seconds,
    })),
  );
  const purposeLabels = derivePurposeLabels(rows as any[], (r: any) => r.exercises ?? null);
  const estMin =
    estimatedMinutes != null && estimatedMinutes > 0
      ? estimatedMinutes
      : resolveEstimatedWorkoutMinutes({ rows: rows as any[] });

  return (
    <div className="space-y-2 rounded-lg border border-border/60 bg-background/60 p-2.5">
      <div className="flex items-center gap-3 border-b border-border/50 px-1 pb-2">
        <WorkoutProgressRing pct={progress.pct} status={progress.status} size={40} />
        <div className="min-w-0">
          <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            Workout Progress
          </div>
          <div className="text-[12px] font-semibold tabular-nums text-foreground">
            {resultsFailed
              ? "Progress unavailable"
              : `${progress.completedSets} of ${progress.prescribedSets} Sets Completed`}
          </div>
          {estMin != null && (
            <div
              className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-medium text-muted-foreground"
              data-testid="workout-est-duration"
            >
              <Clock className="h-3 w-3" /> Estimated duration · {estMin} min
            </div>
          )}
        </div>
      </div>
      {rows.map((row, i) => {
        const results = (resultsByRow.get(row.id) ?? []).filter(
          (r) =>
            (r.actual_reps != null && Number(r.actual_reps) > 0) ||
            (r.actual_load != null && Number(r.actual_load) > 0) ||
            (r.completed_duration_seconds != null && Number(r.completed_duration_seconds) > 0),
        );
        const prescribedSets = Math.max(1, Number(row.sets) || 1);
        const loggedCount = results.length;
        const isComplete = loggedCount >= prescribedSets;
        const isPartial = loggedCount > 0 && !isComplete;
        const label = purposeLabels[i];
        const chip = label && label.trim() ? { label: purposeLabelText(label), tone: purposeLabelBadgeClass(label) } : null;
        const name = displayExerciseName(row);
        const family = resolveMovementFamily(row.exercises, row.movement_family);
        const prescribed = prescribedLine(row);
        return (
          <div
            key={row.id}
            className="relative flex gap-2.5 overflow-hidden rounded-md border border-transparent py-1.5 pl-3 pr-1.5 hover:border-border/50"
          >
            <div
              className={cn("absolute inset-y-1 left-0 w-1 rounded-full", movementFamilyStyle(family).stripe)}
              aria-hidden
            />
            <div className="mt-0.5 shrink-0" aria-hidden>
              {isComplete ? (
                <Check className="h-4 w-4 text-emerald-500" />
              ) : isPartial ? (
                <CircleDot className="h-4 w-4 text-amber-500" />
              ) : (
                <Circle className="h-4 w-4 text-muted-foreground/60" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {chip && (
                  <span
                    className={cn(
                      "rounded-sm border px-1 py-px text-[10px] font-medium",
                      chip.tone,
                    )}
                  >
                    {chip.label}
                  </span>
                )}
                <ExerciseOrderBadge position={i + 1} family={family} size="sm" tone="neutral" />
                <span className="truncate text-[13px] font-semibold">{name}</span>
              </div>
              {prescribed && (
                <div className="mt-0.5 text-[11px] text-muted-foreground">{prescribed}</div>
              )}
              {loggedCount > 0 && (
                <div className="mt-1 space-y-0.5">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    {loggedCount} of {prescribedSets} sets completed
                  </div>
                  {results.slice(0, maxSetsShown).map((s, idx) => (
                    <div
                      key={`${s.row_id}-${s.set_index ?? idx}`}
                      className="text-[12px] tabular-nums text-foreground/90"
                    >
                      {formatSetLine(s, row.measurement_type)}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}