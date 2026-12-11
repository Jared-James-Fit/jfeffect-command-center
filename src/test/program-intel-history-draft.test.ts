import { describe, expect, it } from "vitest";
import { exerciseRow } from "@/lib/program-intel/next-program";
import { historyDraft, HistoryStrategyRequired } from "@/lib/program-intel/history-draft";
import { firstInternalDraft } from "@/lib/program-intel/first-internal-draft";
import type { CatalogExercise } from "@/lib/program-intel/next-program";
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
    expect(program.blocks[0].days[1].exercises[0].weeks).toHaveLength(1);
    expect(program.blocks[1].days[1].exercises[0].weeks).toHaveLength(0);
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
    expect(()=>historyDraft(intel,{...setup,meetDate:"2026-12-05"})).toThrow(HistoryStrategyRequired);
  });
  it("adapts a valid changed split from the same setup without exporting data or claiming a first program",()=>{
    const {intel,setup}=fixture();
    const changed={...setup,daysPerWeek:3,trainingDays:["Monday","Wednesday","Friday"],equipment:{...setup.equipment,items:["dumbbells" as const,"bench" as const],confidence:"confirmed" as const},frequency:[{target:"Chest",perWeek:2},{target:"Back",perWeek:2}],volume:[{target:"Chest",setsPerWeek:4},{target:"Back",setsPerWeek:4}],sessionMinutes:60,maxSessionMinutes:60,cardio:null};
    const catalog:CatalogExercise[]=[
      {id:"press",name:"Dumbbell Bench Press",family:null,muscle:"Chest",equipment:"Dumbbell"},
      {id:"row",name:"Dumbbell Row",family:null,muscle:"Back",equipment:"Dumbbell"},
      {id:"other-press",name:"Flat Dumbbell Bench Press",family:null,muscle:"Chest",equipment:"Dumbbell"},
      {id:"squat",name:"Goblet Squat",family:null,muscle:"Quads",equipment:"Dumbbell"},
      {id:"core",name:"Dead Bug",family:null,muscle:"Core",equipment:"bodyweight"},
    ];
    expect(()=>historyDraft(intel,changed,["frequency"])).toThrow(HistoryStrategyRequired);
    const draft=firstInternalDraft(intel,changed,catalog,{reason:"Changed training frequency",edited:["frequency"]});
    expect(draft.program.program_name).toBe("Adapted training cycle");
    expect(draft.program.blocks.every(b=>b.days.length===3&&b.days.every(d=>d.exercises.length>0))).toBe(true);
    expect(draft.program.blocks[0].days.flatMap(d=>d.exercises).some(e=>e.exercise_id==="press")).toBe(true);
    expect(draft.strategy.previous_program.outcome).toBe(intel.prevLabel);
    expect(draft.program.watch.join(" ")).toMatch(/review retained and changed/i);
    intel.development.progression[0].pain=true;
    const restricted=firstInternalDraft(intel,changed,catalog,{reason:"Changed training frequency",edited:["frequency"]});
    expect(restricted.program.blocks.flatMap(b=>b.days.flatMap(d=>d.exercises)).some(e=>e.exercise_id==="press")).toBe(false);
    expect(restricted.restrictions.join(" ")).toMatch(/pain.*Dumbbell Bench Press/i);
    expect(restricted.program.blocks.every(b=>b.days.every(d=>d.exercises.every(e=>/hold progression/i.test(e.progression??""))))).toBe(true);
    expect(()=>historyDraft(intel,{...changed,trainingDays:["Monday"]},["frequency"])).toThrow(/weekdays/);
    expect(()=>firstInternalDraft(intel,{...changed,required:[{id:"press",name:"Dumbbell Bench Press"}]},catalog,{reason:"Changed training frequency",edited:["frequency"]})).toThrow(/Required exercise/);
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
  it("does not silently transfer unsupported fixed-load prescriptions",()=>{
    const {intel,setup}=fixture();
    for(const row of intel.prevRec!.rows) row.manual_override=true;
    expect(()=>historyDraft(intel,setup)).toThrow(/specialized/);
  });
});
