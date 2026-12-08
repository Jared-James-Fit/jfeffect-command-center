import { describe, expect, it } from "vitest";
import { coachFocus, edgesOver, pointsBySource, rivalGamePlan } from "@/lib/league-insights";
import type { LeagueRow } from "@/lib/league-boost";

// Real October rows (league timezone, Thursday Oct 9 at noon).
const NOW = new Date("2026-10-09T17:00:00Z");
const base = {
  boost_status: "chasing" as const, needed_workouts: 10, projected_total: null, month_start: "2026-10-01",
  month_closed: false, is_final_week: false, match_points: 0, open_workouts: null, adherence_pct: null,
};
const jared = { ...base, total_points: 125, workout_points: 60, logging_points: 20, bodyweight_points: 20, improvement_points: 25,
  community_points: 0, community_posts: 0, workouts_completed: 6, fully_logged: 4, open_workouts: 18 };
const nicole = { ...base, total_points: 155, workout_points: 50, logging_points: 25, bodyweight_points: 40, improvement_points: 40,
  community_points: 0, community_posts: 0, workouts_completed: 5, fully_logged: 5 };

describe("pointsBySource", () => {
  it("maps the league columns and ignores junk", () => {
    expect(pointsBySource({ ...jared, community_points: undefined })).toEqual({
      workouts: 60, logging: 20, bodyweight: 20, water: 0, checkin: 0, records: 25, community: 0, boost: 0,
    });
    expect(pointsBySource({ workout_points: -5, logging_points: "x" as any, bodyweight_points: 0, improvement_points: 0, match_points: 0 }).workouts).toBe(0);
  });
});

describe("edgesOver", () => {
  it("explains where the leader's points come from, biggest gap first", () => {
    expect(edgesOver(nicole, jared)).toEqual([
      { key: "bodyweight", label: "Bodyweight", diff: 20 },
      { key: "records", label: "Records", diff: 15 },
      { key: "logging", label: "Fully logged", diff: 5 },
    ]);
    expect(edgesOver(jared, nicole)).toEqual([{ key: "workouts", label: "Workouts", diff: 10 }]);
  });
});

describe("coachFocus", () => {
  it("picks the two biggest levers: community and daily weigh-ins for Jared", () => {
    const tips = coachFocus(jared, NOW);
    expect(tips.map((t) => t.key)).toEqual(["community", "bodyweight"]);
    expect(tips[0].upTo).toBe(120); // 4 Mon–Sun weeks touch Oct 9–31 → 2 × 15 × 4
    expect(tips[1].upTo).toBe(115); // 23 days left incl. today × 5
    expect(tips[1].detail).toContain("4 of 9 days");
  });

  it("doesn't nag about a habit the athlete already nails", () => {
    const tips = coachFocus(nicole, NOW);
    expect(tips.map((t) => t.key)).toEqual(["community"]); // weighs in 8/9 days, records maxed, logs everything
  });

  it("puts an unlockable Final Week Boost first", () => {
    const tips = coachFocus({ ...jared, is_final_week: true, needed_workouts: 2, projected_total: 205 }, new Date("2026-10-27T17:00:00Z"));
    expect(tips[0].key).toBe("boost");
    expect(tips[0].title).toBe("Finish 2 more workouts to unlock the boost");
  });

  it("flags missed logging when it's the main leak", () => {
    const tips = coachFocus({ ...nicole, fully_logged: 2, community_posts: 4, community_points: 60 }, NOW);
    expect(tips[0].key).toBe("logging");
    expect(tips[0].detail).toContain("3 of your 5 workouts");
  });

  it("says nothing for a closed or past month", () => {
    expect(coachFocus({ ...jared, month_closed: true }, NOW)).toEqual([]);
    expect(coachFocus({ ...jared, month_start: "2026-09-01" }, NOW)).toEqual([]);
  });
});


describe("rivalGamePlan", () => {
  const now = new Date("2026-12-08T21:00:00Z");
  const mine = {
    ...jared, month_start: "2026-12-01", scoring_starts: "2027-01-01",
    rank: 4, total_points: 125, workout_points: 30, logging_points: 5, bodyweight_points: 35,
    improvement_points: 40, community_points: 15, community_posts: 1, workouts_completed: 3, fully_logged: 1, open_workouts: 15,
  } as LeagueRow;
  const rival = {
    ...mine, rank: 1, total_points: 145, workout_points: 40, logging_points: 15,
    bodyweight_points: 5, improvement_points: 40, community_points: 45,
    community_posts: 3, workouts_completed: 4, fully_logged: 3,
  } as LeagueRow;

  it("recognizes actual strengths and chooses a realistic two-step path against the rival", () => {
    const plan = rivalGamePlan(mine, rival, now);
    expect(plan.gap).toBe(20);
    expect(plan.strength).toEqual({ title: "Bodyweight logging", detail: "+30 pts over your rival" });
    expect(plan.opportunity).toMatchObject({ key: "community", detail: "30 pts behind in this category" });
    expect(plan.moves.map(({key, points}) => ({key, points}))).toEqual([
      { key: "training", points: 15 }, { key: "crew", points: 15 },
    ]);
    expect(plan.potential).toBe(30);
    expect(plan.impact).toBe("10 pts ahead");
    expect(plan.moves[1].detail).toContain("2 per week");
  });

  it("never double counts full logging or promises additional workouts without a known open plan", () => {
    for (const open_workouts of [0, null]) {
      const plan = rivalGamePlan({ ...mine, open_workouts }, rival, now);
      expect(plan.moves.some((m) => m.key === "training")).toBe(false);
      expect(plan.potential).toBe(15);
      expect(plan.impact).toBe("5 pts behind");
    }
  });

  it("selects a relevant eligible habit rather than always recommending posting", () => {
    const modern = { ...mine, scoring_starts: "2026-12-01", water_points: 0 };
    const other = { ...rival, water_points: 50 };
    const plan = rivalGamePlan(modern, other, now);
    expect(plan.opportunity?.key).toBe("water");
    expect(plan.moves[1]).toMatchObject({ key: "water", points: 5 });
    expect(plan.moves[1].detail).toContain("No extra water needed");
  });

  it("labels a tie as a tie, not a ranking win", () => {
    const plan = rivalGamePlan(mine, { ...rival, total_points: 155 }, now);
    expect(plan.impact).toBe("Tied on points");
  });

  it("never provides a current game plan for historical or closed standings", () => {
    expect(rivalGamePlan({ ...mine, month_closed: true }, rival, now).moves).toEqual([]);
    expect(rivalGamePlan(mine, rival, new Date("2027-01-04T12:00:00Z")).impact).toBeNull();
  });
});
