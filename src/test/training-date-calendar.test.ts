import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { buildScheduleChips } from "@/lib/schedule-calendar-chips";
import { blockCoverStart, blockCoverEnd, blockGap, buildEvidence, deriveSchedule, nextEligibleTrainingDate, planSequentialBlockDates, planSmartProgramDates, savedBlockDateOverride } from "@/lib/block-schedule-model";

const read = (path: string) => readFileSync(path, "utf8");

describe("contextual training calendar", () => {
  it("starts consecutive blocks on the next committed training day without overlap", () => {
    const days = ["Tuesday", "Thursday", "Saturday"];
    expect(nextEligibleTrainingDate("2026-12-20", days)).toBe("2026-12-22");
    expect(planSequentialBlockDates([{ id: "a", weeks: 4 }, { id: "b", weeks: 4 }], "2026-12-01", days)).toEqual([
      { blockId: "a", start: "2026-12-01", end: "2026-12-28" },
      { blockId: "b", start: "2026-12-29", end: "2027-01-25" },
    ]);
  });
  it("does not re-place ended blocks or permit unsafe early termination", () => {
    expect(read("src/lib/schedule-bulk.functions.ts")).toContain('b.status !== "Completed" && !b.completed_at');
    expect(read("src/lib/block-lifecycle.functions.ts")).toContain("Choose today or a later date to protect training history.");
  });

  it("retains block coverage across rest days", () => {
    const [b] = deriveSchedule([{ id: "b", start_date: "2026-12-07", end_date: "2027-01-03", weeks: 4 }], "2026-12-01");
    expect(blockCoverStart(b)).toBe("2026-12-07");
    expect(blockCoverEnd(b)).toBe("2027-01-03");
  });
  it("uses roadmap effective dates for the saved calendar and protects reversed ranges", () => {
    const calendar = read("src/components/schedule/TrainingDateCalendar.tsx");
    const dialog = read("src/components/clients/training-schedule-board.tsx");
    const server = read("src/lib/block-lifecycle.functions.ts");
    expect(calendar).toContain("blockCoverStart(b)");
    expect(calendar).toContain("blockCoverEnd(b)");
    expect(dialog).toContain("effectiveEnd < start");
    expect(dialog).toContain("dateTarget");
    expect(server).toContain("endDate < data.startDate");
    expect(server.indexOf("endDate < data.startDate")).toBeLessThan(server.indexOf("const { error: upErr }"));
  });
  it("renders canonical instance dates instead of stale source dates", () => {
    const chips = buildScheduleChips({ days: [{ id: "day", day_index: 1, title: "Squat", scheduled_date: "2026-12-01", week_id: "week" }], instances: [{ id: "instance", source_day_id: "day", scheduled_date: "2026-12-03", scheduled_time: null, order_index: 0 }], completions: [] });
    expect(chips).toHaveLength(1);
    expect(chips[0]).toMatchObject({ instanceId: "instance", dayId: "day", scheduledDate: "2026-12-03" });
  });
  it("reuses the same contextual calendar for generated program assignment and next blocks", () => {
    expect(read("src/components/program-intel/generator/draft-view.tsx")).toContain("<AssignmentTrainingCalendar");
    expect(read("src/components/clients/training-schedule-board.tsx")).toContain("<AssignmentTrainingCalendar");
    expect(read("src/components/schedule/AssignmentTrainingCalendar.tsx")).toContain("<TrainingDateCalendar");
    expect(read("src/components/schedule/TrainingDateCalendar.tsx")).toContain("planCommittedRealign");
  });
  it("reuses existing colour and workout status semantics", () => {
    const calendar = read("src/components/schedule/TrainingDateCalendar.tsx");
    expect(calendar).toContain("const boundaries = spans.flatMap");
    expect(calendar).not.toContain("s.color.bar");
    expect(calendar).toContain("WorkoutStatusMark");
    expect(calendar).toContain("buildScheduleChips");
    expect(calendar).toContain('w.status !== "done"');
  });
  it("routes contextual actions through existing schedule sheets and extra-day builder", () => {
    const dates = read("src/components/clients/training-schedule-board.tsx");
    const sheet = read("src/components/schedule/ScheduleWorkoutSheet.tsx");
    expect(dates).toContain("onAdd={setAddDate} onMove={setMoveTarget}");
    expect(dates).toContain("scheduledWorkoutId={moveTarget.instanceId}");
    expect(sheet).toContain("AddExtraDayDialog");
    expect(sheet).toContain("focusBlockEditorWeek(createWeek.week_index)");
    expect(sheet).toContain("placedIds.has(d.id)");
    expect(sheet).toContain("b.client_visible !== false");
  });
});


