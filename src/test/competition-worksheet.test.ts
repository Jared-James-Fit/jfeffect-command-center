import { describe, expect, it } from "vitest";
import { emptyGameplan, readGameplan } from "@/lib/competition/gameplan";
import { pasteWorksheet, setWorksheetOption, worksheetOptions } from "@/lib/competition/worksheet";

describe("saved competition worksheet", () => {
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
