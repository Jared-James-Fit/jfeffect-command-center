import { describe, expect, it } from "vitest";
import { internalProgramReply } from "./internal-edit";
import type { ProgramSnapshot, CatalogExercise } from "./types";
import type { GenerationSetup } from "@/lib/program-intel/recommend";
const snap = {kind:"client",blocks:[{weeks:[{phase:"Base",days:[
  {ref:"B1W1D1",title:"Upper",lock:null,rows:[{name:"Competition Bench",cardio:false,sets:3}]},
  {ref:"B1W1D2",title:"Upper",lock:"trained",rows:[{name:"Competition Bench",cardio:false,sets:3}]}
]},{phase:"Deload",days:[{ref:"B1W2D1",title:"Upper",lock:null,rows:[{name:"Competition Bench",cardio:false,sets:3}]}]}]}]} as unknown as ProgramSnapshot;
const catalog=[{code:"X1",id:"a",name:"Dumbbell Lateral Raise",muscle:"Shoulders",equipment:"dumbbell",timeProfile:"accessory_isolation",standard:null,video:true}] as CatalogExercise[];
const equipment={items:["dumbbells"],confidence:"stated"} as GenerationSetup["equipment"];
const instruction="I think we should implement more bodybuilding/accessories but quick ones";
const input={snap,catalog,equipment,instruction,hasRestrictions:false};
describe("internal program editing",()=>{
  it("proposes the reported request without touching locked days or deloads",()=>{
    const r=internalProgramReply({...input,instruction:"[Looking at: the whole program]\n"+instruction});
    expect(r.intent).toBe("edit");
    expect(r.changes[0].ops[0]).toMatchObject({op:"add",days:["B1W1D1"],exercise:"X1",set:{sets:2,reps:"12-15",rest_seconds:60}});
  });
  it("does not guess equipment or override restrictions",()=>{
    expect(internalProgramReply({...input,equipment:{...equipment,items:[]}}).changes).toHaveLength(0);
    expect(internalProgramReply({...input,hasRestrictions:true}).changes).toHaveLength(0);
  });
  it("never silently expands scope or interprets unsupported instructions",()=>{
    expect(internalProgramReply({...input,instruction:"[Looking at: Friday]\n"+instruction}).changes).toHaveLength(0);
    expect(internalProgramReply({...input,instruction:"Don't add quick accessories"}).changes).toHaveLength(0);
  });
});
