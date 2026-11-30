import { describe, expect, it } from "vitest";
import { exerciseRow } from "@/lib/program-intel/next-program";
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

function addTreadmill(intel: ReturnType<typeof buildGeneratorIntel>) {
  intel.exercises.set("walk", ex("walk", "Treadmill Walk", {counts_toward_volume:false}));
  const press = intel.prevRec!.rows.filter(r=>r.exercise_id==="press");
  for (const row of press) intel.prevRec!.rows.push({...row,id:row.id+"-walk",exercise_id:"walk",sort_order:1,sets:1,reps_text:null,rpe:null,measurement_type:"time",duration_seconds:1200,notes:"Incline 5%; easy pace."});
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
  it("holds progression with restrictions and still rejects unsupported frequency or meet plans",()=>{
    const {intel,setup}=fixture();
    const restricted = historyDraft(intel,{...setup,restrictions:["Pain"]});
    expect(restricted.restrictions).toContain("Pain");
    expect(restricted.program.blocks[0].days[0].exercises[0].progression).toMatch(/no progression/);
    expect(restricted.program.watch.join(" ")).toMatch(/manual review/);
    expect(()=>historyDraft(intel,{...setup,daysPerWeek:3})).toThrow();
    expect(()=>historyDraft(intel,{...setup,meetDate:"2026-12-05"})).toThrow(/strategy/);
  });
  it("retains fresh record restrictions even if the setup clears them",()=>{
    const {intel,setup}=fixture();
    intel.recommendation.setup.restrictions=["Knee restriction"];
    const draft=historyDraft(intel,setup);
    expect(draft.restrictions).toEqual(["Knee restriction"]);
    expect(draft.program.blocks[0].days[0].exercises[0].progression).toMatch(/no progression/);
  });
  it("does not copy a pain-related exercise into an otherwise empty day",()=>{
    const {intel,setup}=fixture();
    intel.development.progression[0].pain=true;
    expect(()=>historyDraft(intel,{...setup,restrictions:["Pain"]})).toThrow(/no exercises/);
  });
  it("continues treadmill cardio with its recorded duration and notes without applying strength deloads",()=>{
    const {intel,setup}=fixture();
    addTreadmill(intel);
    const draft=historyDraft(intel,{...setup,cardio:null});
    for(const block of draft.program.blocks) {
      const walk=block.days[0].exercises.find(e=>e.exercise_id==="walk")!;
      expect(walk.reps).toBe("20 min");
      expect(walk.weeks).toEqual([]);
      expect(exerciseRow(walk,4,1)).toMatchObject({measurement_type:"time",duration_seconds:1200,sets:1,notes:expect.stringContaining("Incline 5%")});
    }
  });
  it("does not create a duplicate row when an independent training-day cardio plan covers it",()=>{
    const {intel,setup}=fixture();
    addTreadmill(intel);
    const plan={source:"plan" as const,origin:"coach" as const,trainingDay:{type:"Treadmill Walk",minutes:20,perWeek:2,weekdays:[],incline:5,zone:null},restDay:null,updatedAt:null,done:null,why:"Existing target"};
    const draft=historyDraft(intel,{...setup,cardio:plan});
    expect(draft.program.blocks[0].days[0].exercises.some(e=>e.exercise_id==="walk")).toBe(false);
    expect(draft.setup.cardio).toEqual(plan);
    const proposed=historyDraft(intel,{...setup,cardio:{...plan,source:"proposed",origin:null}});
    expect(proposed.program.blocks[0].days[0].exercises.some(e=>e.exercise_id==="walk")).toBe(true);
    expect(proposed.setup.cardio?.trainingDay).toBeNull();
  });
  it("rejects unverified cardio duration rather than inventing a dose",()=>{
    const {intel,setup}=fixture();
    addTreadmill(intel);
    for(const row of intel.prevRec!.rows.filter(r=>r.exercise_id==="walk")) row.duration_seconds=null;
    expect(()=>historyDraft(intel,{...setup,cardio:null})).toThrow(/valid duration/);
  });
  it("preserves explicit backoffs and avoids duplicated cardio even with restrictions",()=>{
    const {intel,setup}=fixture();
    addTreadmill(intel);
    const rec=intel.prevRec!;
    for(const row of [...rec.rows].filter(r=>r.exercise_id==="press")){
      row.notes="Top set";
      row.sets=1;
      rec.rows.push({...row,id:row.id+"-backoff",sort_order:2,notes:"Backoff — 12% below",sets:2,rpe:null,rir:null,percentage:null});
    }
    const plan={source:"plan" as const,origin:"coach" as const,trainingDay:{type:"Treadmill Walk",minutes:20,perWeek:2,weekdays:[],incline:5,zone:null},restDay:null,updatedAt:null,done:null,why:"Existing target"};
    const draft=historyDraft(intel,{...setup,restrictions:["Review knee"],cardio:plan});
    const rows=draft.program.blocks[0].days[0].exercises;
    expect(rows.some(r=>r.exercise_id==="walk")).toBe(false);
    expect(rows[1]).toMatchObject({percentage:88,percentage_of:"top_set",sets:2});
    expect(exerciseRow(rows[1],1,1)).toMatchObject({percentage:88,percentage_basis:"top_set"});
  });
  it("flags missing or unanchored backoff targets for review without inventing load",()=>{
    const {intel,setup}=fixture();
    for(const row of intel.prevRec!.rows.filter(r=>r.exercise_id==="press")){row.rpe=null;row.rir=null;row.percentage=null;row.notes="Backoff — 12% below";}
    const draft=historyDraft(intel,setup);
    expect(draft.reviewItems.join(" ")).toMatch(/missing effort or load target/);
    expect(draft.program.blocks[0].days[0].exercises[0]).toMatchObject({rpe:null,percentage:null});
  });
  it("does not silently transfer unsupported fixed-load prescriptions",()=>{
    const {intel,setup}=fixture();
    for(const row of intel.prevRec!.rows) row.manual_override=true;
    expect(()=>historyDraft(intel,setup)).toThrow(/specialized/);
  });
});
