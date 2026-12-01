/** Pure progression planning and cross-block quality checks. */
import type { BuiltBlock, BuiltExercise } from "./generator-schemas";
import type { Brain } from "./types";
import type { ExperienceLevel } from "./first-program";
import { rxForWeek } from "./program-view";

const strength = (b: Brain) => ["powerlifting","powerbuilding","general_strength"].includes(b);
const timed = (e: BuiltExercise) => /\b(?:sec|secs|seconds|min|mins|minutes)\b|\d:\d\d/i.test(e.reps);

/** Local first-program targets. Never guess loads or progress through a restriction. */
export function starterPrescription(e: BuiltExercise, x: { brain: Brain; level: ExperienceLevel; offset: number; weeks: number; blockIndex: number; blockCount: number; restricted: boolean; peak?: boolean }): BuiltExercise {
  if (timed(e) || x.restricted) return {...e,weeks:[]};
  const main = strength(x.brain) && /primary/i.test(e.role??"");
  const phase = x.blockCount>1 ? x.blockIndex/(x.blockCount-1) : 0;
  const reps = main ? (x.level==="beginner"?"4-6":x.peak?"2-4":phase>=0.75?"3-5":phase>=0.4?"4-6":"5-8") : e.reps;
  const start = x.level==="beginner"?6:7;
  const cap = x.level==="beginner"?7.5:main?8:8.5;
  const target = (w:number)=>String(Math.min(cap,start+(w<=1?0:0.5+(w>=5?0.5:0)+(w>=9?0.5:0))));
  // A planned reduction is a prescription, not only a note. Never invent a
  // max, force a heavy single on an unknown athlete, or add sets in a taper.
  const taper=x.peak===true;
  const lighter=(i:number)=>i===x.weeks-1&&(taper||x.weeks>=4&&main);
  const baseSets=taper?Math.max(1,Math.ceil(e.sets*0.7)):e.sets;
  const baseRpe=target(x.offset+1);
  const rpe=lighter(0)?"6":baseRpe;
  const sets=lighter(0)?Math.max(1,Math.ceil(baseSets*0.6)):baseSets;
  const weeks=Array.from({length:x.weeks},(_,i)=>({week:i+1,sets:lighter(i)?Math.max(1,Math.ceil(baseSets*0.6)):baseSets,rpe:lighter(i)?"6":target(x.offset+i+1)})).filter(w=>w.rpe!==rpe||w.sets!==sets);
  return {...e,sets,reps,rpe,progression:main?"Add the smallest load only when all sets reach the prescribed reps at or below target effort with consistent technique; otherwise hold or reduce.": "Add reps within the range; increase load by the smallest step when all sets reach the top at target effort. Hold or reduce when recovery or technique deteriorates.",weeks};
}

/** Compare effective prescriptions, ignoring cosmetic labels or notes. */
export function prescriptionFingerprint(b:BuiltBlock):string {
  return JSON.stringify(Array.from({length:b.weeks},(_,i)=>b.days.map(d=>d.exercises.map(e=>{
    const rx=rxForWeek(e,i+1);
    return [e.exercise_id??e.exercise_name.trim().toLowerCase(),rx.sets,rx.reps.replace(/\s+/g,"").replace(/[–—]/g,"-"),rx.rpe,rx.rir,rx.percentage,rx.percentage_of??null,e.rest_seconds??null,e.tempo??null];
  }))));
}
export function repeatedBlockIssues(blocks:BuiltBlock[],brain:Brain):Array<{block:number;previous:number;severe:boolean;text:string}>{
  const seen=new Map<string,number>();
  const out:Array<{block:number;previous:number;severe:boolean;text:string}>=[];
  const phase=(b:BuiltBlock)=>/taper|realization|peak/i.test(b.name)?"peak":/intensif/i.test(b.name)?"intensity":/accumul|foundation/i.test(b.name)?"volume":"";
  for(let i=0;i<blocks.length;i++){
    const b=blocks[i],key=prescriptionFingerprint(b),previous=seen.get(key);
    if(previous!=null){
      const prior=blocks[previous];
      const distinct=strength(brain)&&!!phase(b)&&!!phase(prior)&&phase(b)!==phase(prior);
      const actionable=b.days.every(d=>d.exercises.every(e=>timed(e)||/(?:when|once|if|until|provided)/i.test(e.progression??"")&&/(?:reps?|load|weight|rpe|rir|effort|sets?)/i.test(e.progression??"")));
      const severe=distinct||!actionable;
      out.push({block:i,previous,severe,text:`Block ${i+1} repeats the effective prescriptions of block ${previous+1}. ${distinct?"Its distinct strength phase is not reflected in the prescriptions.":!actionable?"Working exercises lack actionable progression conditions.":"Stable exercises and double progression may be intentional; confirm the continued dose and block-transition criteria."} ${severe?"Keep effective exercises, but correct the phase-specific prescription or progression condition.":""}`.trim()});
    }
    // Keep the earliest match so a different named phase cannot be hidden by an intervening duplicate.
    if(previous==null)seen.set(key,i);
  }
  return out;
}
