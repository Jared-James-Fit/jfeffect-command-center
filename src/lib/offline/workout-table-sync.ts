// Replays queued workout log writes (sets, timed sets, workout notes) from
// anywhere in the app, not only from inside a workout screen.
//
// Before: the `portal_table_upsert` handler was registered by the workout
// screen and closed over THAT screen's adapter. Two consequences:
//   1. Sets queued while offline didn't sync until a workout screen opened
//      again, while the finished workout (registered app-wide) synced at once,
//      so the completion was scored against a day missing those sets.
//   2. The handler stamped the open workout's scheduled instance on inserts,
//      so a set queued in workout A could be filed under workout B if B was
//      open when the queue drained.
//
// Now each queued write carries its own workout instance (`v: 2`), and the
// handler is registered on import (from __root), so it replays the same write
// the screen would have made, against the workout it was logged in.
// Writes queued by the previous version (no `v`) still need the screen that
// knows their workout: they wait (without counting as failed tries) until a
// workout screen is open, exactly as before.

import { supabase } from "@/integrations/supabase/client";
import { registerQueueHandler, type QueueHandlerResult } from "@/lib/workout-offline-queue";
import type { WorkoutContextAdapter } from "@/lib/workout-context";

const sb = supabase as any;

export const WORKOUT_TABLE_HANDLER = "portal_table_upsert";

type RawAdapter = Pick<WorkoutContextAdapter, "upsertPlRowResultRaw" | "upsertPlExerciseNoteRaw" | "upsertPlDayCompletionRaw">;

export type QueuedTableWrite = {
  table: string;
  id: string | null;
  payload: Record<string, any>;
  /** 2: carries its own workout instance (below), replayable from anywhere. */
  v?: 2;
  /** The screen wrote through its workout adapter (it always does when it has one). */
  viaAdapter?: boolean;
  /** The scheduled workout the write belongs to (null: the day's legacy row). */
  scheduledWorkoutId?: string | null;
};

/** Wrap a queued write with the workout it belongs to, so it replays there and nowhere else. */
export function queuedTableWrite(
  adapter: WorkoutContextAdapter | null | undefined,
  write: { table: string; id: string | null; payload: Record<string, any> },
): QueuedTableWrite {
  return {
    ...write,
    v: 2,
    viaAdapter: !!adapter,
    scheduledWorkoutId: adapter?.ref.scheduledWorkoutId ?? null,
  };
}

/** The open workout screen's adapter: only writes queued by the previous version need it. */
let mountedAdapter: WorkoutContextAdapter | null = null;
export function setMountedWorkoutAdapter(adapter: WorkoutContextAdapter | null) {
  mountedAdapter = adapter;
}
export function clearMountedWorkoutAdapter(adapter: WorkoutContextAdapter | null | undefined) {
  if (mountedAdapter === adapter) mountedAdapter = null;
}

async function adapterFor(p: QueuedTableWrite): Promise<RawAdapter | null | "defer"> {
  if (p.v === 2) {
    if (!p.viaAdapter) return null;
    const { createClientAdapter } = await import("@/lib/workout-context/client-adapter");
    return createClientAdapter({
      kind: "client",
      userId: "",
      ownerId: String(p.payload?.client_id ?? ""),
      scheduledWorkoutId: p.scheduledWorkoutId ?? null,
    });
  }
  // queued before this version: only the screen knows its workout
  return mountedAdapter ?? "defer";
}

export async function replayTableWrite(p: QueuedTableWrite): Promise<QueueHandlerResult> {
  if (!p?.table) return;
  const adapter = await adapterFor(p);
  if (adapter === "defer") return "defer";
  if (adapter) {
    if (p.table === "pl_row_results") {
      await adapter.upsertPlRowResultRaw(p.payload, p.id ?? null);
      return;
    }
    if (p.table === "pl_exercise_notes") {
      await adapter.upsertPlExerciseNoteRaw(p.payload, p.id ?? null);
      return;
    }
    if (p.table === "pl_day_completions") {
      await adapter.upsertPlDayCompletionRaw(p.payload, p.id ?? null);
      return;
    }
  }
  if (p.id) {
    const { error } = await sb.from(p.table).update(p.payload).eq("id", p.id);
    if (error) throw error;
  } else if (p.table === "pl_row_results") {
    const { error } = await sb.from(p.table).upsert(p.payload, { onConflict: "row_id,client_id,set_index" });
    if (error) throw error;
  } else if (p.table === "pl_day_completions") {
    const { error } = await sb.from(p.table).upsert(p.payload, { onConflict: "day_id,client_id" });
    if (error) throw error;
  } else {
    const { error } = await sb.from(p.table).insert(p.payload);
    if (error) throw error;
  }
}

let registered = false;
export function registerWorkoutTableSync() {
  if (registered) return;
  registered = true;
  registerQueueHandler(WORKOUT_TABLE_HANDLER, (p: QueuedTableWrite) => replayTableWrite(p));
}

// Auto-register on module load (idempotent).
registerWorkoutTableSync();
