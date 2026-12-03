import { describe, expect, it } from "vitest";
import { interpretActivities } from "@/lib/activity/interpret";
import { activityRecovery } from "@/lib/activity/recovery";
import {
  buildTodayRecovery,
  tauHours,
  type TodayRecoveryInput,
} from "@/lib/analytics/today-recovery";
import type { ActivityRecord } from "@/lib/activity/external";

const today = "2026-12-03";
const now = Date.parse(today + "T16:00:00Z");
const soccer: ActivityRecord = {
  id: "soccer",
  activity: "Soccer",
  type: "soccer",
  day: today,
  at: today + "T15:00:00Z",
  minutes: 90,
  intensity: "hard",
  areas: null,
  perceivedFatigue: null,
  revision: "first",
};
const read = (activities: ActivityRecord[], overrides: Partial<TodayRecoveryInput> = {}) =>
  buildTodayRecovery({ now, today, planned: [], sets: [], activities, ...overrides });

describe("external activity logging and recovery", () => {
  it("reads the soccer example including laterality and leaves perceived fatigue separate", () => {
    const [entry] = interpretActivities(
      "Played soccer yesterday for 90 minutes, pretty intense, my calves are cooked and my right adductor feels tight.",
      today,
    );
    expect(entry.draft).toMatchObject({
      type: "soccer",
      day: "2026-12-02",
      minutes: 90,
      intensity: "hard",
      perceivedFatigue: null,
    });
    expect(entry.symptoms.places).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ region: "calf", feel: ["fatigued"] }),
        expect.objectContaining({
          region: "hip_groin",
          site: "adductors",
          side: "R",
          feel: ["tight"],
        }),
      ]),
    );
  });

  it("reads multiple activities, preserving answered durations, and keeps missing values open", () => {
    const entries = interpretActivities(
      "Ran easy for 30 minutes yesterday then cycled today for 1 hour 15 minutes; yardwork",
      today,
    );
    expect(
      entries.map(({ draft }) => [draft.type, draft.day, draft.minutes, draft.intensity]),
    ).toEqual([
      ["running", "2026-12-02", 30, "easy"],
      ["cycling", today, 75, null],
      ["work", today, null, null],
    ]);
  });

  it("combines workout and activity fatigue while preserving actual lifting sets and symptom marks", () => {
    const sets = [
      { at: soccer.at, reps: 6, rpe: 8, loadKg: 80, primary: ["adductors"], secondary: [] },
    ];
    const a = read([], { sets });
    const b = read([soccer], { sets });
    const symptom = {
      day: today,
      site: "adductors",
      side: "R",
      region: "hip_groin",
      score: null,
      severity: null,
      feel: ["tight"],
    };
    const c = read([soccer], { sets, pain: [symptom] });
    expect(b.muscles.Adductors.ratio).toBeGreaterThan(a.muscles.Adductors.ratio);
    expect(b.muscles.Adductors.sets72h).toBe(a.muscles.Adductors.sets72h);
    expect(c.muscles.Adductors.ratio).toBe(b.muscles.Adductors.ratio);
    expect(c.reported[0]).toMatchObject({ cls: "tightness", side: "R", muscles: ["Adductors"] });
    expect(
      c.factors.some((factor) => factor.key === "activity" && factor.kind === "estimated"),
    ).toBe(true);
    expect(read([soccer, soccer], { sets }).muscles.Adductors).toEqual(b.muscles.Adductors);
  });

  it("decays localized load, replaces corrected areas, and keeps general symptoms off muscles", () => {
    const early = read([soccer]);
    const later = read([soccer], { now: now + 48 * 3_600_000, today: "2026-12-05" });
    expect(later.muscles.Calves.ratio).toBeLessThan(early.muscles.Calves.ratio);
    expect(read([]).muscles.Calves.state).toBe("none");
    expect(read([{ ...soccer, areas: ["Glutes"] }]).muscles.Calves.state).toBe("none");
    expect(read([{ ...soccer, type: "other" }]).muscles.Calves.state).toBe("none");
    const pain = {
      day: today,
      site: null,
      side: null,
      region: "general",
      score: null,
      severity: null,
      symptom: "dizziness",
    };
    expect(read([], { pain: [pain] }).general[0].muscles).toEqual([]);
    expect(read([], { pain: [{ ...pain, resolved: true }] }).general).toEqual([]);
  });

  it("uses bounded individual responses and recent training stress", () => {
    const old = { ...soccer, id: "prior", day: "2026-11-20", at: "2026-11-20T16:00:00Z" };
    const estimate = (response: number, workload: number) =>
      activityRecovery(
        [old, soccer],
        now,
        tauHours,
        () => workload,
        () => response,
        7,
      ).byMuscle.get("Calves")![0].remaining;
    expect(estimate(1.1, 0)).toBeGreaterThan(estimate(0.9, 0));
    expect(estimate(1.1, 20)).toBeGreaterThan(estimate(1.1, 0));
    expect(estimate(1.1, 10000)).toBe(estimate(1.1, 20));
  });
  it("learns cautiously from changes in effort on comparable lifts after an activity", () => {
    const earlier = { ...soccer, id: "earlier", day: "2026-11-20", at: "2026-11-20T16:00:00Z" };
    const set = { reps: 6, loadKg: 80, exercise: "Squat", primary: ["quads"], secondary: [] };
    const baseline = [
      { ...set, at: "2026-11-07T16:00:00Z", rpe: 7 },
      { ...set, at: "2026-11-14T16:00:00Z", rpe: 7 },
    ];
    const post = { ...set, at: "2026-11-21T16:00:00Z", rpe: 9 };
    const harder = read([earlier, soccer], { sets: [...baseline, post] });
    const changedLoad = read([earlier, soccer], { sets: [...baseline, { ...post, loadKg: 85 }] });
    expect(harder.muscles.Calves.activities![0].remaining).toBeGreaterThan(
      changedLoad.muscles.Calves.activities![0].remaining,
    );
  });
});
