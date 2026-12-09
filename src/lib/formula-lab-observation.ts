import { useEffect,useRef,useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { FORMULA_ENGINE_VERSION } from "./formula-lab";
type Offer={key:string;exerciseKey:string;name:string;equipment:string|null;state:"off"|"unavailable"|"offered";target:number|null;low:number|null;high:number|null;reps:number|null;rpe:number|null};
type Outcome={index:number;kg:number;reps:number;rpe:number|null};
const db=supabase as any;
const asKg=(n:number,unit:"kg"|"lb")=>unit==="lb"?n*.45359237:n;
/** Only a visible eligible card counts; no telemetry in preview/staff or readonly mode.
 * Records one next-open-set opportunity per workout/card/set, not rerenders.
 * Best effort only: never blocks, alters, or reports an error in the workout logger.
 */
export function useFormulaLabObservation(input:{enabled:boolean;scope:string;rowId:string;exerciseKey:string;name:string;equipment:string|null;show:boolean;hint:{target:number;low:number;high:number;unit:"kg"|"lb"}|null;plan:{reps:number;rpe:number}|null;effortPrescribed:boolean;nextIndex:number|null;outcomes:Outcome[];picks:{low:number;high:number}|null}){
  const ref=useRef<HTMLDivElement>(null);
  const [visible,setVisible]=useState(false);
  const pending=useRef(new Map<string,{signature:string;write:Promise<boolean>}>());
  const done=useRef(new Map<string,string>());
  const keyFor=(i:number)=>input.scope+"|"+input.rowId+"|"+i;
  useEffect(()=>{pending.current.clear();done.current.clear();},[input.scope,input.rowId]);
  useEffect(()=>{
    if(!input.enabled||!ref.current||typeof IntersectionObserver==="undefined"){setVisible(false);return;}
    const observer=new IntersectionObserver(entries=>setVisible(entries.some(e=>e.isIntersecting)),{threshold:.1});
    observer.observe(ref.current);
    return()=>observer.disconnect();
  },[input.enabled,input.scope,input.rowId]);
  const current=input.nextIndex==null?null:keyFor(input.nextIndex);
  const state:Offer["state"]=!input.show?"off":input.hint?"offered":"unavailable";
  const h=input.hint;
  const offer:Offer|null=current?{key:current,exerciseKey:input.exerciseKey,name:input.name,equipment:input.equipment,state,
    target:state==="offered"&&h?asKg(h.target,h.unit):null,
    low:state==="offered"&&h?asKg(input.picks?.low??h.low,h.unit):null,
    high:state==="offered"&&h?asKg(input.picks?.high??h.high,h.unit):null,
    reps:input.plan?.reps??null,rpe:input.effortPrescribed?input.plan?.rpe??null:null}:null;
  const signature=offer?JSON.stringify(offer):"";
  useEffect(()=>{
    if(!input.enabled||!visible||!offer)return;
    const previous=pending.current.get(offer.key);
    if(previous?.signature===signature)return;
    const o=offer;
    const write=(previous?.write??Promise.resolve(true)).then(async()=>{
      try{
        const {error}=await db.rpc("formula_lab_observe",{_key:o.key,_exercise_key:o.exerciseKey,_exercise_name:o.name,_equipment:o.equipment,_state:o.state,_target:o.target,_low:o.low,_high:o.high,_reps:o.reps,_rpe:o.rpe,_version:FORMULA_ENGINE_VERSION});
        if(error)throw error;return true;
      }catch{return false;}
    });
    pending.current.set(o.key,{signature,write});
  },[input.enabled,visible,signature]);
  const outcomeSignature=JSON.stringify(input.outcomes);
  useEffect(()=>{
    if(!input.enabled)return;
    const values=new Map(input.outcomes.map(x=>[keyFor(x.index),x]));
    for(const [key,o] of pending.current){
      const result=values.get(key), sig=result?JSON.stringify(result):"";
      if(done.current.get(key)===sig||(!result&&!done.current.has(key)))continue;
      done.current.set(key,sig);
      void o.write.then(async(ok)=>{
        if(!ok)return;
        try{const {error}=await db.rpc("formula_lab_outcome",{_key:key,_kg:result?.kg??null,_reps:result?.reps??null,_rpe:result?.rpe??null});if(error)done.current.delete(key);}catch{done.current.delete(key);}
      });
    }
  },[input.enabled,outcomeSignature]);
  function markApplied(index:number|null){
    if(!input.enabled||index==null)return;
    const key=keyFor(index),p=pending.current.get(key);
    if(!p)return;
    void p.write.then(async(ok)=>{if(ok){try{await db.rpc("formula_lab_outcome",{_key:key,_kg:null,_reps:null,_rpe:null,_applied:true});}catch{/* logging unaffected */}}});
  }
  return {ref,markApplied};
}