describe("future program rescheduling", () => {
  it("previews the exact ordered assignment and calls the atomic mutation", () => {
    const tab = read("src/components/clients/client-training-tab.tsx");
    const dialog = read("src/components/clients/training-schedule-board.tsx");
    const server = read("src/lib/block-lifecycle.functions.ts");
    expect(tab).toContain("<ChangeProgramDatesDialog");
    expect(dialog).toContain("planSmartProgramDates(scoped, start, { mode, overrides })");
    expect(dialog).toContain("blockIds: scoped.map(b => b.id)");
    expect(server).toContain('rpc("pl_reschedule_future_program"');
    expect(server).toContain("_expected: data.blockIds");
  });
  it("enforces server-side authorization, history protection, and reviewed scope", () => {
    const sql = read("supabase/migrations/20270221090000_reschedule_future_program.sql");
    expect(sql).toContain("program_intel_can_coach(auth.uid(), a.client_id)");
    expect(sql).toContain("ids is distinct from _expected");
    expect(sql).toContain("started_at is not null or in_progress_at is not null or completed_at is not null");
    expect(sql).toContain("schedule_source='manual'");
    expect(sql).toContain("at_home_backup_sessions_v1");
    expect(sql).toContain("core_count>coalesce(cardinality(committed_dates),0)");
    expect(sql).toContain("revoke all on function");
  });
});

describe("Monday-first smart scheduling", () => {
  const blocks = [{id:"a", weeks:4},{id:"b", weeks:4},{id:"c", weeks:4}];
  it("uses Monday through Sunday independently of workout weekdays", () => {
    expect(planSmartProgramDates(blocks, "2026-12-01", {mode:"smart"})).toEqual([
      {blockId:"a",start:"2026-12-07",end:"2027-01-03"},
      {blockId:"b",start:"2027-01-04",end:"2027-01-31"},
      {blockId:"c",start:"2027-02-01",end:"2027-02-28"},
    ]);
  });
  it("pauses before a block, preserves length and cascades the remaining dates", () => {
    const gap={start:"2027-01-04",end:"2027-01-10"};
    const result=planSmartProgramDates(blocks,"2026-12-07",{mode:"smart",overrides:[{blockId:"b",breakBefore:gap}]});
    expect(result[1]).toEqual({blockId:"b",start:"2027-01-11",end:"2027-02-07",breakBefore:gap});
    expect(result[2].start).toBe("2027-02-08");
  });
  it("supports exact custom dates and rejects overlap", () => {
    expect(planSmartProgramDates(blocks,"2026-12-01",{mode:"custom"})[0].start).toBe("2026-12-01");
    expect(() => planSmartProgramDates(blocks,"2026-12-07",{mode:"smart",overrides:[{blockId:"b",start:"2027-01-01"}]})).toThrow();
  });
  it("reads saved vacation / break settings", () => {
    expect(savedBlockDateOverride({id:"b",block_meta:{training_schedule:{breakBefore:{start:"2027-01-04",end:"2027-01-10"}}}}).breakBefore?.end).toBe("2027-01-10");
  });
});

describe("saved date boundaries and individual scope", () => {
  it("keeps Monday/Sunday boundaries distinct from actual workouts", () => {
    const [b] = deriveSchedule([{id:"a",start_date:"2026-12-07",end_date:"2027-01-03",weeks:4,block_meta:{training_schedule:{mode:"smart"}}}], "2026-12-07", buildEvidence([{blockId:"a",date:"2026-12-08"},{blockId:"a",date:"2027-01-02"}],"2026-12-07"));
    expect([b.effective_start,b.effective_end,b.schedule_start,b.schedule_end]).toEqual(["2026-12-07","2027-01-03","2026-12-08","2027-01-02"]);
  });
  it("does not count an explicitly planned vacation as a gap", () => {
    expect(blockGap("2027-01-03","2027-01-11",["Tuesday","Thursday","Saturday"],{start:"2027-01-04",end:"2027-01-10"}).days).toBe(0);
  });
  it("extends a block without dropping weeks and cascades the next block", () => {
    const result=planSmartProgramDates([{id:"a",weeks:4},{id:"b",weeks:4}],"2026-12-07",{mode:"smart",overrides:[{blockId:"a",end:"2027-01-10"}]});
    expect(result[1].start).toBe("2027-01-11");
    expect(() => planSmartProgramDates([{id:"a",weeks:4}],"2026-12-07",{mode:"smart",overrides:[{blockId:"a",end:"2026-12-20"}]})).toThrow();
  });
});
