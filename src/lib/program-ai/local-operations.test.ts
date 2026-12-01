import { describe, expect, it } from "vitest";
import { internalProgramReply } from "./internal-edit";
import type { ProgramSnapshot, CatalogExercise, RowSnap, DaySnap } from "./types";
import type { GenerationSetup } from "@/lib/program-intel/recommend";

const catalog = [
  {code:"X1",id:"bench",name:"Competition Bench",muscle:"Chest",equipment:"barbell",timeProfile:"compound",standard:null},
  {code:"X2",id:"row",name:"Dumbbell Row",muscle:"Back",equipment:"dumbbell",timeProfile:"compound",standard:null},
  {code:"X3",id:"raise",name:"Dumbbell Lateral Raise",muscle:"Shoulders",equipment:"dumbbell",timeProfile:"accessory_isolation",standard:null}
] as CatalogExercise[];
const row = (ref:string,ex:CatalogExercise,sets=3):RowSnap => ({ref,id:ref,exerciseId:ex.id,name:ex.name,sets,timeProfile:ex.timeProfile,cardio:false,reps:"8",rpe:"7",percentage:null,loadKg:null,loadLb:null} as RowSnap);
const day = (ref:string,lock:DaySnap["lock"]=null):DaySnap => ({ref,id:ref,title:"Upper",lock,rows:[row(ref+"E1",catalog[0]),row(ref+"E2",catalog[1])]} as DaySnap);
const snap = {kind:"client",blocks:[
  {ref:"B1",name:"Base",weeks:[{ref:"B1W1",weekIndex:1,phase:"Base",days:[day("B1W1D1"),day("B1W1D2","trained")]}]},
  {ref:"B2",name:"Strength",weeks:[{ref:"B2W1",weekIndex:1,phase:"Strength",days:[day("B2W1D1"),day("B2W1D2")]},{ref:"B2W2",weekIndex:2,phase:"Deload",days:[day("B2W2D1")]}]}
]} as ProgramSnapshot;
const equipment={items:["dumbbells"],confidence:"stated"} as GenerationSetup["equipment"];
const ask=(instruction:string,restrictions=false)=>internalProgramReply({instruction,snap,catalog,equipment,hasRestrictions:restrictions});
const ops=(instruction:string)=>ask(instruction).changes.flatMap(c=>c.ops);
describe("private Cleo operation compiler",()=>{
  it("changes a prescription across eligible future rows, never trained or protected weeks",()=>{
    expect(ops("Set Competition Bench to 3 x 5 at RPE 7")).toEqual([{op:"update",rows:["B1W1D1E1","B2W1D1E1","B2W1D2E1"],set:{sets:3,reps:"5",rpe:"7"}}]);
  });
  it("scopes explicit block and named week",()=>{
    expect(ops("Set Competition Bench sets to 4 in block 2")[0]).toMatchObject({rows:["B2W1D1E1","B2W1D2E1"],set:{sets:4}});
    expect(ops("[Looking at: Week 1 of “Strength”]\nSet Competition Bench sets to 4")[0]).toMatchObject({rows:["B2W1D1E1","B2W1D2E1"]});
  });
  it("adds total weekly sets rather than adding the full count to every row",()=>{
    const edit=ops("Increase back volume by 2 sets in block 2");
    expect(edit).toEqual([{op:"update",rows:["B2W1D1E2","B2W1D2E2"],set:{sets:4}}]);
  });
  it("allows an explicit exercise removal or reorder",()=>{
    expect(ops("Remove Dumbbell Row in block 2")[0]).toMatchObject({op:"remove",rows:["B2W1D1E2","B2W1D2E2"]});
    expect(ops("Move Dumbbell Row first in block 2")[0]).toMatchObject({op:"move",position:1});
  });
  it("requires unique selected workout for adding exercises",()=>{
    const scoped="[Looking at: Week 1 · Day 1 “Upper” of “Strength”]\n";
    expect(ops(scoped+"Add Dumbbell Lateral Raise 2 x 12 at RPE 7")[0]).toMatchObject({op:"add",days:["B2W1D1"],exercise:"X3",set:{sets:2,reps:"12",rpe:"7"}});
    expect(ops("Add Dumbbell Lateral Raise 2 x 12")).toHaveLength(0);
  });
  it("does not guess scopes, execute negation or increase volume under restrictions",()=>{
    expect(ops("[Looking at: Week 1]\nRemove Dumbbell Row")).toHaveLength(0);
    expect(ops("Don't remove Dumbbell Row")).toHaveLength(0);
    expect(ask("Increase back volume",true).changes).toHaveLength(0);
    expect(ops("Remove all exercises")).toHaveLength(0);
    expect(ops("Set Competition Bench sets to 100")).toHaveLength(0);
  });
});

describe("private block coaching",()=>{
  it("reviews all scoped weeks and identifies repeated adjacent prescriptions",()=>{
    const repeated = JSON.parse(JSON.stringify(snap)) as ProgramSnapshot;
    repeated.blocks[1].weeks=JSON.parse(JSON.stringify(repeated.blocks[0].weeks).replace(/B1W/g,"B2W"));
    const result=internalProgramReply({instruction:"Review the program",snap:repeated,catalog,equipment,hasRestrictions:false});
    expect(result.answer).toContain("Identical adjacent block prescriptions");
    expect(result.changes).toHaveLength(0);
    expect(ask("[Looking at: Week 1 of “Strength”]\nCheck this week's volume").answer).toContain("Strength W1");
  });
  it("only adjusts eligible main lifts in one block, preserving locked and deload work",()=>{
    const copy=JSON.parse(JSON.stringify(snap)) as ProgramSnapshot;
    for(const b of copy.blocks)for(const w of b.weeks)for(const d of w.days){
      d.rows[0].timeProfile="main_lift";
      d.rows[0].reps="8";
      d.rows[0].rpe="8";
    }
    const result=internalProgramReply({instruction:"Make Block 2 more strength-focused",snap:copy,catalog,equipment,hasRestrictions:false});
    expect(result.changes.flatMap(c=>c.ops)).toEqual([
      {op:"update",rows:["B2W1D1E1"],set:{reps:"5",rpe:"7.5"}},
      {op:"update",rows:["B2W1D2E1"],set:{reps:"5",rpe:"7.5"}}
    ]);
    expect(internalProgramReply({instruction:"Make Block 2 more strength-focused",snap:copy,catalog,equipment,hasRestrictions:true}).changes).toHaveLength(0);
  });
});
