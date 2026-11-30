import { describe, expect, it } from "vitest";
import { historyDraft } from "@/lib/program-intel/history-draft";
import { buildGeneratorIntel } from "@/lib/program-intel/intelligence";
import { buildRecords, ex } from "./program-intel-scenarios";

function fixture() {
  const records = buildRecords({
    exercises: [ex("press", "Dumbbell Bench Press", {primary_muscle_group:"Chest", equipment:"Dumbbell"}), ex("row", "Dumbbell Row", {primary_muscle_group:"Back", equipment:"Dumbbell"})],
    blocks: [{id:"prior",name:"Hypertrophy",start:"2026-09-07",weeks:8,offsets:[0,2],days:[
      {title:"Push",exercises:[{id:"press",sets:3,reps:"8-12",rpe:"8",done:()=>12,load:w=>15+w,rpeLog:()=>7}]},
      {title:"Pull",exercises:[{id:"row",sets:3,reps:"8-12",rpe:"8",done:()=>8,load:()=>20,rpeLog:()=>9.5}]},
    ]}],
  });
  const intel=buildGeneratorIntel(records);
  const setup={...intel.recommendation.setup,brain:intel.classification.auto,daysPerWeek:2,trainingDays:["Monday","Wednesday"],weeks:12,durationMode:"default" as const,blocks:[{name:"Block 1",weeks:4,objective:"Continue"},{name:"Block 2",weeks:4,objective:"Continue"},{name:"Block 3",weeks:4,objective:"Continue"}],meetDate:null,restrictions:[],required:[],excluded:[]};
  // The underlying measured progression signal is covered by athlete-development tests.
  intel.development.progression = [
    {exerciseId:"press",exercise:"Dumbbell Bench Press",lift:null,competition:false,decision:"progress",why:"Targets met",evidence:["All reps completed"],method:"Double progression",confidence:"moderate",sessions:6,lastKg:22,pain:false},
    {exerciseId:"row",exercise:"Dumbbell Row",lift:null,competition:false,decision:"regress",why:"Repeated high effort",evidence:["Repeated high effort"],method:"Back off",confidence:"moderate",sessions:6,lastKg:20,pain:false},
  ];
  return {intel,setup};
}

describe("internal history continuation",()=>{
  it("preserves the trained split and adapts working sets across twelve weeks",()=>{
    const {intel,setup}=fixture();
    const {program}=historyDraft(intel,setup);
    expect(program.blocks.map(b=>b.weeks)).toEqual([4,4,4]);
    expect(program.blocks[0].days.map(d=>d.title)).toEqual(["Push","Pull"]);
    expect(program.blocks[0].days[0].exercises[0].progression).toBe("Double progression");
    expect(program.blocks[0].days[1].exercises[0].sets).toBe(2);
    expect(program.changes.some(c=>c.change.startsWith("Back off"))).toBe(true);
  });
  it("does not turn a low-confidence signal into a reduction",()=>{
    const {intel,setup}=fixture();
    intel.development.progression[1].confidence="low";
    expect(historyDraft(intel,setup).program.blocks[0].days[1].exercises[0].sets).toBe(3);
  });
  it("does not silently reinterpret an injury, changed frequency, or custom meet plan",()=>{
    const {intel,setup}=fixture();
    expect(()=>historyDraft(intel,{...setup,restrictions:["Pain"]})).toThrow(/restrictions/);
    expect(()=>historyDraft(intel,{...setup,daysPerWeek:3})).toThrow();
    expect(()=>historyDraft(intel,{...setup,meetDate:"2026-12-05"})).toThrow(/strategy/);
  });
  it("does not silently transfer unsupported fixed-load prescriptions",()=>{
    const {intel,setup}=fixture();
    for(const row of intel.prevRec!.rows) row.manual_override=true;
    expect(()=>historyDraft(intel,setup)).toThrow(/specialized/);
  });
});
