import { describe, expect, it } from "vitest";
import { emptyGameplan, readGameplan, nextGameplanAttempt, projectedTotals } from "@/lib/competition/gameplan";
import { pasteWorksheet, setWorksheetOption, worksheetOptions, worksheetCells, selectWorksheetWeight, dismissWorksheetSuggestion, selectedWorksheetColumn } from "@/lib/competition/worksheet";

describe("saved competition worksheet", () => {
  it("keeps provisional neighbours outside saved options and projected totals", () => {
    const plan = emptyGameplan();
    for (const lift of ["squat", "bench", "deadlift"] as const) plan.attempts[lift] = { opener: 32.5, second: 40, third: 45, status: "confirmed", source: "coach" };
    const before = JSON.stringify(plan);
    expect(worksheetCells(plan.attempts.squat, "second", 2.5)).toEqual([{ kg: 37.5, suggested: true }, { kg: 40, suggested: false }, { kg: 42.5, suggested: true }]);
    expect(JSON.stringify(plan)).toBe(before);
    expect(projectedTotals(plan, 2.5).preferred).toBe(135);
    expect(selectWorksheetWeight(plan, "squat", "second", 42.5, 2.5)).toBe(plan);
    const accepted = setWorksheetOption(plan, "squat", "second", 2, 42.5);
    expect(worksheetOptions(accepted.attempts.squat, "second")).toEqual([null, 40, 42.5]);
  });
  it("never extends the supplied ceiling or invents options without a numeric plan", () => {
    const line = { opener: 115, second: 125, third: 135, source: "coach" as const, status: "confirmed" as const };
    expect(worksheetCells(line, "third", 2.5)).toEqual([{ kg: 132.5, suggested: true }, { kg: 135, suggested: false }, { kg: null, suggested: false }]);
    expect(worksheetCells(undefined, "opener", 2.5).every(cell => cell.kg == null)).toBe(true);
    expect(worksheetCells(line, "opener", 2.5, 112.5)[0].kg).toBeNull();
  });
  it("chooses an accepted alternative explicitly while keeping all Ariana source weights", () => {
    const plan = emptyGameplan();
    plan.attempts.squat = { opener: 80, second: 87.5, third: 97.5, secondRange: [85, 90], thirdRange: [95, 100], status: "confirmed", source: "coach" };
    const chosen = readGameplan(selectWorksheetWeight(plan, "squat", "second", 90, 2.5));
    expect(worksheetOptions(chosen.attempts.squat, "second")).toEqual([85, 87.5, 90]);
    expect(chosen.attempts.squat?.selectedWeights?.second).toBe(90);
    expect(nextGameplanAttempt(chosen.attempts.squat, [{ kg: 80, result: "good" }], null, 2.5).kg).toBe(90);
  });
  it("checks the actual previous make and offers the same weight after a miss", () => {
    const plan = emptyGameplan();
    plan.attempts.bench = { opener: 67.5, second: 72.5, third: 77.5, secondRange: [72.5, 75], thirdRange: [75, 77.5], status: "confirmed", source: "coach" };
    expect(selectWorksheetWeight(plan, "bench", "third", 75, 2.5, { kg: 75, result: "good" })).toBe(plan);
    expect(selectWorksheetWeight(plan, "bench", "third", 75, 2.5, { kg: 72.5, result: "pending" })).toBe(plan);
    expect(nextGameplanAttempt(plan.attempts.bench, [{ kg: 67.5, result: "good" }, { kg: 75, result: "no_lift" }], null, 2.5).options).toEqual([75]);
  });
  it("never projects a total from a chosen second that leaves no legal third", () => {
    const plan = emptyGameplan();
    for (const lift of ["squat", "bench", "deadlift"] as const) plan.attempts[lift] = { opener: 80, second: 85, third: 90, secondRange: [82.5, 92.5], status: "confirmed", source: "coach" };
    const selected = readGameplan(selectWorksheetWeight(plan, "squat", "second", 92.5, 2.5));
    expect(selected.attempts.squat?.second).toBe(85);
    expect(projectedTotals(selected, 2.5).preferred).toBeNull();
    expect(nextGameplanAttempt(selected.attempts.squat, [{ kg: 80, result: "good" }, { kg: 92.5, result: "good" }], null, 2.5).kg).toBeNull();
  });
  it("dismisses a provisional option without changing Shaina's supplied attempts or status", () => {
    const plan = emptyGameplan();
    plan.attempts.deadlift = { opener: 107.5, second: 115, third: 120, thirdRange: [120, 127.5], status: "recommended", source: "coach" };
    const dismissed = dismissWorksheetSuggestion(plan, "deadlift", "second", 0);
    expect(worksheetCells(dismissed.attempts.deadlift, "second", 2.5)[0].kg).toBeNull();
    expect(worksheetOptions(dismissed.attempts.deadlift, "third")).toEqual([120, 120, 127.5]);
    expect(dismissed.attempts.deadlift?.status).toBe("recommended");
  });
  it("keeps Ariana's projected ranges and selected middle weights independently editable", () => {
    const plan = emptyGameplan();
    plan.attempts.squat = { opener: 80, second: 87.5, third: 97.5, secondRange: [85, 90], thirdRange: [95, 100], status: "confirmed", source: "coach" };
    const next = setWorksheetOption(plan, "squat", "third", 1, 100);
    expect(worksheetOptions(next.attempts.squat, "second")).toEqual([85, 87.5, 90]);
    expect(worksheetOptions(next.attempts.squat, "third")).toEqual([95, 100, 100]);
    expect(plan.attempts.squat.third).toBe(97.5);
  });
  it("keeps a blank option blank when saved, without discarding equal range endpoints", () => {
    const plan = emptyGameplan();
    plan.attempts.bench = { opener: 67.5, openerHigher: 70, second: 72.5, secondRange: [72.5, 75], third: 77.5, thirdRange: [75, 77.5], status: "confirmed", source: "coach" };
    const saved = readGameplan(setWorksheetOption(plan, "bench", "second", 1, null));
    expect(worksheetOptions(saved.attempts.bench, "second")).toEqual([72.5, null, 75]);
    expect(worksheetOptions(saved.attempts.bench, "third")).toEqual([75, 77.5, 77.5]);
    expect(selectedWorksheetColumn(saved.attempts.bench, "third")).toBe(1);
  });
  it("pastes Rebecca's exact attempts without changing notes or warm-ups", () => {
    const plan = emptyGameplan();
    plan.attempts.squat = { opener: null, second: null, third: null, note: "Keep commands", source: "coach", status: "confirmed" };
    plan.warmups.squat = { rows: [{ kg: 20, reps: 5, minutesBefore: 25 }], source: "coach", status: "confirmed" };
    const next = pasteWorksheet(plan, "squat", 0, 1, "32.5\n40\n45");
    expect([next.attempts.squat?.opener, next.attempts.squat?.second, next.attempts.squat?.third]).toEqual([32.5, 40, 45]);
    expect(next.attempts.squat?.note).toBe("Keep commands");
    expect(next.warmups.squat).toEqual(plan.warmups.squat);
  });
  it("never rounds or replaces Shaina's inferred third-attempt ranges", () => {
    const plan = emptyGameplan();
    plan.attempts.deadlift = { opener: 107.5, second: 115, third: 120, thirdRange: [120, 127.5], note: "Units inferred, confirm", source: "coach", status: "recommended" };
    const next = setWorksheetOption(plan, "deadlift", "opener", 1, 110);
    expect(worksheetOptions(next.attempts.deadlift, "third")).toEqual([120, 120, 127.5]);
    expect(next.attempts.deadlift?.status).toBe("recommended");
    expect(next.attempts.deadlift?.note).toBe("Units inferred, confirm");
  });
});
