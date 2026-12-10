import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  matchHistoryLogs,
  normalizeExerciseHistoryName,
  selectPreviousLifts,
  type PreviousLiftLog,
} from "@/lib/workout-previous-lift";

const log = (overrides: Partial<PreviousLiftLog>): PreviousLiftLog => ({
  id: "log",
  exerciseId: "squat-id",
  exerciseName: "Competition Squat",
  sessionKey: "instance:previous",
  occurredAt: "2026-07-24T18:00:00Z",
  reps: 3,
  rpe: 8,
  rir: null,
  enteredValue: 170,
  enteredUnit: "kg",
  normalizedKg: 170,
  normalizedLb: 374.7858,
  isWorkingSet: true,
  ...overrides,
});

describe("workout previous lift selection", () => {
  it("normalizes safe competition-name variants without overmatching other presses", () => {
    expect(normalizeExerciseHistoryName("Competition Squat")).toBe("squat");
    expect(normalizeExerciseHistoryName("Comp Squat")).toBe("squat");
    expect(normalizeExerciseHistoryName("Squat — Competition")).toBe("squat");
    expect(normalizeExerciseHistoryName("Competition Bench Press")).toBe("bench");
    expect(normalizeExerciseHistoryName("Machine Chest Press")).toBe("machine chest press");
  });

  it("prefers canonical id, excludes the current instance, then picks heaviest and highest reps", () => {
    const selected = selectPreviousLifts(
      [{ rowId: "current-row", exerciseId: "squat-id", exerciseName: "Competition Squat" }],
      [
        log({ id: "current", sessionKey: "instance:current", normalizedKg: 200, normalizedLb: 440.9245, reps: 1 }),
        log({ id: "lighter", normalizedKg: 160, normalizedLb: 352.7396, reps: 5 }),
        log({ id: "winner", normalizedKg: 170, normalizedLb: 374.7858, reps: 3 }),
        log({ id: "same-load-more-reps", normalizedKg: 170, normalizedLb: 374.7858, reps: 4 }),
        log({ id: "other-client-shape", exerciseId: "leg-press", exerciseName: "Leg Press", normalizedKg: 300, normalizedLb: 661.3868 }),
      ],
      "instance:current",
    ).get("current-row");
    expect(selected?.id).toBe("same-load-more-reps");
    expect(selected?.match).toBe("exercise_id");
  });

  it("uses normalized name only when an id match is unavailable", () => {
    const selected = selectPreviousLifts(
      [{ rowId: "row", exerciseId: "new-id", exerciseName: "Squat - Competition" }],
      [log({ exerciseId: "old-id", exerciseName: "Comp Squat" })],
      "instance:current",
    ).get("row");
    expect(selected?.match).toBe("name");
  });
});
describe("same lift twice in a workout: each card keeps its own role", () => {
  // Oct 2026: a sumo back-off card showed last week's 224.5 kg top set as
  // "Last time" and was offered a "last warm-up" after the top set was done.
  const log = (id: string, session: string, day: string, kg: number, rpe: number, purposeLabel: string) => ({
    id, exerciseId: "dl", exerciseName: "Competition Deadlift", sessionKey: session, occurredAt: `${day}T18:00:00Z`,
    reps: 5, rpe, rir: null, enteredValue: kg, enteredUnit: "kg" as const, normalizedKg: kg, normalizedLb: kg * 2.2046,
    isWorkingSet: null, purposeLabel,
  });
  const logs = [
    log("t1", "a", "2026-09-25", 215, 4, "Primary Deadlift"), log("b1", "a", "2026-09-25", 140, 6, "Primary Deadlift Backoff"),
    log("t2", "b", "2026-10-02", 224.5, 4, "Primary Deadlift"), log("b2", "b", "2026-10-02", 143, 6, "Primary Deadlift Backoff"),
  ];
  const ids = [
    { rowId: "top", exerciseId: "dl", exerciseName: "Competition Deadlift", purposeLabel: "Primary Deadlift" },
    { rowId: "back", exerciseId: "dl", exerciseName: "Competition Deadlift", purposeLabel: "Primary Deadlift Backoff" },
  ];

  it("Last Time is the same card last session", () => {
    const m = selectPreviousLifts(ids, logs, "today");
    expect(m.get("top")?.normalizedKg).toBe(224.5);
    expect(m.get("back")?.normalizedKg).toBe(143);
  });

  it("the suggestion still learns from the whole lift (a role's own history is thin and often light)", () => {
    expect(matchHistoryLogs(ids[1], logs, "today")).toHaveLength(4);
  });

  it("only the first card of a lift asks for the last warm-up", () => {
    const view = ["src/components/workout-day/WorkoutDayView.tsx", "src/lib/workouts/card-suggestion.ts", "src/lib/workouts/card-suggestion-reads.ts"].map((p) => readFileSync(p, "utf8")).join("\n") /* the logger and the card helpers it shares with the coach's quick view */;
    expect(view).toContain("if (seen.has(key)) later.add(r.id);");
    expect(view).toContain("const rampsUp = useMemo(() => !warmedUp && offersLastWarmup(family, name)");
  });
});

describe("Last time is the latest session by the day it was trained", () => {
  it("a session typed in late never jumps ahead of one trained after it, and carries its trained day", () => {
    // Monday's workout typed in on Wednesday; Tuesday's logged live on Tuesday
    const selected = selectPreviousLifts(
      [{ rowId: "r", exerciseId: "squat-id", exerciseName: "Competition Squat" }],
      [
        log({ id: "mon", sessionKey: "day:mon", occurredAt: "2026-11-18T23:00:00Z", trainedOn: "2026-11-16", normalizedKg: 180, normalizedLb: 396.8 }),
        log({ id: "tue", sessionKey: "day:tue", occurredAt: "2026-11-17T23:00:00Z", trainedOn: "2026-11-17", normalizedKg: 175, normalizedLb: 385.8 }),
      ],
      "day:today",
    ).get("r");
    expect(selected?.id).toBe("tue");
    expect(selected?.trainedOn).toBe("2026-11-17");
  });

  it("the card's query reads each set's calendar day, the same one History shows", () => {
    const view = ["src/components/workout-day/WorkoutDayView.tsx", "src/lib/workouts/card-suggestion.ts", "src/lib/workouts/card-suggestion-reads.ts"].map((p) => readFileSync(p, "utf8")).join("\n") /* the logger and the card helpers it shares with the coach's quick view */;
    // the day's week phase is read alongside it (pl_weeks(phase))
    expect(view).toMatch(/exercises\(name\), pl_days\(scheduled_date(?:, pl_weeks\(phase\))?\)\)/);
    expect(view).toMatch(/const instDates = await instanceDates\(\s*uniqueLogs\.map\(\(log: any\) => log\.scheduled_workout_id\),?\s*\)/);
    expect(view).toContain("const when = data && text ? lastTimeWhen(data) : \"\";");
    const sheet = readFileSync("src/components/exercise-history-sheet.tsx", "utf8");
    expect(sheet).toContain("const day = trainedOn({ instanceDate: g.instanceId ? instDates.get(g.instanceId) ?? null : null, dayDate: g.day?.scheduled_date ?? null, loggedAt: logged });");
  });
});
