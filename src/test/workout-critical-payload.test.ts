import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = (relativePath: string) =>
  readFileSync(resolve(process.cwd(), relativePath), "utf8");

describe("workout critical payload contract", () => {
  it("keeps required results on the critical path while deferring secondary hydration", () => {
    const view = source("src/components/workout-day/WorkoutDayView.tsx");

    expect(view).toContain("const [secondaryHydrationReady, setSecondaryHydrationReady] = useState(false)");
    expect(view).toContain("enabled: !!client?.id && (rows as any[]).length > 0");
    // previous lifts (Last time) wait for secondary hydration (and for auth)
    expect(view).toMatch(/enabled: (?:authReady && )?secondaryHydrationReady && !!historyOwnerId/);
    expect(view).toContain("enabled: secondaryHydrationReady && (rows as any[]).length > 0");
    expect(view).toContain("<WorkoutExerciseCardsSkeleton />");
    // Story view lays out the same list: one skeleton, never a second copy of the cards.
    expect(view.match(/<WorkoutExerciseCardsSkeleton/g)).toHaveLength(1);
  });

  it("does not include video media in the logger’s initial prescription projection", () => {
    const view = source("src/components/workout-day/WorkoutDayView.tsx");
    const adapter = source("src/lib/workout-context/client-adapter.ts");

    expect(view).toContain("exercises(id,name,cues,muscle_group,category,equipment,difficulty");
    expect(view).not.toContain("exercises(id,name,video_url,vimeo_embed_url");
    expect(adapter).toContain("exercises(id,name,cues,muscle_group,category,equipment,difficulty");
  });

  it("reuses loaded row IDs and lazy-loads only user-requested secondary action modules", () => {
    const view = source("src/components/workout-day/WorkoutDayView.tsx");
    const adapter = source("src/lib/workout-context/client-adapter.ts");
    const actions = source("src/components/workout-day/deferred-exercise-actions.tsx");

    expect(view).toContain("adapter.listRowResultsRaw(dayId, rowIds)");
    expect(adapter).toContain("async listRowResultsRaw(dayId: string, knownRowIds?: string[])");
    expect(actions).toContain('lazyWithRetry(() => import("./deferred-exercise-history-sheet")');
    // How To is part of the logger: nothing to fetch on the tap (see exercise-how-to.test.ts)
    expect(actions).not.toContain("HowTo");
    expect(view).toContain('import { ExerciseHowToButton } from "@/components/workout-day/exercise-how-to";');
    expect(actions).toContain('import("./QuickSwapButton")');
  });
});
