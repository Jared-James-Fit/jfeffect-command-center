import { invalidateRecoveryLogs } from "@/lib/activity/queries";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { fetchAllPages } from "@/lib/supabase-paginate";
import { atlasView, regionBox, hasDeep, type ViewKey } from "@/lib/pain/anatomy/atlas";
import { partForPlace, viewForPlace } from "@/lib/pain/anatomy/place-view";
import { AnatomyFigure, placeKey } from "@/components/pain/anatomy-figure";
import { siteOf } from "@/lib/pain/sites";
import { classLabel, symptomClass } from "@/lib/pain/symptoms";
import { placeLabel } from "@/lib/pain/report";
import { URGENT_SIGNS, needsSafetyNotice } from "@/lib/pain/safety";
import type { PainFlag } from "@/lib/analytics/today-recovery";
import type { SafetyPick } from "@/lib/pain/safety";

const sb = supabase as any;
const FUNCTION: Record<string,string> = {
  hamstring:"The hamstrings bend the knee and most also extend the hip; they help control running, hinging and deceleration.",
  knee:"The knee transfers force between the thigh and lower leg and allows bending, straightening and limited rotation.",
  neck:"The cervical muscles support the head, control neck movement and assist posture.",
  shoulder_blade:"The shoulder blade provides a moving base for the shoulder and transfers force between the arm and trunk.",
  shoulder:"The shoulder muscles move and stabilize the upper arm through a wide range of motion.",
  low_back:"The lower back helps support the trunk and transfer force between the hips and upper body.",
  upper_back:"The upper back supports trunk posture and shoulder blade movement.",
  mid_back:"The thoracic region supports the trunk, rib cage and rotation.",
  elbow:"The elbow allows bending and straightening the arm; nearby structures help rotate the forearm.",
  wrist_hand:"The wrist and hand position the fingers and transfer grip forces to the forearm.",
  ankle_foot:"The foot and ankle support weight, balance, shock absorption and propulsion.",
  calf:"The calf muscles help point the ankle and propel the body; the gastrocnemius also crosses the knee.",
  quad:"The quadriceps straighten the knee; the rectus femoris also assists hip flexion.",
  glute:"The gluteal muscles move and stabilize the hip and pelvis.",
  hip_groin:"The hip and surrounding muscles transmit load, move the leg and stabilize the pelvis.",
  upper_arm:"Upper arm muscles help control the elbow and shoulder.",
  abs:"The abdominal muscles support trunk control, breathing and force transfer.",
  chest:"Chest muscles assist arm movement; the chest also contains non-muscular structures.",
  shin:"The front and sides of the lower leg help control the foot and ankle.",
  jaw:"Jaw muscles move the mandible for chewing and speaking; jaw pain can have several causes.",
  head:"The head contains sensory organs and the brain; a reported location does not identify a cause.",
  face:"The face contains muscles, nerves, sensory organs and other structures.",
  ribs:"The ribs protect organs and move with breathing.",
};
const NON_MUSCLE = new Set(["head","face","jaw","general","other","chest"]);
const STATUS: Record<string,string> = { better:"Improving",same:"About the same",worse:"Worsening",resolved:"Reported resolved",unsure:"Unsure" };
type Original = { id:string; reported_at:string; reported_on:string; score:number|null; note:string|null; exercise_name:string|null; feel:string[]|null; timing:string[]|null; impact:string|null; severity:string|null; trigger:string|null; continues_id:string|null; region:string; side:"L"|"R"|null; site:string|null; symptom:string|null };
type Update = {id:string;report_id:string|null;created_at:string;created_by:string;score:number|null;status:string;note:string|null;original_report?:{note?:string|null;reported_at?:string;score?:number|null}};
const stamp = (s:string) => {const d=new Date(s);return Number.isFinite(d.getTime())?d.toLocaleString(undefined,{month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit"}):s;};

function InjuryAtlas({report}:{report:PainFlag}) {
  const initial = viewForPlace(report.site,report.region,report.side);
  const [viewKey,setViewKey]=useState<ViewKey>(initial.view);
  const [deep,setDeep]=useState(!!siteOf(report.site)?.deep);
  const view=atlasView(viewKey,viewKey==="side"&&report.side==="L"?"L":"R");
  const exact=!!report.site&&!siteOf(report.site)?.listOnly;
  const part=partForPlace(view,report.site,report.region,report.side);
  const b=part?.box??regionBox(view,report.region,report.side,{deep:true});
  const size=b?Math.max(b.w,b.h)*1.65+30:0;
  const box=b?{x:b.x+b.w/2-size/2,y:b.y+b.h/2-size/2,w:size,h:size}:null;
  const picked=new Set<string>();
  const areas=new Set<string>();
  if(exact&&report.site){if(report.side||siteOf(report.site)?.midline)picked.add(placeKey(report.site,report.side));}
  else if(report.side)areas.add(report.region+":"+report.side);
  const canDeep=hasDeep(view,report.region);
  return <div className="space-y-2" data-injury-atlas>
    {box?<div className="relative mx-auto h-[clamp(180px,28dvh,260px)] w-full overflow-hidden rounded-2xl bg-[#0b0b0d]">
      <AnatomyFigure view={view} box={box} deep={deep&&canDeep} picked={picked} pickedAreas={areas} detail className="h-full w-full"/>
      {b && part && (report.side || siteOf(report.site)?.midline) && <svg key={viewKey+":"+deep+":"+part.id} className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} aria-hidden>
        <ellipse data-injury-ripple cx={b.x+b.w/2} cy={b.y+b.h/2} rx={Math.max(7,b.w*.54)} ry={Math.max(7,b.h*.54)} fill="none" stroke="#c3f2f9" strokeWidth={1.8} vectorEffect="non-scaling-stroke" opacity=".65"/>
      </svg>}
      <style>{`@media(prefers-reduced-motion:no-preference){[data-injury-atlas] [data-injury-ripple]{transform-box:fill-box;transform-origin:center;animation:injury-selected-ripple 1.35s ease-out 2;animation-delay:.3s;animation-fill-mode:both}@keyframes injury-selected-ripple{0%{transform:scale(.94);opacity:.8}100%{transform:scale(1.32);opacity:0}}}`}</style>
    </div>:<p className="text-xs text-muted-foreground">No specific anatomy is available for this reported location.</p>}
    <div className="flex flex-wrap items-center justify-center gap-2">
      {(["front","back","side"] as const).filter(v=>partForPlace(atlasView(v,v==="side"&&report.side==="L"?"L":"R"),report.site,report.region,report.side)).map(v=><button type="button" key={v} aria-pressed={viewKey===v} onClick={()=>setViewKey(v)} className={`min-h-10 rounded-lg px-3 text-xs capitalize ${viewKey===v?"bg-muted font-semibold":"text-muted-foreground"}`}>{v}</button>)}
      {canDeep&&<button type="button" aria-pressed={deep} onClick={()=>setDeep(d=>!d)} className="min-h-10 rounded-lg border px-3 text-xs">{deep?"Surface":"Deeper"}</button>}
    </div>
    <p className="text-center text-xs text-muted-foreground">{exact?"Reported location":"Regional view; exact structure not established"}. Illustration, not a scan.</p>
  </div>;
}

export function InjuryDetail({report,clientId}:{report:PainFlag;clientId?:string}) {
  const qc=useQueryClient();
  const [status,setStatus]=useState("unsure");
  const [score,setScore]=useState("");
  const [note,setNote]=useState("");
  const [editing,setEditing]=useState(false);
  const [error,setError]=useState("");
  const history=useQuery({queryKey:["injury-detail",clientId,report.region,report.site,report.side,report.symptom],enabled:!!clientId,queryFn:async()=>{
    let q=sb.from("pain_reports").select("*").eq("client_id",clientId).eq("region",report.region);
    q=report.site?q.eq("site",report.site):q.is("site",null);
    q=report.side?q.eq("side",report.side):q.is("side",null);
    const originals=await fetchAllPages((from,to)=>q.order("reported_at",{ascending:false}).order("id").range(from,to)) as Original[];
    return originals.filter(o=>(o.symptom??null)===(report.symptom??null));
  }});
  const originals=history.data??[];
  const followups=useQuery({queryKey:["injury-updates",clientId,report.region,report.site,report.side,report.symptom,originals.map(o=>o.id)],enabled:!!clientId&&originals.length>0,queryFn:async()=>{
    const ids=originals.map(p=>p.id);
    const updates: Update[]=[];
    for(let i=0;i<ids.length;i+=100){
      const rows=await fetchAllPages((from,to)=>sb.from("pain_report_updates").select("*").eq("client_id",clientId).in("report_id",ids.slice(i,i+100)).order("created_at",{ascending:false}).order("id").range(from,to));
      updates.push(...rows as Update[]);
    }
    return updates;
  }});
  const original=originals.find(p=>p.id===report.reportId);
  const updates=(followups.data??[]).filter(u=>u.report_id===report.reportId).sort((a,b)=>b.created_at.localeCompare(a.created_at));
  const latest=updates[0];
  const rating=latest?latest.score:report.score;
  const save=useMutation({mutationFn:async()=>{
    if(!clientId||!original)throw Error("Original report unavailable.");
    if(status==="resolved"&&score!=="0")throw Error("Select 0/10 if you are reporting that symptoms resolved.");
    if(!note.trim()&&score===""&&status==="unsure")throw Error("Add a note, rating or progress status.");
    const {error}=await sb.from("pain_report_updates").insert({client_id:clientId,report_id:original.id,status,score:score===""?null:Number(score),note:note.trim()||null});
    if(error)throw error;
  },onSuccess:()=>{setEditing(false);setNote("");setScore("");setStatus("unsure");setError("");if(clientId)invalidateRecoveryLogs(qc,clientId);},onError:()=>setError("Update could not be saved. Your note is still here; try again.")});
  const safety=report.severe||report.cls==="nerve"||!!original&&needsSafetyNotice([{region:original.region,side:original.side,score:original.score,severity:original.severity,feel:original.feel,trigger:original.trigger,timing:original.timing,symptom:original.symptom} as SafetyPick]);
  return <article className="space-y-4" data-injury-detail>
    <div><h3 className="text-xl font-semibold">{report.label}</h3><p className="text-xs text-muted-foreground">{classLabel(report.cls)} · {report.reportedAt?stamp(report.reportedAt):report.day}</p></div>
    <InjuryAtlas report={report}/>
    <div className="grid grid-cols-2 gap-3 rounded-xl bg-muted/40 p-3"><div><p className="text-xs text-muted-foreground">Last reported rating</p><p className="text-xl font-semibold">{rating!=null?rating+"/10":"Not rated"}</p></div><div><p className="text-xs text-muted-foreground">Reported progress</p><p className="font-medium">{latest?STATUS[latest.status]:"Not reassessed"}</p>{latest&&<p className="text-xs text-muted-foreground">{stamp(latest.created_at)}</p>}</div></div>
    <div><h4 className="text-sm font-semibold">Anatomical function</h4>{siteOf(report.site)?.anat&&<p className="mt-1 text-sm font-medium">{siteOf(report.site)?.anat}</p>}<p className="mt-1 text-sm text-muted-foreground">{FUNCTION[report.region]??"The reported area identifies a location, not a confirmed injured structure."}</p></div>
    <div className="space-y-2 border-t pt-3"><h4 className="text-sm font-semibold">Recovery guidance</h4>
      {latest?.status==="resolved"?<p className="text-sm">You reported that this symptom resolved.</p>:safety||latest?.status==="worse"?<p className="text-sm">Get this assessed by a qualified clinician before loading the area hard again. Do not push through worsening symptoms.</p>:NON_MUSCLE.has(report.region)||report.cls==="general"?<p className="text-sm">Do not assume these symptoms are muscle fatigue. If they recur, worsen or interfere with training, speak with a healthcare professional.</p>:<p className="text-sm">Avoid movements that aggravate symptoms. Consider temporarily reducing load or range and keeping comfortable movement. Increase training gradually only if symptoms tolerate it; seek assessment if symptoms persist or limit function.</p>}
      <details open={safety||undefined} className="text-xs text-muted-foreground"><summary className="min-h-11 cursor-pointer py-3 font-medium">When to seek urgent help</summary><p>Seek urgent medical help if there is {URGENT_SIGNS.join("; ")}.</p></details>
      <p className="text-xs text-muted-foreground">General education, not a diagnosis, rehabilitation prescription or clearance to train.</p>
    </div>
    <div className="space-y-2 border-t pt-3"><h4 className="text-sm font-semibold">Original report &amp; notes</h4>
      {history.isLoading?<p className="text-xs text-muted-foreground">Loading report history…</p>:history.isError?<p className="text-sm text-muted-foreground">History could not be loaded. <button type="button" onClick={()=>void history.refetch()} className="underline">Retry</button></p>:!original?<p className="text-xs text-muted-foreground">This summary has no linked structured report. No note can be edited here.</p>:<>
      <p className="text-sm whitespace-pre-wrap">{original.note||"No original note saved."}</p>{original.exercise_name&&<p className="text-xs text-muted-foreground">Reported exercise: {original.exercise_name}</p>}
      {latest&&<div className="rounded-lg bg-muted/40 p-3"><p className="text-xs text-muted-foreground">Latest update · {stamp(latest.created_at)}</p><p className="text-sm whitespace-pre-wrap">{latest.note||STATUS[latest.status]}</p></div>}
      {followups.isError?<p role="status" className="text-xs text-muted-foreground">Update history is unavailable. The original report is still visible. <button type="button" onClick={()=>void followups.refetch()} className="underline">Retry</button></p>:followups.isLoading?<p className="text-xs text-muted-foreground">Loading follow-ups…</p>:!editing?<button type="button" className="min-h-11 w-full rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground" onClick={()=>setEditing(true)}>Log injury update</button>:<div className="space-y-2 rounded-xl border p-3">
        <label className="block text-xs">Progress<select value={status} onChange={e=>setStatus(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border bg-background px-2 text-sm">{Object.entries(STATUS).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
        <label className="block text-xs">Current pain (optional)<select value={score} onChange={e=>setScore(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border bg-background px-2 text-sm"><option value="">Not rated</option>{Array.from({length:11},(_,i)=><option key={i} value={i}>{i}/10</option>)}</select></label>
        <label className="block text-xs">Note<textarea value={note} onChange={e=>setNote(e.target.value)} maxLength={1000} rows={3} className="mt-1 w-full rounded-lg border bg-background p-2 text-sm" placeholder="What changed? What movements affect it?"/></label>
        {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex gap-2"><button type="button" className="min-h-11 flex-1 rounded-lg border text-sm" onClick={()=>setEditing(false)}>Cancel</button><button type="button" disabled={save.isPending||(status==="resolved"&&score!=="0")||(!note.trim()&&score===""&&status==="unsure")} onClick={()=>save.mutate()} className="min-h-11 flex-1 rounded-lg bg-primary text-sm text-primary-foreground disabled:opacity-50">{save.isPending?"Saving…":"Save update"}</button></div>
        <p className="text-xs text-muted-foreground">Creates a dated observation; previous notes remain unchanged.</p>
      </div>}
      </>}
    </div>
    <details className="border-t pt-1"><summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">History at this location</summary><p className="mb-2 text-xs text-muted-foreground">Earlier reports may be separate episodes. Only explicitly linked reports are related.</p>
      {originals.map(o=><div key={o.id} className="space-y-2 border-t py-3"><p className="text-sm font-medium">{stamp(o.reported_at)} · {o.score!=null?o.score+"/10":"Not rated"}</p><p className="text-xs text-muted-foreground">{o.continues_id?"Linked follow-up report":"Original report"}</p>{o.note&&<p className="whitespace-pre-wrap text-sm">{o.note}</p>}{(followups.data??[]).filter(u=>u.report_id===o.id).sort((a,b)=>b.created_at.localeCompare(a.created_at)).map(u=><div key={u.id} className="ml-2 border-l pl-3"><p className="text-xs text-muted-foreground">{stamp(u.created_at)} · {STATUS[u.status]}{u.score!=null?" · "+u.score+"/10":""}</p>{u.note&&<p className="whitespace-pre-wrap text-sm">{u.note}</p>}{u.original_report?.note&&u.original_report.note!==o.note&&<p className="text-xs text-muted-foreground">Original note at update: {u.original_report.note}</p>}</div>)}</div>)}
    </details>
  </article>;
}

/** Full history is loaded only after the user expands the archive; no recent-only cut-off. */
export function InjuryArchive({clientId,onPick,inline=false}:{clientId:string;onPick:(report:PainFlag)=>void;inline?:boolean}) {
  const [expanded,setExpanded]=useState(false);
  const [limit,setLimit]=useState(20);
  const [year,setYear]=useState(String(new Date().getFullYear()));
  const [group,setGroup]=useState<"recent"|"region"|"date">("recent");
  const history=useQuery({queryKey:["injury-archive",clientId],enabled:inline||expanded,queryFn:async()=>await fetchAllPages((from,to)=>sb.from("pain_reports").select("*").eq("client_id",clientId).order("reported_at",{ascending:false}).order("id").range(from,to)) as Original[]});
  const rows=history.data??[];
  const years=[...new Set([String(new Date().getFullYear()),...rows.map(o=>o.reported_on.slice(0,4))])].sort().reverse();
  const filtered=rows.filter(o=>o.reported_on.startsWith(year));
  const grouped=new Map<string,Original[]>();
  for(const o of filtered){
    const key=group==="region"?placeLabel({...o,side:null,site:null}):group==="date"?o.reported_on.slice(0,10):"Recent";
    grouped.set(key,[...(grouped.get(key)??[]),o]);
  }
  const report=(o:Original)=>{
    const cls=symptomClass({region:o.region,site:o.site,symptom:o.symptom,score:o.score,severity:o.severity,feel:o.feel??[],timing:o.timing??[]});
    const flag:PainFlag={reportId:o.id,reportedAt:o.reported_at,day:o.reported_on,label:placeLabel(o),score:o.score,severe:(o.score??0)>=7||o.severity==="severe",muscles:[],relevant:false,cls,region:o.region,side:o.side,site:o.site??null,symptom:o.symptom??null};
    return <button type="button" key={o.id} className="flex min-h-12 w-full items-center justify-between gap-2 py-2 text-left" onClick={()=>onPick(flag)}><span><span className="block text-sm font-medium">{flag.label}</span><span className="text-xs text-muted-foreground">{classLabel(cls)} · {stamp(o.reported_at)}</span></span><span className="shrink-0 text-xs text-muted-foreground">{o.score!=null?o.score+"/10":"Not rated"} ›</span></button>;
  };
  let remaining=limit;
  const content=<div className="space-y-3" data-injury-archive>
    <div className="flex items-center gap-2">
      <div className="flex flex-1 rounded-lg bg-muted/50 p-1" role="group" aria-label="Group reports">{(["recent","region","date"] as const).map(g=><button type="button" key={g} aria-pressed={group===g} className={"min-h-10 flex-1 rounded-md px-2 text-xs capitalize "+(group===g?"bg-background font-medium shadow-sm":"text-muted-foreground")} onClick={()=>{setGroup(g);setLimit(20);}}>{g}</button>)}</div>
      <select aria-label="Report year" className="min-h-11 rounded-lg bg-muted/40 px-2 text-sm" value={year} onChange={e=>{setYear(e.target.value);setLimit(20);}}>{years.map(y=><option key={y}>{y}</option>)}</select>
    </div>
    {history.isLoading?<p className="text-xs text-muted-foreground">Loading history…</p>:history.isError?<p className="text-xs text-muted-foreground">History unavailable. <button type="button" onClick={()=>void history.refetch()} className="underline">Retry</button></p>:filtered.length===0?<p className="text-sm text-muted-foreground">No structured reports in this year.</p>:<>
      {[...grouped].map(([key,items])=>{const visible=items.slice(0,Math.max(0,remaining));remaining-=visible.length;if(!visible.length)return null;return <section key={key}>{group!=="recent"&&<h4 className="pt-2 text-xs font-medium text-muted-foreground">{key}</h4>}<div className="divide-y divide-border/60">{visible.map(report)}</div></section>;})}
      {filtered.length>limit&&<button type="button" onClick={()=>setLimit(n=>n+20)} className="min-h-11 w-full text-sm font-medium">Show more reports</button>}
    </>}
  </div>;
  return inline?content:<details className="border-t border-border/60" open={expanded} onToggle={e=>setExpanded(e.currentTarget.open)}><summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">Full report history</summary>{expanded&&content}</details>;
}
