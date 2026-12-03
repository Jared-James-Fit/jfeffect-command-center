import { describe, expect, it } from "vitest";
import { estimateDayMinutes, estimateWorkoutMinutes, type RowForEstimate } from "@/lib/pl-programs";
import { overLimit } from "@/lib/program-intel/session-limit";

describe("workout duration and separately prescribed cardio", () => {
  const workout: RowForEstimate = { estimated_seconds_override: 35 * 60, sets: 1 };
  const cardio: RowForEstimate = { cardio_target_id: "target", measurement_type: "time", duration_seconds: 20 * 60, sets: 1 };
  it("45 minutes of workout plus 20 minutes of cardio is within the workout cap", () => {
    expect(estimateWorkoutMinutes([workout, cardio])).toBe(45);
    expect(estimateWorkoutMinutes([cardio, workout])).toBe(45);
    expect(estimateDayMinutes([workout, cardio])).toBe(65);
    expect(overLimit(estimateWorkoutMinutes([workout, cardio]), 45)).toBe(false);
    expect(overLimit(estimateWorkoutMinutes([{ ...workout, estimated_seconds_override: 45 * 60 }, cardio]), 45)).toBe(true);
  });
  it("preserves programmed timed warm-ups and running, and handles cardio-only days", () => {
    const warmup: RowForEstimate = { measurement_type: "time", duration_seconds: 5 * 60, sets: 1 };
    expect(estimateWorkoutMinutes([warmup, workout, cardio])).toBe(50);
    expect(estimateWorkoutMinutes([{ ...cardio, cardio_target_id: null }])).toBe(20);
    expect(estimateWorkoutMinutes([cardio])).toBe(0);
    expect(estimateWorkoutMinutes([workout])).toBe(45);
  });
});
