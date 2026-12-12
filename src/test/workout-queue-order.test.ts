import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const adapterRefs: Array<Record<string, unknown>> = [];
const adapterWrites: Array<{ scheduledWorkoutId: unknown; payload: Record<string, unknown> }> = [];

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({}), auth: { getSession: async () => ({ data: { session: null } }) } } }));
vi.mock("@/lib/workout-context/client-adapter", () => ({
  createClientAdapter: (ref: Record<string, unknown>) => {
    adapterRefs.push(ref);
    return {
      upsertPlRowResultRaw: async (payload: Record<string, unknown>) => {
        adapterWrites.push({ scheduledWorkoutId: ref.scheduledWorkoutId, payload });
        return { id: "r" };
      },
      upsertPlExerciseNoteRaw: async () => {},
      upsertPlDayCompletionRaw: async () => {},
    };
  },
}));
vi.mock("@/lib/workout-completion.functions", () => ({ completeWorkout: async () => ({ id: "c" }) }));
vi.mock("@/lib/set-videos/jobs", () => ({ getSetVideoJobs: () => [], isActiveJob: () => false }));
vi.mock("@/lib/workout-film", () => ({ FILM_REVIEW_WAIT_MS: 0 }));

import {
  enqueueOfflineWrite,
  getQueueSnapshot,
  registerQueueHandler,
  runQueue,
  supersedeOfflineWrite,
} from "@/lib/workout-offline-queue";
import {
  WORKOUT_TABLE_HANDLER,
  clearMountedWorkoutAdapter,
  queuedTableWrite,
  replayTableWrite,
  setMountedWorkoutAdapter,
} from "@/lib/offline/workout-table-sync";
import { COMPLETION_WAIT_FOR_SETS_MS, completionShouldWait } from "@/lib/offline/workout-completion-sync";

function emptyQueue() {
  for (const item of getQueueSnapshot()) supersedeOfflineWrite(item.id);
}

beforeEach(() => {
  emptyQueue();
  adapterRefs.length = 0;
  adapterWrites.length = 0;
});

describe("the offline queue sends a finished workout after its sets", () => {
  it("runs the day's sets before the completion, whatever order they were queued in", async () => {
    const ran: string[] = [];
    registerQueueHandler("t_set", async (p) => { ran.push(p.name); });
    // the real completion key, with a probe handler that just records
    registerQueueHandler("workout_completion_finish", async (p) => { ran.push(p.name); });
    enqueueOfflineWrite({ id: "done", label: "Workout completion", handlerKey: "workout_completion_finish", payload: { name: "completion" }, notBefore: Date.now() + 60_000 });
    enqueueOfflineWrite({ id: "s1", label: "Set 1", handlerKey: "t_set", payload: { name: "set 1" }, notBefore: Date.now() + 60_000 });
    for (const item of getQueueSnapshot()) item.notBefore = 0;
    await runQueue();
    expect(ran).toEqual(["set 1", "completion"]);
    expect(getQueueSnapshot()).toHaveLength(0);
  });

  it("a deferred write stays queued and never counts as a failed try", async () => {
    registerQueueHandler("t_wait", async () => "defer");
    enqueueOfflineWrite({ id: "w", label: "Waiting", handlerKey: "t_wait", payload: {}, notBefore: Date.now() + 60_000 });
    getQueueSnapshot()[0].notBefore = 0;
    await runQueue();
    await runQueue();
    const [item] = getQueueSnapshot();
    expect(item.id).toBe("w");
    expect(item.attempts).toBe(0);
  });

  it("holds a completion while this athlete's sets are still going in, but not forever", () => {
    const now = Date.now();
    enqueueOfflineWrite({
      id: "portal_set:r:client-1:1",
      label: "Set 1",
      handlerKey: WORKOUT_TABLE_HANDLER,
      payload: queuedTableWrite(null, { table: "pl_row_results", id: null, payload: { client_id: "client-1" } }),
      notBefore: now + 60_000,
    });
    expect(completionShouldWait("client-1", now, now)).toBe(true);
    // another athlete's sets don't hold it
    expect(completionShouldWait("client-2", now, now)).toBe(false);
    // after the wait it goes regardless
    expect(completionShouldWait("client-1", now - COMPLETION_WAIT_FOR_SETS_MS - 1, now)).toBe(false);
    // a set that keeps failing (stuck) doesn't hold it either
    getQueueSnapshot()[0].attempts = 3;
    expect(completionShouldWait("client-1", now, now)).toBe(false);
  });
});

describe("a queued set lands in the workout it was logged in", () => {
  it("replays through its own workout instance, not the screen that happens to be open", async () => {
    const workoutA = { ref: { scheduledWorkoutId: "instance-A" } } as never;
    const write = queuedTableWrite(workoutA, { table: "pl_row_results", id: null, payload: { client_id: "c", row_id: "r", set_index: 1 } });
    expect(write).toMatchObject({ v: 2, viaAdapter: true, scheduledWorkoutId: "instance-A" });
    // workout B is open when the queue drains
    const workoutB = { upsertPlRowResultRaw: vi.fn() } as never;
    setMountedWorkoutAdapter(workoutB);
    await replayTableWrite(write);
    clearMountedWorkoutAdapter(workoutB);
    expect(adapterWrites).toEqual([{ scheduledWorkoutId: "instance-A", payload: { client_id: "c", row_id: "r", set_index: 1 } }]);
    expect((workoutB as { upsertPlRowResultRaw: ReturnType<typeof vi.fn> }).upsertPlRowResultRaw).not.toHaveBeenCalled();
  });

  it("a write queued by the previous version waits for a workout screen instead of guessing", async () => {
    const legacy = { table: "pl_row_results", id: null, payload: { client_id: "c" } };
    expect(await replayTableWrite(legacy)).toBe("defer");
    const open = { upsertPlRowResultRaw: vi.fn(async () => ({ id: "x" })) };
    setMountedWorkoutAdapter(open as never);
    expect(await replayTableWrite(legacy)).toBeUndefined();
    clearMountedWorkoutAdapter(open as never);
    expect(open.upsertPlRowResultRaw).toHaveBeenCalledTimes(1);
  });

  it("is registered app-wide and every workout write is tagged with its workout", () => {
    expect(readFileSync("src/routes/__root.tsx", "utf8")).toContain('import "@/lib/offline/workout-table-sync";');
    const day = readFileSync("src/components/workout-day/WorkoutDayView.tsx", "utf8");
    expect(day).not.toContain('registerQueueHandler("portal_table_upsert"');
    expect(day.match(/handlerKey: WORKOUT_TABLE_HANDLER,/g)).toHaveLength(3);
    expect(day.match(/payload: queuedTableWrite\(adapter, \{/g)).toHaveLength(3);
  });
});
