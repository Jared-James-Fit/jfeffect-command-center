// Phase 3: drain offline workout completions into the durable sync queue.
//
// Phase 2 saved finished-while-offline workouts to localStorage
// (`lov:offline-workout-completions:v1`). This module:
//   1. Registers a queue handler `workout_completion_finish` that calls the
//      idempotent `completeWorkout` server fn. Server-side upsert prevents
//      duplicate completion rows for the same (client, day).
//   2. On boot + on every `online` event, moves each stored completion into
//      `enqueueOfflineWrite()` with a stable id so the existing retry loop
//      drains it. Local store entries are removed only after enqueue (the
//      queue then owns durability + retries).
//
// Status surfaces through the existing `useQueueAggregateStatus` /
// `WorkoutSyncBanner` — no new UI required.

import { supabase } from "@/integrations/supabase/client";
import { completeWorkout } from "@/lib/workout-completion.functions";
import { getSetVideoJobs, isActiveJob } from "@/lib/set-videos/jobs";
import {
  STUCK_AFTER,
  enqueueOfflineWrite,
  getQueueSnapshot,
  registerQueueHandler,
} from "@/lib/workout-offline-queue";
import { WORKOUT_TABLE_HANDLER } from "@/lib/offline/workout-table-sync";
import {
  clearOfflineCompletion,
  listOfflineCompletions,
} from "@/lib/offline/workout-completion-store";

import { FILM_REVIEW_WAIT_MS } from "@/lib/workout-film";

type QueuedFilm = { completionId: string; dayId: string; userId: string; expiresAt: number };
export function queueFinishedWorkoutFilm(
  completionId: string,
  dayId: string,
  userId: string,
  notBefore = Date.now(),
  expiresAt = Date.now() + 3 * 60 * 60_000,
) {
  enqueueOfflineWrite({
    id: `workout_film:${completionId}`,
    label: "Workout film",
    handlerKey: "workout_film_finish",
    payload: { completionId, dayId, userId, expiresAt } satisfies QueuedFilm,
    notBefore,
    background: true,
  });
}

/** Longest a finished workout waits on its sets before it syncs regardless. */
export const COMPLETION_WAIT_FOR_SETS_MS = 15 * 60_000;

/** Sets or notes for this athlete still trying to go in (not stuck), within the wait. */
export function completionShouldWait(clientId: string | null | undefined, queuedAt: number | null | undefined, now = Date.now()): boolean {
  if (!clientId) return false;
  if (queuedAt && now - queuedAt > COMPLETION_WAIT_FOR_SETS_MS) return false;
  return getQueueSnapshot().some((item) =>
    item.handlerKey === WORKOUT_TABLE_HANDLER &&
    item.attempts < STUCK_AFTER &&
    item.payload?.payload?.client_id === clientId,
  );
}

let registered = false;

export function registerWorkoutCompletionSync() {
  if (registered) return;
  registered = true;

  registerQueueHandler("workout_completion_finish", async (payload: any) => {
    // completeWorkout is idempotent: it looks up the existing pl_day_completions
    // row by (client_id, day_id) and updates in place, so re-runs on retry
    // never create duplicates.
    const { queuedForUser, queuedForClient, filmAfterFinish, queuedAt, queueId, ...completion } = payload;
    if (queuedForUser) {
      const { data } = await supabase.auth.getSession();
      if (data.session?.user.id !== queuedForUser) throw new Error("Sign in to the original account to sync this workout");
    }
    // The server scores a finished workout on the sets it has: one finished
    // offline waits while this athlete's queued sets and notes are still going
    // in (they run first in each pass; a set that keeps failing or a long wait
    // doesn't hold it back for good).
    if (completionShouldWait(queuedForClient, queuedAt)) return "defer";
    const result = await completeWorkout({ data: {
      ...completion,
      preserveCompleted: true,
      expectedClientId: completion.kind === "client" ? queuedForClient : undefined,
    } });
    if ("waitingForReview" in result && result.waitingForReview && queueId && Date.now() - queuedAt < 24 * 60 * 60_000) {
      enqueueOfflineWrite({
        id: queueId,
        label: "Workout completion",
        handlerKey: "workout_completion_finish",
        payload,
        notBefore: Date.now() + 60_000,
        background: true,
      });
      return;
    }
    if (queuedForUser && filmAfterFinish && completion.kind === "client" && result.id) {
      queueFinishedWorkoutFilm(result.id, completion.dayId, queuedForUser,
        (queuedAt ?? Date.now()) + (completion.completionMethod === "manual" ? FILM_REVIEW_WAIT_MS : 0));
    }
  });

  registerQueueHandler("workout_film_finish", async (job: QueuedFilm) => {
    if (Date.now() > job.expiresAt) return;
    const { data } = await supabase.auth.getSession();
    if (data.session?.user.id !== job.userId) {
      queueFinishedWorkoutFilm(job.completionId, job.dayId, job.userId, Date.now() + 60_000, job.expiresAt);
      return;
    }
    const uploading = getSetVideoJobs().some((clip) =>
      clip.userId === job.userId && clip.dayId === job.dayId && clip.setIndex > 0 && isActiveJob(clip),
    );
    if (uploading) {
      queueFinishedWorkoutFilm(job.completionId, job.dayId, job.userId, Date.now() + 30_000, job.expiresAt);
      return;
    }
    const { requestWorkoutFilm } = await import("@/lib/workout-film-client");
    const result = await requestWorkoutFilm(job.completionId, true);
    if (result.pendingCopies) {
      queueFinishedWorkoutFilm(job.completionId, job.dayId, job.userId, Date.now() + 60_000, job.expiresAt);
    }
  });

  if (typeof window === "undefined") return;

  const drain = () => {
    for (const entry of listOfflineCompletions()) {
      const stored = enqueueOfflineWrite({
        id: `workout_completion:${entry.id}`,
        label: "Workout completion",
        handlerKey: "workout_completion_finish",
        payload: {
          ...entry.payload,
          queuedForUser: entry.userId,
          queuedForClient: entry.clientId,
          queuedAt: entry.savedAt,
          queueId: `workout_completion:${entry.id}`,
        },
      });
      // Local store has handed off durability to the queue (which itself
      // persists to localStorage). Removing here keeps a single source of
      // truth and avoids re-enqueueing on the next boot.
      if (stored) clearOfflineCompletion(entry.dayId, entry.clientId);
    }
  };

  // Run shortly after boot so the queue + handler are wired before drain.
  setTimeout(drain, 500);
  window.addEventListener("online", drain);
}

// Auto-register on module load (idempotent).
registerWorkoutCompletionSync();