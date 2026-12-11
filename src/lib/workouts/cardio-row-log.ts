/**
 * Logging the day's cardio from outside the logger (the Workouts tab's quick
 * cardio sheet) when it's the workout's own cardio row (workout-cardio.ts).
 *
 * The workout row is the source of truth on a training day: its set is what
 * the logger, the Workouts card's progress and the recap read, and the
 * database turns it into the day's `cardio_completions` row
 * (`pl_row_results_cardio_done`). So a quick log writes that set, exactly as
 * the logger's quick confirm / typed time does, never the completion alone
 * (which would leave the workout saying the cardio is still to do).
 *
 * What the set can't hold (heart rate, steps, speed, incline, notes) goes onto
 * the completion the database just wrote, only when it exists (never a second
 * completion for a date the workout doesn't resolve to).
 */
import { parseDistanceInput, isDistanceUnit } from "@/lib/running/run-log";

export type CardioRowRef = { rowId: string; dayId: string };

/** What the quick sheet's form says (typed text; blanks are unknown). */
export type CardioRowEntry = {
  minutes: number | null;
  calories: number | null;
  rpe: number | null;
  distance: string;
  distanceUnit: string;
};

/**
 * The set written for the cardio row. `planned` minutes for "Done as planned";
 * an entry for typed details (a blank time still logs it: done, time unknown,
 * and the database then counts the plan's minutes, as it does in the logger).
 */
export function cardioRowSetPayload(
  clientId: string,
  rowId: string,
  input: { planned: number | null } | { entry: CardioRowEntry },
  now: string = new Date().toISOString(),
): Record<string, unknown> {
  const base = { client_id: clientId, row_id: rowId, set_index: 1, completed_at: now, timer_completed_at: now };
  if ("planned" in input) {
    const secs = input.planned != null && input.planned > 0 ? Math.round(input.planned * 60) : null;
    return { ...base, completed_duration_seconds: secs, completion_method: "prescribed_quick_confirm" };
  }
  const e = input.entry;
  const unit = isDistanceUnit(e.distanceUnit) ? e.distanceUnit : null;
  const meters = unit && e.distance.trim() ? parseDistanceInput(e.distance, unit) : null;
  return {
    ...base,
    completed_duration_seconds: e.minutes != null && e.minutes > 0 ? Math.round(e.minutes * 60) : null,
    completion_method: "manual_entry",
    actual_calories: e.calories != null ? Math.round(e.calories) : null,
    actual_rpe: e.rpe != null ? String(e.rpe) : null,
    actual_rpe_num: e.rpe,
    actual_distance_m: meters,
    actual_distance_unit: meters != null ? unit : null,
  };
}

/** Write the cardio row's set (the database marks the day's cardio done from it). */
export async function logCardioRowSet(db: any, payload: Record<string, unknown>): Promise<void> {
  const { error } = await db.from("pl_row_results").upsert(payload, { onConflict: "client_id,row_id,set_index" });
  if (error) throw error;
}

/** Undo: the row's sets go, and with them the completion the database made from them. */
export async function clearCardioRowSets(db: any, clientId: string, rowId: string): Promise<void> {
  const { error } = await db.from("pl_row_results").delete().eq("client_id", clientId).eq("row_id", rowId);
  if (error) throw error;
}

/** The details a set can't carry, onto the completion the row's set made (if that date has one). */
export async function addCardioCompletionExtras(
  db: any,
  key: { client_id: string; cardio_target_id: string; completed_date: string },
  extras: Record<string, unknown>,
): Promise<void> {
  const fields = Object.fromEntries(Object.entries(extras).filter(([, v]) => v !== undefined));
  if (!Object.keys(fields).length) return;
  const { error } = await db
    .from("cardio_completions")
    .update(fields)
    .eq("client_id", key.client_id)
    .eq("cardio_target_id", key.cardio_target_id)
    .eq("completed_date", key.completed_date);
  if (error) throw error;
}
