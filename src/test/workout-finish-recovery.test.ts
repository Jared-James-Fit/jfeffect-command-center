import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { complete, film, session } = vi.hoisted(() => ({
  complete: vi.fn(),
  film: vi.fn(),
  session: vi.fn(),
}));

vi.mock("@/lib/workout-completion.functions", () => ({ completeWorkout: complete }));
vi.mock("@/lib/workout-film-client", () => ({ requestWorkoutFilm: film }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { getSession: session } } }));

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
  const storage = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
    addEventListener: vi.fn(),
  });
  vi.stubGlobal("navigator", { onLine: true });
  session.mockResolvedValue({ data: { session: { user: { id: "athlete" } } } });
  film.mockResolvedValue({ status: "posted" });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function stageReviewFinish() {
  const { saveOfflineCompletion } = await import("@/lib/offline/workout-completion-store");
  expect(
    saveOfflineCompletion({
      id: "instance:client",
      dayId: "instance",
      clientId: "client",
      userId: "athlete",
      payload: {
        kind: "client",
        dayId: "day",
        scheduledWorkoutId: "instance",
        requireSavedReview: true,
        completionMethod: "automatic",
        filmAfterFinish: true,
      },
    }),
  ).toBe(true);
}

describe("recovering a finish independently of recap playback", () => {
  it("recovers a review accepted before termination and resumes the one Crew film", async () => {
    await stageReviewFinish();
    vi.resetModules();
    complete.mockResolvedValue({ id: "workout" });
    await import("@/lib/offline/workout-completion-sync");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(complete).toHaveBeenCalledExactlyOnceWith({
      data: expect.objectContaining({
        scheduledWorkoutId: "instance",
        requireSavedReview: true,
        preserveCompleted: true,
        expectedClientId: "client",
      }),
    });
    expect(film).toHaveBeenCalledExactlyOnceWith("workout", true);
    const { getQueueSnapshot } = await import("@/lib/workout-offline-queue");
    expect(getQueueSnapshot()).toEqual([]);
  });

  it("waits for the review to exist before finishing or posting after an interruption", async () => {
    await stageReviewFinish();
    complete
      .mockResolvedValueOnce({ waitingForReview: true })
      .mockResolvedValue({ id: "workout", alreadyCompleted: true });
    await import("@/lib/offline/workout-completion-sync");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(film).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(80_000);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(film).toHaveBeenCalledExactlyOnceWith("workout", true);
  });

  it("keeps deferred film uploads from delaying workout logging", async () => {
    const { queueFinishedWorkoutFilm } = await import("@/lib/offline/workout-completion-sync");
    const { enqueueOfflineWrite, registerQueueHandler, getAggregateStatus } =
      await import("@/lib/workout-offline-queue");
    const logSet = vi.fn().mockResolvedValue(undefined);
    let finishFilm!: (result: { status: string }) => void;
    film.mockReturnValue(
      new Promise((resolve) => {
        finishFilm = resolve;
      }),
    );
    queueFinishedWorkoutFilm("workout", "day", "athlete");
    await vi.advanceTimersByTimeAsync(1);
    expect(film).toHaveBeenCalledTimes(1);
    expect(getAggregateStatus()).toBe("synced");
    registerQueueHandler("test_set", logSet);
    enqueueOfflineWrite({ id: "set", label: "Set", handlerKey: "test_set", payload: 3 });
    await vi.advanceTimersByTimeAsync(1);
    expect(logSet).toHaveBeenCalledExactlyOnceWith(3);
    finishFilm({ status: "posted" });
  });
});
