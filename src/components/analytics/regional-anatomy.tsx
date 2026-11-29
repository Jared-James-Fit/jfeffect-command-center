import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getClientResults } from "@/lib/pl-programs";
import { REGIONS, TRAINING_SITES, regionalExposures, regionForSite, type TrainingRegion } from "@/lib/analytics/regional-anatomy";

export function RegionalAnatomy({ region, results, start, end, clientId, blockId }: {
  region: TrainingRegion;
  results: Parameters<typeof regionalExposures>[0];
  start: string;
  end: string;
  clientId?: string;
  blockId?: string | null;
}) {
  const [site, setSite] = useState("all");
  const [side, setSide] = useState("all");
  const durationOnly = useQuery({ queryKey: ["pl-results",clientId,"regional-duration",blockId??null], enabled: !!clientId, staleTime: 60_000, queryFn: ()=>getClientResults(clientId!,{durationOnly:true,blockId:blockId??undefined}) });
  const exposures = useMemo(() => regionalExposures([...results,...(durationOnly.data??[])], start, end).filter(e => e.region === region), [results,durationOnly.data,start,end,region]);
  const sites = TRAINING_SITES.filter(s => regionForSite(s.region) === region);
  const selected = exposures.filter(e => (site === "all" || e.site === site) && (side === "all" || e.side === side));
  const unique = new Map<number, typeof selected[number]>();
  for (const e of selected) if (!unique.has(e.log) || e.direct) unique.set(e.log, e);
  const logs = [...unique.values()];
  const strength = logs.filter(e => e.kind === "strength");
  const timed = logs.filter(e => e.kind === "timed");
  const mobility = logs.filter(e => e.kind === "mobility");
  const other = logs.filter(e => e.kind === "other");
  const days = logs.map(e => e.day).sort();
  const last = days[days.length-1];
  const seconds = logs.reduce((sum,e) => sum + (e.seconds ?? 0),0);
  const exercises = new Map<string, number>();
  for (const e of logs) exercises.set(e.exercise, (exercises.get(e.exercise) ?? 0) + 1);
  return <div className="space-y-3" data-regional-anatomy={region}>
    <div className="grid grid-cols-2 gap-2">
      <label className="min-w-0 text-xs text-muted-foreground">Area
        <select className="mt-1 block min-h-11 w-full rounded-lg border bg-background px-2 text-sm text-foreground" value={site} onChange={e=>setSite(e.target.value)}>
          <option value="all">All areas</option>
          {sites.map(s=><option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
      </label>
      <label className="text-xs text-muted-foreground">Side
        <select className="mt-1 block min-h-11 w-full rounded-lg border bg-background px-2 text-sm text-foreground" value={side} onChange={e=>setSide(e.target.value)}>
          <option value="all">Any side</option><option value="L">Left</option><option value="R">Right</option><option value="unspecified">Not specified</option>
        </select>
      </label>
    </div>
    {clientId&&durationOnly.isLoading&&<p className="text-xs text-muted-foreground" role="status">Checking timed logs…</p>}
    {durationOnly.isError&&<p className="text-xs text-muted-foreground">Timed-only logs could not be loaded. Other entries are shown.</p>}
    {logs.length===0?<p className="rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground">No matching exercise logs in this period. This does not mean the area is weak or untrained outside the app.</p>:<>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div><dt className="text-xs text-muted-foreground">Last logged</dt><dd className="font-medium">{last}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Days logged</dt><dd className="font-medium">{new Set(logs.map(e=>e.day)).size}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Strength sets</dt><dd className="font-medium">{strength.filter(e=>e.direct).length} direct · {strength.filter(e=>!e.direct).length} supporting</dd></div>
        {timed.length>0&&<div><dt className="text-xs text-muted-foreground">Timed entries</dt><dd className="font-medium">{timed.length}</dd></div>}
        {mobility.length>0&&<div><dt className="text-xs text-muted-foreground">Mobility entries</dt><dd className="font-medium">{mobility.length}</dd></div>}
        {other.length>0&&<div><dt className="text-xs text-muted-foreground">Other entries</dt><dd className="font-medium">{other.length}</dd></div>}
        {seconds>0&&<div><dt className="text-xs text-muted-foreground">Recorded duration</dt><dd className="font-medium">{Math.round(seconds/60*10)/10} min</dd></div>}
      </dl>
      <div className="divide-y divide-border/60 border-t border-border/60">
        {[...exercises].sort((a,b)=>b[1]-a[1]).map(([name,count])=><div key={name} className="flex justify-between gap-2 py-2 text-sm"><span>{name||"Unnamed exercise"}</span><span className="shrink-0 text-xs text-muted-foreground">{count} logged</span></div>)}
      </div>
    </>}
    <p className="text-xs text-muted-foreground">Based on exercise tags and specific exercise names. Generic grip or toe work is not assigned to individual digits. Side is shown only when specified. These are training exposures, not a measure of healing.</p>
  </div>;
}
export function RegionalAnatomyLinks({ onPick }: { onPick: (region: TrainingRegion)=>void }) {
  return <details className="border-t border-border/60" data-regional-anatomy-links>
    <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">Hands, head &amp; feet</summary>
    <div className="divide-y divide-border/60">{REGIONS.map(r=><button key={r.key} type="button" onClick={()=>onPick(r.key)} className="flex min-h-11 w-full items-center justify-between text-left text-sm">{r.label}<span aria-hidden>›</span></button>)}</div>
  </details>;
}
