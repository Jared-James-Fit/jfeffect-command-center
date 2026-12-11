import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { savedProgramBlocks } from "@/lib/program-intel/program-view";
import { buildGeneratorIntel } from "@/lib/program-intel/intelligence";
import { adherenceGrid, buildInsights, earlyCalibrationInsight, overviewSparks, sparkPath } from "@/lib/program-intel/insights";
import { bodybuilder, homeGym, powerlifter, buildRecords, ex } from "./program-intel-scenarios";

describe("insights: one card per underlying issue", () => {
  it("never says the same exercise twice, and ranks risks first", () => {
    for (const rec of [homeGym(), powerlifter(), bodybuilder()]) {
      const intel = buildGeneratorIntel(rec);
      const ins = buildInsights(intel);
      const ids = ins.map((i) => i.id);
      expect(new Set(ids).size).toBe(ids.length);
      // an exercise appears in at most one card
      const exCards = ins.filter((i) => i.id.startsWith("ex:"));
      expect(new Set(exCards.map((i) => i.id)).size).toBe(exCards.length);
      for (let k = 1; k < ins.length; k++) expect(ins[k].priority).toBeGreaterThanOrEqual(ins[k - 1].priority);
      // every card says what kind of statement it is
      expect(ins.every((i) => ["fact", "hypothesis", "missing", "approved"].includes(i.kind))).toBe(true);
    }
  });

  it("the records' gaps are one card, not one per gap", () => {
    const ins = buildInsights(buildGeneratorIntel(bodybuilder()));
    expect(ins.filter((i) => i.kind === "missing").length).toBeLessThanOrEqual(1);
  });

  it("what the coach confirmed reads as approved", () => {
    const ins = buildInsights(buildGeneratorIntel(powerlifter()), [{ statement: "Bench responds to 3x a week", date: "2026-10-01" }]);
    const a = ins.find((i) => i.kind === "approved" && i.title === "Bench responds to 3x a week");
    expect(a?.detail).toContain("You confirmed this on 2026-10-01");
  });
});

describe("overview pictures", () => {
  it("a heatmap of the last weeks, Monday to Sunday", () => {
    const grid = adherenceGrid(
      [
        { date: "2026-11-02", status: "completed" },
        { date: "2026-11-04", status: "missed" },
        { date: "2026-11-04", status: "partial" },
        { date: "2026-11-25", status: "upcoming" },
      ],
      "2026-11-23",
      4,
    );
    expect(grid).toHaveLength(4);
    expect(grid[3].start).toBe("2026-11-23");
    expect(grid.every((w) => w.cells.length === 7)).toBe(true);
    const nov2 = grid.flatMap((w) => w.cells).find((c) => c.date === "2026-11-02")!;
    expect(nov2.status).toBe("done");
    // a day both missed and logged reads as logged
    expect(grid.flatMap((w) => w.cells).find((c) => c.date === "2026-11-04")!.status).toBe("partial");
    expect(grid.flatMap((w) => w.cells).find((c) => c.date === "2026-11-25")!.status).toBe("planned");
    expect(grid.flatMap((w) => w.cells).find((c) => c.date === "2026-11-28")!.status).toBe("future");
  });

  it("sparklines are each exercise against itself", () => {
    expect(sparkPath([1], 60, 20)).toBeNull();
    expect(sparkPath([100, 110, 105], 60, 20)).toMatch(/^M2\.0 18\.0 L/);
    const intel = buildGeneratorIntel(powerlifter());
    const sparks = overviewSparks(intel.history, true);
    expect(sparks.length).toBeGreaterThan(0);
    expect(new Set(sparks.map((s) => s.label)).size).toBe(sparks.length);
  });
});


describe("early current-program calibration", () => {
  const fixture = (start: string, skip?: (w:number,d:number)=>boolean) => buildRecords({
    exercises:[ex("press","Dumbbell Bench Press",{primary_muscle_group:"Chest",equipment:"Dumbbell"})],
    blocks:[{id:"early",name:"Foundation",start,weeks:4,offsets:[0,2,4],skip,days:[0,1,2].map(()=>({title:"Full body",exercises:[{id:"press",sets:3,reps:"8",rpe:"7",load:()=>20,done:()=>8,rpeLog:()=>9}]}))}],
  });
  it("surfaces a single review action for repeatable overshooting in the current program", () => {
    const intel = buildGeneratorIntel(fixture("2026-10-26"));
    const card = earlyCalibrationInsight(intel)!;
    expect(card.id).toBe("early-calibration");
    expect(card.evidence.join(" ")).toContain("Dumbbell Bench Press");
    expect(card.reviewCurrent).toContain("Preserve completed workouts");
    expect(buildInsights(intel).filter(i=>i.id===card.id)).toHaveLength(1);
  });
  it("does not review a future, expired, or untrained program", () => {
    for(const rec of [fixture("2026-11-09"),fixture("2026-09-07"),fixture("2026-10-26",()=>true)]) {
      expect(earlyCalibrationInsight(buildGeneratorIntel(rec))).toBeNull();
    }
  });
});

describe("assigned program uses the actual saved prescriptions", () => {
  it("reflects changed sets, phase focus, and exercise swaps while preserving other weeks", () => {
    const rec=powerlifter();
    const block=rec.blocks[0];
    const week=rec.weeks.find(w=>w.block_id===block.id)!;
    const day=rec.days.find(d=>d.week_id===week.id)!;
    const row=rec.rows.find(r=>r.day_id===day.id)!;
    const original=savedProgramBlocks(rec,[block.id])[0];
    expect(original.weeksSaved.flatMap(w=>w.daysSaved).find(d=>d.id===day.id)?.rowsSaved.find(r=>r.id===row.id)?.sets).toBe(row.sets);
    const changed={...rec,days:rec.days.map(d=>d.id===day.id?{...d,title:"Technical singles",focus:"Realization: test strength"}:d),rows:rec.rows.map(r=>r.id===row.id?{...r,sets:1,reps_text:"1",rpe:"9",exercise_name_override:"Technical Squat"}:r)};
    const saved=savedProgramBlocks(changed,[block.id,"missing"]);
    expect(saved).toHaveLength(1);
    const edited=saved[0].weeksSaved.flatMap(w=>w.daysSaved).find(d=>d.id===day.id)!;
    expect(edited.title).toBe("Technical singles");
    expect(edited.focus).toBe("Realization: test strength");
    expect(edited.rowsSaved.find(r=>r.id===row.id)).toMatchObject({sets:1,reps_text:"1",rpe:"9",name:"Technical Squat"});
    expect(original.weeksSaved.flatMap(w=>w.daysSaved).find(d=>d.id===day.id)?.title).toBe(day.title);
  });
  it("uses live records for assigned cards and invalidates the cached report after Apply and Undo", () => {
    const preview=readFileSync("src/components/program-intel/generator/draft-view.tsx","utf8");
    const ws=readFileSync("src/components/program-intel/generator/workstation.tsx","utf8");
    const editor=readFileSync("src/components/program-ai/edit-with-ai.tsx","utf8");
    const invalidate=readFileSync("src/lib/schedule-invalidate.ts","utf8");
    expect(preview).toContain('job.status === "assigned" ? <div');
    expect(preview).toContain("<SavedProgramWeeks records={records}");
    expect(ws).toContain("records={records.data}");
    expect(invalidate).toContain('["program-intel-records", clientId]');
    expect(editor.match(/await invalidateProgramEditQueries\(qc, target.clientId\)/g)?.length).toBe(3);
  });
});
