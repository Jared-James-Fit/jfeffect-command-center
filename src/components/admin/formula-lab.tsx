import { useState } from "react";
import { useQuery,useQueryClient } from "@tanstack/react-query";
import { FlaskConical,ChevronDown,ChevronRight,Download,History,RefreshCw } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/integrations/supabase/client";
import { BASELINE,SECTIONS,SOURCE_FILES,FORMULA_ENGINE_VERSION,chartTest,diagnose,snapshotErrors,type FormulaSnapshot,type LabMetric } from "@/lib/formula-lab";
import { toast } from "sonner";
type Version={id:number;created_at:string;created_by:string|null;parent_id:number|null;restored_from:number|null;reason:string;snapshot:FormulaSnapshot};
type Observation={opportunity_key:string;created_at:string;exercise_name:string;state:string;target_kg:number|null;low_kg:number|null;high_kg:number|null;target_reps:number|null;target_rpe:number|null;actual_kg:number|null;actual_reps:number|null;actual_rpe:number|null;explicitly_applied:boolean;engine_version:string};
type Report={rows:LabMetric[];unique_offered:number;unique_applied:number;legacy_tried:number;tracking_since:string|null};
const db=supabase as any;
const tabs=["Overview","Opportunities","Analytics","Formulas","Test Lab","History"] as const;
const pct=(a:number,b:number)=>b?Math.round(100*a/b)+"%":"—";
const label=(key:string)=>key.replace(/([a-z])([A-Z])/g,"$1 $2").replace(/^./,x=>x.toUpperCase());
const copy=(s:FormulaSnapshot):FormulaSnapshot=>JSON.parse(JSON.stringify(s));
const shortDate=(d:string)=>new Date(d).toLocaleString();
function Metric({title,value,detail}:{title:string;value:string|number;detail?:string}){return <div className="rounded-xl bg-muted/50 p-3"><div className="text-xs text-muted-foreground">{title}</div><div className="mt-1 text-2xl font-bold tabular-nums">{value}</div>{detail&&<div className="text-xs text-muted-foreground">{detail}</div>}</div>;}
function exportJSON(value:unknown,name:string){const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download=name;a.click();URL.revokeObjectURL(url);}
export function FormulaLab(){
  const {role}=useAuth();
  const [open,setOpen]=useState(false);
  const [tab,setTab]=useState<(typeof tabs)[number]>("Overview");
  const [days,setDays]=useState(30);
  const [dimension,setDimension]=useState("exercise");
  const [search,setSearch]=useState("");
  const [draft,setDraft]=useState<FormulaSnapshot|null>(null);
  const [draftBase,setDraftBase]=useState<number|null>(null);
  const [reason,setReason]=useState("");
  const [busy,setBusy]=useState(false);
  const [compare,setCompare]=useState<number|null>(null);
  const [detail,setDetail]=useState<string|null>(null);
  const [sample,setSample]=useState({load:200,reps:5,rpe:8,targetReps:3,targetRpe:8});
  const qc=useQueryClient();
  const versions=useQuery({queryKey:["formula-lab-versions"],enabled:open&&role==="admin",queryFn:async()=>{const {data,error}=await db.from("formula_lab_versions").select("*").order("id",{ascending:false});if(error)throw error;return data as Version[];}});
  const report=useQuery({queryKey:["formula-lab-report",days],enabled:open&&role==="admin",staleTime:60000,queryFn:async()=>{const {data,error}=await db.rpc("formula_lab_report",{_days:days});if(error)throw error;return data as Report;}});
  const head=versions.data?.[0];
  const current=draft??head?.snapshot??BASELINE;
  const problems=snapshotErrors(current);
  const rows=report.data?.rows??[];
  const overall=rows.find(x=>x.dimension==="overall");
  const opportunities=rows.filter(x=>["exercise","athlete","athlete_exercise"].includes(x.dimension)).map(x=>({...x,diagnostic:diagnose(x)})).filter(x=>x.diagnostic.priority>0).sort((a,b)=>b.diagnostic.priority-a.diagnostic.priority||b.opportunities-a.opportunities);
  const selected=rows.find(x=>x.dimension+":"+x.key===detail);
  const [bias,setBias]=useState(0);
  const observationQuery=useQuery({queryKey:["formula-lab-observations",days,selected?.dimension,selected?.key],enabled:open&&role==="admin"&&!!selected,queryFn:async()=>{
    let q=db.from("formula_lab_observations").select("opportunity_key,created_at,exercise_name,state,target_kg,low_kg,high_kg,target_reps,target_rpe,actual_kg,actual_reps,actual_rpe,explicitly_applied,engine_version").gte("created_at",new Date(Date.now()-days*86400000).toISOString());
    if(selected?.user_id)q=q.eq("user_id",selected.user_id);
    if(selected?.exercise_key)q=q.eq("exercise_key",selected.exercise_key);
    if(selected?.engine_version)q=q.eq("engine_version",selected.engine_version);
    const {data,error}=await q.order("created_at",{ascending:false}).limit(200);if(error)throw error;return data as Observation[];
  }});
  const pairs=(observationQuery.data??[]).filter(o=>o.state==="offered"&&o.target_kg!=null&&o.target_kg>0&&o.actual_kg!=null&&o.actual_kg>0&&o.actual_reps===o.target_reps&&o.actual_rpe!=null&&o.target_rpe!=null&&Math.abs(o.actual_rpe-o.target_rpe)<=.5);
  const replayError=(factor:number)=>pairs.length?Math.round(1000*pairs.reduce((sum,o)=>sum+Math.abs((o.target_kg!*factor-o.actual_kg!)/o.actual_kg!),0)/pairs.length)/10:null;

  const queryMatches=(x:LabMetric)=>x.label.toLowerCase().includes(search.toLowerCase())||x.key.toLowerCase().includes(search.toLowerCase());
  const analytics=rows.filter(x=>x.dimension===dimension&&queryMatches(x)).sort((a,b)=>b.opportunities-a.opportunities);
  const compared=versions.data?.find(x=>x.id===compare);
  const edit=(value:FormulaSnapshot)=>{if(!draft)setDraftBase(head?.id??null);setDraft(value);};
  const save=async(restore?:Version)=>{
    if(!head||busy)return;
    if(!restore&&(problems.length||!reason.trim()||draftBase!==head.id))return;
    if(restore&&!window.confirm("Restore version "+restore.id+" as a new draft? No live formula changes."))return;
    setBusy(true);
    try{
      const {error}=await db.rpc("formula_lab_save_version",{_expected:head.id,_snapshot:current,_reason:restore?"Restore version "+restore.id:reason.trim(),_restore:restore?.id??null});
      if(error)throw error;
      setDraft(null);setDraftBase(null);setReason("");await qc.invalidateQueries({queryKey:["formula-lab-versions"]});toast.success(restore?"Version restored as a new draft":"Draft version saved");
    }catch(e:any){toast.error(e?.message??"Could not save version");}finally{setBusy(false);}
  };
  if(role!=="admin")return null;
  const diagnosticRow=(m:LabMetric)=> <button key={m.dimension+":"+m.key} onClick={()=>setDetail(m.dimension+":"+m.key)} type="button" className="w-full rounded-xl border border-border p-3 text-left hover:bg-muted/40"><div className="flex items-center justify-between gap-2"><span className="font-semibold break-words">{m.label}</span><ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground"/></div><div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground"><span>{m.offered}/{m.opportunities} offered</span><span>{m.logged} paired</span><span>{pct(m.exact+m.in_range,m.logged)} within range</span><span>{pct(m.applied,m.logged)} tapped</span></div><p className="mt-2 text-xs">{diagnose(m).message}</p></button>;
  const baseTest=chartTest(BASELINE,sample.load,sample.reps,sample.rpe,sample.targetReps,sample.targetRpe);
  const draftTest=chartTest(current,sample.load,sample.reps,sample.rpe,sample.targetReps,sample.targetRpe);
  return <Card className="md:col-span-2 overflow-hidden" data-testid="formula-lab">
    <button type="button" onClick={()=>setOpen(v=>!v)} className="flex w-full items-center gap-3 p-4 text-left sm:p-5">
      <FlaskConical className="h-5 w-5 shrink-0 text-primary"/>
      <span className="min-w-0 flex-1"><span className="block font-bold">Formula Lab</span><span className="block text-xs text-muted-foreground">Training intelligence · formulas, opportunities and version history</span></span>
      {open?<ChevronDown className="h-4 w-4"/>:<ChevronRight className="h-4 w-4"/>}
    </button>
    {open&&<div className="space-y-4 border-t p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><span className="text-xs text-muted-foreground">Production baseline</span><div className="font-mono text-xs">{FORMULA_ENGINE_VERSION}</div></div><Button variant="outline" size="sm" onClick={()=>{void versions.refetch();void report.refetch();}}><RefreshCw className="mr-1 h-3.5 w-3.5"/>Refresh</Button></div>
      <div className="flex gap-1 overflow-x-auto border-b">{tabs.map(t=><button type="button" key={t} onClick={()=>{setTab(t);setDetail(null);}} className={"shrink-0 border-b-2 px-3 py-2 text-sm "+(tab===t?"border-primary font-semibold":"border-transparent text-muted-foreground")}>{t}</button>)}</div>
      {(versions.isError||report.isError)&&<p className="rounded-lg border p-3 text-sm">Formula Lab data is unavailable. Verify the database migration and admin access, then refresh. No training calculations have changed.</p>}
      {["Overview","Opportunities","Analytics"].includes(tab)&&<><div className="flex flex-wrap items-center gap-2"><label className="text-xs text-muted-foreground" htmlFor="formula-days">Date range</label><select id="formula-days" className="rounded-md border bg-background px-2 py-1 text-sm" value={days} onChange={e=>{setDays(Number(e.target.value));setDetail(null);}}>{[7,30,90,365].map(d=><option key={d} value={d}>{d} days</option>)}</select><span className="text-xs text-muted-foreground">{report.data?.tracking_since?"Tracking since "+shortDate(report.data.tracking_since):"New telemetry starts when installed; no historical acceptance data is inferred."}</span></div>
      {report.isPending&&<p className="text-sm text-muted-foreground">Loading analytics…</p>}
      {report.data&&!overall?.opportunities&&<p className="rounded-xl bg-muted/50 p-3 text-sm">No observed opportunities in this period yet. Historical “tried it” counts are separate from new recommendation usage.</p>}
      </>}
      {tab==="Overview"&&report.data&&overall&&<>
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4"><Metric title="People shown a recommendation" value={report.data.unique_offered}/><Metric title="People who tapped" value={report.data.unique_applied}/><Metric title="Within shown range" value={pct(overall.exact+overall.in_range,overall.logged)} detail={overall.logged+" paired sets"}/><Metric title="Target RPE agreement" value={pct(overall.effort_hits,overall.effort_samples)} detail={overall.effort_samples+" comparable rated sets"}/><Metric title="Visible opportunities" value={overall.opportunities}/><Metric title="Suggestions off" value={pct(overall.off,overall.opportunities)}/><Metric title="No suggestion available" value={pct(overall.unavailable,overall.opportunities)}/><Metric title="Ever tried (legacy)" value={report.data.legacy_tried} detail="Not repeated usage"/></div>
        <p className="text-xs text-muted-foreground">Exact and in-range outcomes include manually logged weights; a tap is reported separately. RPE is self-reported, and a missing rating is never treated as a miss. These are observed pairs, not proof of prediction accuracy.</p>
        <Button variant="outline" onClick={()=>setTab("Opportunities")}>Review {opportunities.length} potential opportunities <ChevronRight className="ml-1 h-4 w-4"/></Button>
      </>}
      {tab==="Opportunities"&&<><p className="text-sm text-muted-foreground">Prioritized by recurring evidence, not just low adoption. Small samples are not flagged. A recommendation is not a diagnosis or an automatic change.</p><Input placeholder="Search athlete or exercise" value={search} onChange={e=>setSearch(e.target.value)}/><div className="space-y-2">{opportunities.filter(queryMatches).slice(0,100).map(diagnosticRow)}{report.data&&!opportunities.length&&<p className="text-sm text-muted-foreground">No recurring issue with sufficient evidence yet.</p>}</div></>}
      {tab==="Analytics"&&<><div className="flex flex-wrap gap-2"><select className="rounded-md border bg-background px-2 text-sm" value={dimension} onChange={e=>{setDimension(e.target.value);setDetail(null);}}>{[["exercise","Exercises"],["athlete","Athletes"],["athlete_exercise","Athlete × exercise"],["version","Engine versions"]].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select><Input className="min-w-40 flex-1" placeholder="Search" value={search} onChange={e=>setSearch(e.target.value)}/><Button variant="outline" size="sm" onClick={()=>exportJSON(analytics,"formula-lab-analytics-"+days+"d.json")}><Download className="mr-1 h-4 w-4"/>Export</Button></div><div className="space-y-2">{analytics.slice(0,200).map(diagnosticRow)}{report.data&&!analytics.length&&<p className="text-sm text-muted-foreground">No matching observed data.</p>}</div></>}
      {selected&&<div className="space-y-3 rounded-xl border p-3"><div className="flex justify-between"><strong>{selected.label}</strong><Button variant="ghost" size="sm" onClick={()=>setDetail(null)}>Close</Button></div><div className="grid grid-cols-2 gap-2 sm:grid-cols-3"><Metric title="Offered" value={selected.offered}/><Metric title="Tapped" value={selected.applied}/><Metric title="Exact" value={selected.exact}/><Metric title="Within range" value={selected.in_range}/><Metric title="Heavier than range" value={selected.heavier}/><Metric title="Lighter than range" value={selected.lighter}/><Metric title="Mean load deviation" value={selected.mean_deviation==null?"—":selected.mean_deviation+"%"}/><Metric title="RPE agreement" value={pct(selected.effort_hits,selected.effort_samples)}/><Metric title="Heavier & hit RPE" value={selected.rated_heavier_hits}/><Metric title="Lighter & hit RPE" value={selected.rated_lighter_hits}/></div><p className="text-sm">{diagnose(selected).message}</p>
      <div className="flex flex-wrap justify-between items-center gap-2 border-t pt-3"><strong className="text-sm">Recent observations</strong><Button variant="outline" size="sm" disabled={!observationQuery.data?.length} onClick={()=>exportJSON(observationQuery.data,"formula-lab-observations.json")}><Download className="mr-1 h-4 w-4"/>Export latest 200</Button></div>
      {observationQuery.isPending&&<p className="text-xs text-muted-foreground">Loading paired records…</p>}{observationQuery.isError&&<p className="text-xs text-destructive">Could not load observations.</p>}
      {observationQuery.data?.length===0&&<p className="text-xs text-muted-foreground">No records in this scope.</p>}
      <div className="max-h-72 overflow-auto space-y-2">{observationQuery.data?.map(o=><div key={o.opportunity_key+o.created_at} className="rounded-lg bg-muted/50 p-2 text-xs"><div className="flex justify-between gap-2"><strong>{o.exercise_name}</strong><span className="text-muted-foreground">{new Date(o.created_at).toLocaleDateString()}</span></div><p>Suggested: {o.target_kg==null?o.state:Number(o.target_kg).toFixed(1)+" kg"} · Actual: {o.actual_kg==null?"Not recorded":Number(o.actual_kg).toFixed(1)+" kg"}{o.explicitly_applied?" · Tapped":""}</p><p className="text-muted-foreground">Target {o.target_reps??"—"} reps @ {o.target_rpe??"—"} · Logged {o.actual_reps??"—"} reps @ {o.actual_rpe??"—"}</p></div>)}</div>
      <div className="space-y-2 border-t pt-3"><strong className="text-sm">Load bias replay (experimental)</strong><p className="text-xs text-muted-foreground">Compare a hypothetical adjustment using up to 200 recent observations, restricted to matching reps and logged RPE within 0.5 of target. This is a retrospective fit, not a validated prediction or full-engine backtest.</p><label className="text-xs text-muted-foreground">Candidate adjustment (%)<Input type="number" min="-10" max="10" step=".5" value={bias} onChange={e=>setBias(Math.max(-10,Math.min(10,Number(e.target.value)||0)))}/></label><div className="grid grid-cols-2 gap-2"><Metric title="Current load error" value={pairs.length>=10?replayError(1)+"%":"Insufficient data"}/><Metric title="Candidate load error" value={pairs.length>=10?replayError(1+bias/100)+"%":"Insufficient data"} detail={pairs.length+" matched outcomes"}/></div></div>
      </div>}
      {tab==="Formulas"&&<>
        <div className="rounded-xl border p-3 text-sm"><strong>Production stays unchanged.</strong> View the current baseline, edit candidate parameters and save a draft. Activating a new production engine requires a validated code release; drafts never silently change anyone's training.</div>
        <div className="space-y-2"><h4 className="font-semibold">Estimated 1RM</h4><p className="text-xs text-muted-foreground">With RPE: load ÷ chart fraction (reps + 10 − RPE). Without RPE: Epley = load × (1 + reps/30); Brzycki = load × 36/(37 − reps). A single with no RPE equals the load.</p><label className="text-sm">Fallback <select className="ml-2 rounded-md border bg-background p-1" value={current.fallback} onChange={e=>edit({...current,fallback:e.target.value})}><option value="epley">Epley</option><option value="brzycki">Brzycki</option></select></label><div className="grid grid-cols-3 gap-2 sm:grid-cols-6">{current.rpeChart.map((v,i)=><label className="text-xs text-muted-foreground" key={i}>{i+1} effective reps<Input type="number" step=".001" value={Number.isFinite(v)?v:""} onChange={e=>edit({...current,rpeChart:current.rpeChart.map((x,j)=>j===i?e.target.value===""?NaN:Number(e.target.value):x)})}/></label>)}</div></div>
        {SECTIONS.map(section=><details key={section} className="rounded-xl border p-3"><summary className="cursor-pointer font-semibold capitalize">{label(section)}</summary><div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">{Object.entries(current[section]).map(([k,v])=><label key={k} className="text-xs text-muted-foreground">{label(k)}<Input type="number" step="any" value={Number.isFinite(v)?v:""} onChange={e=>edit({...current,[section]:{...current[section],[k]:e.target.value===""?NaN:Number(e.target.value)}})}/></label>)}</div></details>)}
        <details className="rounded-xl border p-3 text-sm"><summary className="cursor-pointer font-semibold">Source and dependencies</summary><p className="mt-2 text-xs text-muted-foreground">Shared RPE model, history weighting, readiness, back-off fatigue, equipment steps, and double progression. Code remains the source of truth for the live engine.</p>{SOURCE_FILES.map(p=><div className="mt-1 break-all font-mono text-xs" key={p}>{p}</div>)}</details>
        {draft&&<><Input placeholder="Why are you making this change?" maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/>{problems.length>0&&<p className="text-sm text-destructive">{problems.join(" ")}</p>}{head&&draftBase!==head.id&&<p className="text-sm text-destructive">A newer version was saved. Discard and reopen the latest version before editing.</p>}<div className="flex flex-wrap gap-2"><Button disabled={busy||!head||draftBase!==head.id||!!problems.length||!reason.trim()} onClick={()=>void save()}>Save draft version</Button><Button variant="outline" onClick={()=>{setDraft(null);setDraftBase(null);setReason("");}}>Discard edits</Button><Button variant="outline" onClick={()=>setTab("Test Lab")}>Test draft</Button></div></>}
        <Button variant="outline" onClick={()=>exportJSON(current,"formula-lab-draft.json")}><Download className="mr-2 h-4 w-4"/>Export snapshot</Button>
      </>}
      {tab==="Test Lab"&&<><p className="text-sm text-muted-foreground">Compare the baseline RPE chart with the current draft. This isolates chart/fallback math; it is not a full-history backtest and does not simulate all fatigue, equipment or progression rules.</p><div className="grid grid-cols-2 gap-3 sm:grid-cols-5">{Object.entries(sample).map(([k,v])=><label key={k} className="text-xs text-muted-foreground">{label(k)}{k==="load"?" (kg)":""}<Input type="number" step="any" value={Number.isFinite(v)?v:""} onChange={e=>setSample(s=>({...s,[k]:e.target.value===""?NaN:Number(e.target.value)}))}/></label>)}</div><div className="grid grid-cols-2 gap-2"><Metric title="Baseline e1RM" value={baseTest?baseTest.max+" kg":"—"}/><Metric title="Draft e1RM" value={draftTest?draftTest.max+" kg":"—"}/><Metric title="Baseline chart target" value={baseTest?baseTest.target+" kg":"—"}/><Metric title="Draft chart target" value={draftTest?draftTest.target+" kg":"—"}/></div><Button variant="outline" onClick={()=>setTab("Formulas")}>Edit formula draft</Button></>}
      {tab==="History"&&<><div className="flex flex-wrap justify-between gap-2"><p className="text-sm text-muted-foreground">Permanent versions. Restoring an older or newer snapshot creates another entry (undo/redo without deleting history).</p><Button variant="outline" size="sm" disabled={!versions.data} onClick={()=>exportJSON(versions.data,"formula-lab-version-history.json")}><Download className="mr-1 h-4 w-4"/>Backup all</Button></div>{versions.isPending&&<p className="text-sm">Loading history…</p>}{versions.data?.map(v=><div key={v.id} className="space-y-2 rounded-xl border p-3"><div className="flex gap-2 items-start"><History className="mt-1 h-4 w-4 text-muted-foreground"/><div className="flex-1"><div className="font-semibold">v{v.id} {head?.id===v.id?"· Latest":""}</div><div className="text-xs text-muted-foreground">{shortDate(v.created_at)} · {v.created_by??"System baseline"}</div><p className="mt-1 text-sm break-words">{v.reason}</p>{v.restored_from&&<p className="text-xs">Restored v{v.restored_from}</p>}</div></div><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={()=>setCompare(compare===v.id?null:v.id)}>Compare</Button><Button size="sm" variant="outline" disabled={busy||v.id===head?.id} onClick={()=>void save(v)}>Restore as draft</Button></div>{compared?.id===v.id&&<pre className="max-h-64 overflow-auto rounded-lg bg-muted/50 p-2 text-xs whitespace-pre-wrap break-all">{JSON.stringify({selected:v.snapshot,latest:head?.snapshot},null,2)}</pre>}</div>)}</>}
    </div>}
  </Card>;
}
