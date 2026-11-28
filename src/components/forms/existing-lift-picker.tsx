import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {supabase} from "@/integrations/supabase/client";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from "@/components/ui/dialog";
export type Clip={ref:string;title:string;detail:string;date?:string;weight?:{value:string;unit:"kg"|"lb"};reps?:number;rpe?:number;notes?:string};
const numberOrUndefined=(x:unknown)=>x!==null&&x!==undefined&&String(x).trim()!==""&&Number.isFinite(Number(x))?Number(x):undefined;
const localDate=(x:unknown)=>{if(typeof x!=="string")return undefined;const d=new Date(x);return Number.isFinite(d.getTime())?`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`:undefined;};
export function ExistingLiftPicker({clientId,value,disabled,onPick,compact=false,controlledOpen,onOpenChange}:{clientId:string;value:string;disabled:boolean;onPick:(clip:Clip|null)=>void;compact?:boolean;controlledOpen?:boolean;onOpenChange?:(open:boolean)=>void}){
 const [internalOpen,setInternalOpen]=useState(false),[search,setSearch]=useState("");
 const open=controlledOpen??internalOpen;
 const setOpen=(next:boolean)=>{if(controlledOpen===undefined)setInternalOpen(next);onOpenChange?.(next);};
 const query=useQuery({queryKey:["prep-existing-lifts",clientId],enabled:open,queryFn:async()=>{
 const db=supabase as any;
 const [set,lift]=await Promise.all([
 db.from("pl_set_videos").select("id,exercise_name,label,created_at,result_id,warmup_id").eq("client_id",clientId).is("deleted_at",null).order("created_at",{ascending:false}).limit(100),
 db.from("lift_videos").select("id,exercise,load_text,reps,rpe,date_performed,created_at,status").eq("client_id",clientId).neq("status","Archived").not("video_storage_path","is",null).order("created_at",{ascending:false}).limit(100)]);
 if(set.error&&lift.error)throw Error("Couldn't load existing lifts");
 const resultIds=[...new Set<string>((set.data??[]).map((v:any)=>v.result_id).filter(Boolean))],warmupIds=[...new Set<string>((set.data??[]).map((v:any)=>v.warmup_id).filter(Boolean))];
 const [results,warmups]=await Promise.all([
 resultIds.length?db.from("pl_row_results").select("id,actual_load,actual_load_unit,actual_load_kg,actual_reps,actual_rpe_num,notes,completed_at").eq("client_id",clientId).in("id",resultIds):{data:[]},
 warmupIds.length?db.from("pl_warmup_sets").select("id,load,unit,reps,rpe,created_at").eq("client_id",clientId).in("id",warmupIds):{data:[]}]);
 const byResult=new Map<string,any>((results.data??[]).map((v:any)=>[v.id,v])),byWarmup=new Map<string,any>((warmups.data??[]).map((v:any)=>[v.id,v]));
 const clips:Clip[]=[...(set.data??[]).map((v:any)=>{
   const result=byResult.get(v.result_id),warmup=byWarmup.get(v.warmup_id);
   const unit=String(result?.actual_load_unit??warmup?.unit??"").toLowerCase();
   const load=numberOrUndefined(result?.actual_load??warmup?.load);
   const kg=numberOrUndefined(result?.actual_load_kg);
   const weight=load!==undefined&&(unit==="kg"||unit==="lb")?{value:String(load),unit:unit as "kg"|"lb"}:kg!==undefined?{value:String(kg),unit:"kg" as const}:undefined;
   const reps=numberOrUndefined(result?.actual_reps??warmup?.reps),rpe=numberOrUndefined(result?.actual_rpe_num??warmup?.rpe),date=localDate(result?.completed_at);
   return {ref:"set:"+v.id,title:v.exercise_name??v.label??"Workout video",weight,reps,rpe,date,notes:result?.notes??undefined,detail:[v.label,weight&&weight.value+" "+weight.unit,reps!==undefined?reps+" reps":null,rpe!==undefined?"RPE "+rpe:null,date??("Uploaded "+String(v.created_at).slice(0,10))].filter(Boolean).join(" · ")};
 }),
 ...(lift.data??[]).map((v:any)=>{const m=String(v.load_text??"").match(/^(\d+(?:\.\d+)?)\s*(kg|lb)s?$/i);return {ref:"lift:"+v.id,title:v.exercise??"Lift video",detail:[v.load_text,v.date_performed].filter(Boolean).join(" · "),date:v.date_performed??undefined,weight:m?{value:m[1],unit:m[2].toLowerCase() as "kg"|"lb"}:undefined,reps:v.reps??undefined,rpe:v.rpe??undefined};})];
 return {clips,partial:!!set.error||!!lift.error||!!results.error||!!warmups.error};
 }});
 return <div className={controlledOpen===undefined?"space-y-1":"contents"}>{controlledOpen===undefined&&<>{value&&<p className="text-xs text-muted-foreground">{compact?"Video linked":"Existing lift linked · no duplicate upload"}</p>}{!disabled&&<div className="flex gap-2"><Button size="sm" variant="outline" type="button" className={compact?"min-h-11 px-2 text-xs":undefined} onClick={()=>setOpen(true)}>{compact?(value?"Change":"Saved lift"):(value?"Change existing lift":"Use existing lift")}</Button>{value&&<Button size="sm" variant="ghost" type="button" className={compact?"min-h-11 px-2 text-xs":undefined} onClick={()=>onPick(null)}>Unlink</Button>}</div>}</>}
 <Dialog open={open} onOpenChange={setOpen}><DialogContent className="max-h-[85svh] overflow-y-auto"><DialogHeader><DialogTitle>Use an existing lift</DialogTitle><DialogDescription>Choose footage already saved to your account. No re-upload needed.</DialogDescription></DialogHeader><Input placeholder="Search exercises" value={search} onChange={e=>setSearch(e.target.value)}/>{query.isPending?<p>Loading lifts…</p>:query.isError?<Button onClick={()=>void query.refetch()}>Retry</Button>:<>{query.data?.partial&&<p className="text-xs text-muted-foreground">Some sources are unavailable.</p>}{query.data?.clips.filter(c=>(c.title+" "+c.detail).toLowerCase().includes(search.toLowerCase())).map(c=><button type="button" key={c.ref} className="block w-full rounded-lg border p-3 text-left" onClick={()=>{onPick(c);setOpen(false);}}><p className="font-medium">{c.title}</p><p className="text-xs text-muted-foreground">{c.detail}</p></button>)}{!query.data?.clips.length&&<p className="text-sm text-muted-foreground">No saved lifts available. Upload a video instead.</p>}</>}</DialogContent></Dialog></div>;
}
