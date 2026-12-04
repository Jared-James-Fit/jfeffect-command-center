import { describe, expect, it } from "vitest";
import { coachingWeek, requestWindow, yourWeekInsights } from "@/lib/checkin-coordination/your-week";
import { cleanEvent } from "@/lib/bi/events";

const workouts = (count: number) => Array.from({ length: count }, () => ({
  completed_at: "2026-12-04T17:00:00Z",
  actual_duration_min: 30,
  logged_sets_count: 5,
  session_weight_total: 100,
  session_weight_unit: "kg",
}));

describe("Your Week", () => {
  it("uses one occurrence period on Friday and after the weekend", () => {
    expect(coachingWeek("2026-12-06", "2026-12-04")).toEqual({
      start: "2026-11-30", end: "2026-12-06", inProgress: true,
    });
    expect(coachingWeek("2026-12-06", "2026-12-07")).toEqual({
      start: "2026-11-30", end: "2026-12-06", inProgress: false,
    });
  });

  it("respects the availability window and moves with the due-day override", () => {
    expect(requestWindow("2026-12-06", "2026-12-04", 6)).toBe(false);
    expect(requestWindow("2026-12-06", "2026-12-04", 7)).toBe(true);
    expect(requestWindow("2026-12-06", "2026-12-07", 7)).toBe(false);
    expect(requestWindow("2026-12-04", "2026-12-02", 7)).toBe(true);
  });

  it("knows the difference between progress, a partial week and missing logs", () => {
    const preview = yourWeekInsights(workouts(3), workouts(2), false, null);
    expect(preview.kind).toBe("training");
    expect(preview.cards).toHaveLength(4);
    expect(preview.cards.every((card) => card.sub === null)).toBe(true);
    expect(yourWeekInsights(workouts(3), workouts(2), true, null).kind).toBe("training_growth");
    expect(yourWeekInsights([], [], true, null).cards).toEqual([]);
    expect(yourWeekInsights(workouts(3), [], false, 21).hook).toBe("21 days to your competition");
  });

  it("accepts only allowlisted event fields and captures routine duration", () => {
    const event = { id: "d2fdbe08-c6d6-4ed1-acd6-b00b95806aa5", name: "weekly_checkin", value: 14000 };
    expect(cleanEvent({ ...event, label: "submitted:league:training" })).toMatchObject({
      name: "weekly_checkin", label: "submitted:league:training", value: 14000,
    });
    expect(cleanEvent({ ...event, label: "submitted:messenger:knee pain" })).toBeNull();
    expect(cleanEvent({ ...event, label: "recap_open:home:competition" })?.value).toBeNull();
  });
});
