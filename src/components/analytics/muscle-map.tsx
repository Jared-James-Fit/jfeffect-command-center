/**
 * The muscle training map (muscle-read.ts): which muscles got the most
 * training, on a 3D body built from the app's own anatomical drawing
 * (body3d/), turned with a finger, pinched or scrolled to zoom, a tap on a
 * muscle for its sets. Three readings: Most trained (five levels, relative
 * to the most-trained muscle: training, never size, strength or growth),
 * Your goal and Progress. A 2D front-and-back drawing stands in where WebGL2
 * isn't there, and the List is the same data as bars. How a supporting
 * muscle counts (half a set by default) is a small settings menu, remembered
 * on the device.
 */
import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, RotateCcw, SlidersHorizontal, X, History, Maximize2, Minimize2, PersonStanding, Rotate3D, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { RECOVERY_COLORS, RECOVERY_STATES, RECOVERY_WORDS, WORKLOAD_LEVELS } from "@/lib/analytics/body-palette";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { MuscleActivityContributions } from "@/components/analytics/muscle-activity-contributions";

const InjuryDetail = lazyWithRetry(() => import("@/components/analytics/injury-detail").then((m) => ({ default: m.InjuryDetail })));
const InjuryArchive = lazyWithRetry(() => import("@/components/analytics/injury-detail").then((m) => ({ default: m.InjuryArchive })));
import type { TodayRecovery, PainFlag } from "@/lib/analytics/today-recovery";
import { classLabel } from "@/lib/pain/symptoms";
import type { FineMuscle, LoadSet } from "@/lib/analytics/training-load";
import {
  compareMuscleWindows,
  DEFAULT_SUPPORT_CREDIT,
  MUSCLE_LEVELS,
  SUPPORT_CREDITS,
  fmtSets,
  isSupportCredit,
  periodChangeWords,
  type DevStatus,
  type FitStatus,
  type MuscleLevel,
  type MuscleRead,
  type MuscleReadRow,
  type SupportCredit,
} from "@/lib/analytics/muscle-read";
import { atlasView, partAt, type ViewKey } from "@/lib/pain/anatomy/atlas";
import { REGIONS, regionForSite, type TrainingRegion, type regionalExposures } from "@/lib/analytics/regional-anatomy";
import { RegionalAnatomy, RegionalAnatomyLinks } from "@/components/analytics/regional-anatomy";
import { muscleOfSite } from "@/lib/body3d/muscle-sites";
import { BODY_THEME, MARK_COLORS, muscleAt, marksAt, paintView, partShowsMark, pulseMarkFor, paintPulseMask, type BodyMark } from "@/lib/body3d/paint";
import { Segmented } from "@/components/analytics/viz";
import { InfoTip } from "@/components/analytics/info-tip";
import { claimGesture, heldByOther, isBackEdge, onGestureReset, releaseGesture } from "@/lib/gesture-arena";
import { useIsMobile } from "@/hooks/use-mobile";
import { dragCamera, zoomCamera, midpoint, distance, PAN_ZOOM, viewSnap, snapYaw, shortestYaw, type ViewSnap, type CameraState, type DragMode, type Point } from "@/lib/body3d/camera";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";

export type MuscleMode = "distribution" | "fit" | "development" | "change";
export const MUSCLE_MODES: Array<{ key: MuscleMode; label: string }> = [
  { key: "distribution", label: "Volume" },
  { key: "fit", label: "Plan / balance" },
  { key: "development", label: "Progress" },
];

// The body is a 3D asset: its colours are concrete (light and dark), never
// resolved from CSS at draw time. Levels 1–4 are red, lighter to darker
// in light mode and darker to lighter in dark, so "more" always stands out.
const PALETTE = {
  light: {
    levels: WORKLOAD_LEVELS.light,
    supported: "#1baf7a",
    look: "#e3a034",
    gap: "#c25f22",
    more: "#3f7cd0",
    steady: "#8b93a1",
  },
  dark: {
    levels: WORKLOAD_LEVELS.dark,
    supported: "#199e70",
    look: "#d9962e",
    gap: "#c96a2c",
    more: "#5b92e3",
    steady: "#6b7280",
  },
} as const;

const FIT_WORD: Record<FitStatus, string> = {
  supported: "On track for target or reference",
  look: "Lighter than your other main muscles",
  gap: "Below training target or reference",
  more: "Above training target or reference",
  unknown: "Not enough training to tell yet",
};
const FIT_SHORT: Record<FitStatus, string> = {
  supported: "On track",
  look: "Lighter",
  gap: "Below target",
  more: "Above target",
  unknown: "Too early",
};
const DEV_WORD: Record<DevStatus, string> = {
  strength: "Its lifts are improving",
  opportunity: "Worth a look",
  steady: "No clear signal",
  unknown: "Not enough training to tell yet",
};
const DEV_SHORT: Record<DevStatus, string> = {
  strength: "Improving",
  opportunity: "Worth a look",
  steady: "No signal",
  unknown: "Too early",
};

/** What each reading means, said once under its legend. */
export function modeMeans(mode: MuscleMode, reference: number): string {
  if (mode === "change") return "Credited working sets compared with an equal-length historical period. No earlier logs means no comparison, not zero.";
  if (mode === "distribution")
    return "Colours compare your muscles with each other by the sets they got. They show training, not muscle size, strength or growth.";
  if (mode === "fit")
    return `Each muscle against its elapsed planned sets when available, otherwise your own training reference${reference > 0 ? ` (about ${fmtSets(reference)} sets a week)` : ""}. Fewer sets never means a muscle is weak.`;
  return "Shown only when two things agree: how the lifts that use a muscle are going and how much work it gets. Logs can't measure muscle growth.";
}

const CREDIT_KEY = "jf-muscle-support-credit";
/** How a supporting muscle counts, remembered on this device (half a set until changed). */
export function useSupportCredit(): [SupportCredit, (c: SupportCredit) => void] {
  const [credit, setCredit] = useState<SupportCredit>(DEFAULT_SUPPORT_CREDIT);
  useEffect(() => {
    try {
      const v = Number(window.localStorage.getItem(CREDIT_KEY));
      if (window.localStorage.getItem(CREDIT_KEY) != null && isSupportCredit(v)) setCredit(v);
    } catch {
      /* private mode: the default */
    }
  }, []);
  const set = useCallback((c: SupportCredit) => {
    setCredit(c);
    try {
      if (c === DEFAULT_SUPPORT_CREDIT) window.localStorage.removeItem(CREDIT_KEY);
      else window.localStorage.setItem(CREDIT_KEY, String(c));
    } catch {
      /* not remembered */
    }
  }, []);
  return [credit, set];
}

export function useDark() {
  const [dark, setDark] = useState(
    () => typeof document !== "undefined" && document.documentElement.classList.contains("dark"),
  );
  useEffect(() => {
    const el = document.documentElement;
    const mo = new MutationObserver(() => setDark(el.classList.contains("dark")));
    mo.observe(el, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, []);
  return dark;
}

export function levelColor(level: MuscleLevel, dark: boolean): string | null {
  return level > 0 ? PALETTE[dark ? "dark" : "light"].levels[level - 1] : null;
}

export function muscleColor(
  row: MuscleReadRow | undefined,
  mode: MuscleMode,
  dark: boolean,
): string | null {
  if (!row) return null;
  const p = PALETTE[dark ? "dark" : "light"];
  if (mode === "distribution") return levelColor(row.level, dark);
  if (mode === "change") {
    if (!row.period.before) return null;
    const delta = row.period.total - row.period.before.total;
    if (Math.abs(delta) < 0.5) return p.steady;
    return delta>0?"#36a6cf":"#bf665d";
  }
  if (mode === "fit") {
    const s = row.fit.status;
    return s === "unknown"
      ? null
      : s === "supported"
        ? row.perWeek > 0
          ? p.supported
          : null
        : p[s];
  }
  const s = row.dev.status;
  return s === "strength"
    ? p.supported
    : s === "opportunity"
      ? p.look
      : s === "steady"
        ? p.steady
        : null;
}

export type RecoveryMapData = { active: boolean; onToggle: (active:boolean)=>void; data: TodayRecovery; loading: boolean; colorOf: (m:FineMuscle)=>string|null; marks: BodyMark[] };
const RECOVERY_LABEL = { recovered:"Lower estimated fatigue", moderate:"Moderate estimated fatigue", elevated:"Elevated estimated fatigue", none:"No recent data" } as const;
export function MuscleMap({
  read: baseRead,
  coached,
  history = [],
  start,
  end,
  periods = [],
  credit = DEFAULT_SUPPORT_CREDIT,
  onCredit,
  onExercise,
  recoveryMap,
  compact = false,
  recoverySummary,
  regionalResults,
  regionalClientId,
  regionalBlockId,
}: {
  regionalClientId?: string;
  regionalBlockId?: string | null;
  regionalResults?: Parameters<typeof regionalExposures>[0];
  compact?: boolean;
  recoverySummary?: ReactNode;
  recoveryMap?: RecoveryMapData;
  read: MuscleRead;
  history?: LoadSet[];
  start?: string;
  end?: string;
  periods?: Array<{id:string;name:string;start:string;end:string}>;
  coached: boolean;
  credit?: SupportCredit;
  onCredit?: (c: SupportCredit) => void;
  onExercise?: (name: string) => void;
}) {
  const dark = useDark();
  const phone = useIsMobile();
  const [requestedMode, setMode] = useState<MuscleMode>("distribution");
  const mode: MuscleMode=requestedMode;
  const [display, setDisplay] = useState<"body" | "list">("body");
  const [comparePeriod,setComparePeriod]=useState("previous");
  const [customStart,setCustomStart]=useState("");
  const [customEnd,setCustomEnd]=useState("");
  const chosen=periods.find(p=>p.id===comparePeriod);
  const comparison=comparePeriod==="custom"?{start:customStart,end:customEnd}:chosen;
  const read=useMemo(()=>mode==="change"&&comparison&&start&&end&&comparison.start&&comparison.end&&comparison.end>=comparison.start&&comparison.end<start?compareMuscleWindows(baseRead,history,{start,end},comparison,credit):baseRead,[mode,comparePeriod,customStart,customEnd,chosen,baseRead,history,start,end,credit]);
  const rows = useMemo(() => new Map(read.rows.map((r) => [r.muscle, r])), [read]);
  const [picked, setPicked] = useState<FineMuscle | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [region, setRegion] = useState<TrainingRegion | null>(null);
  const openRegion = (r: TrainingRegion) => { setSheetOpen(false); setPicked(null); setSelectedReports([]); setRegion(r); };
  const [symptomsOnly,setSymptomsOnly]=useState(false);
  const [historyOpen,setHistoryOpen]=useState(false);
  const [readinessOpen,setReadinessOpen]=useState(false);
  const recovering=!!recoveryMap?.active;
  const symptomMode=recovering&&symptomsOnly;
  const recovery=recoveryMap?.data;
  const priorities=useMemo(()=>{
    if(!recovery||recovery.score==null)return [];
    const negative=recovery.factors.filter(f=>f.effect<0).sort((a,b)=>a.effect-b.effect);
    const pain=recovery.factors.find(f=>f.key==="pain");
    return [...(pain?[pain]:[]),...negative].slice(0,3);
  },[recovery]);
  const [selectedReports,setSelectedReports]=useState<PainFlag[]>([]);
  const [selectedReportIndex,setSelectedReportIndex]=useState(0);
  const reports=recoveryMap&&!recoveryMap.loading?[...recoveryMap.data.pain,...recoveryMap.data.reported,...recoveryMap.data.general]:[];
  const sortedReports = [...reports].sort((a,b) => Number(b.severe)-Number(a.severe) || b.day.localeCompare(a.day) || (b.score??-1)-(a.score??-1));
  const severeReport = sortedReports.find(r=>r.severe);
  const recoveryMuscle=picked&&!symptomMode?recoveryMap?.data.muscles[picked]:undefined;
  const hasComparison = read.rows.some(r=>r.period.before!=null);
  const colorOf = useCallback(
    (m: FineMuscle) => muscleColor(rows.get(m), mode, dark),
    [rows, mode, dark],
  );
  const pickedRow = picked ? rows.get(picked) : undefined;
  // a phone opens a tapped muscle in a sheet; a computer shows it beside the body
  const pickFromBody = (m: FineMuscle | null) => {
    setSelectedReports([]);
    setPicked(m);
    if (m && (phone || recovering || compact || recoveryMap)) setSheetOpen(true);
  };

  const openReport=(items:PainFlag[])=>{setPicked(null);setSelectedReportIndex(0);setSelectedReports(items);setSheetOpen(true);};
  const switchMode=(v:string)=>{setPicked(null);setSelectedReports([]);setSheetOpen(false);setRegion(null);setDisplay("body");setSymptomsOnly(v==="symptoms");recoveryMap?.onToggle(v!=="training");};
  const detailOpen=sheetOpen&&(recovering?(!!picked||selectedReports.length>0):!!pickedRow);
  return (
    <div data-muscle-map data-muscle-mode={symptomMode?"symptoms":recovering?"recovery":mode} className="space-y-2">
      {recoveryMap&&<>
        <div className="flex items-center rounded-xl bg-muted/30">
          <button type="button" className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={()=>symptomMode?setHistoryOpen(true):setReadinessOpen(true)} data-recovery-open>
            <span className="shrink-0 text-2xl font-semibold tabular-nums">{symptomMode?reports.length:recovering?recovery?.score??"–":read.rows.filter(r=>r.period.total>0).length}{recovering&&!symptomMode&&<span className="text-xs text-muted-foreground"> /100</span>}</span>
            <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{symptomMode?"Recent body reports":recovering?"Estimated readiness":"Muscles trained"}</span><span className="block truncate text-xs text-muted-foreground">{symptomMode?"Pain, soreness & tightness · 21 days":!recovering?(start&&end?shortRange(start,end):"Selected training period"):recoveryMap.loading?"Loading…":recovery?.score==null?"Insufficient recent data":recovery.status+(priorities.length?" · "+priorities.length+" priorities":"")}</span></span>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          </button>
          {regionalClientId&&<button type="button" className="mr-1 grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label="Report history" title="Report history" onClick={()=>setHistoryOpen(true)}><History className="h-4 w-4" aria-hidden /></button>}
        </div>
        <Segmented value={symptomMode?"symptoms":recovering?"recovery":"training"} onChange={switchMode} options={[{key:"recovery",label:"Recovery"},{key:"training",label:"Volume"},{key:"symptoms",label:"Pain"}]} label="Body map view" />
        <Sheet open={readinessOpen} onOpenChange={setReadinessOpen}><SheetContent side="bottom" swipeToClose className="max-h-[80dvh] overflow-y-auto rounded-t-2xl p-5">
          <SheetTitle>{recovering?"Recovery priorities":"Training volume"}</SheetTitle><SheetDescription>{recovering?"Estimated readiness from your logs, not a medical assessment.":"Logged muscle exposure in the selected period. Supporting sets use the configured credit."}</SheetDescription>{!recovering?<div className="divide-y divide-border/60">{[...read.rows].filter(r=>r.period.total>0).sort((a,b)=>b.period.total-a.period.total).map(r=><button key={r.muscle} type="button" onClick={()=>{setReadinessOpen(false);pickFromBody(r.muscle);}} className="flex min-h-12 w-full items-center justify-between gap-2 text-left text-sm"><span>{r.muscle}</span><span className="tabular-nums text-muted-foreground">{fmtSets(r.period.total)} credited sets ›</span></button>)}{!read.rows.some(r=>r.period.total>0)&&<p className="text-sm text-muted-foreground">No logged working sets in this period.</p>}</div>:<>
          <div className="text-3xl font-semibold tabular-nums">{recovery?.score??"–"}<span className="text-sm text-muted-foreground"> /100</span></div>
          {priorities.length?priorities.map(f=><div key={f.key} className="border-t py-3"><div className="flex items-center justify-between gap-2"><span className="font-medium">{f.label}</span><span className="text-sm tabular-nums text-amber-600 dark:text-amber-300">{f.key==="pain"?"Review":f.effect+" pts"}</span></div><p className="mt-1 text-sm text-muted-foreground">{f.detail}</p><p className="mt-1 text-xs text-muted-foreground">{f.kind==="estimated"?"Estimated":f.kind==="device"?"Measured":"Reported"}{f.key==="pain"?" · Confirm current symptoms":""}</p></div>):<p className="text-sm text-muted-foreground">{recovery?.score==null?"Not enough data to identify readiness priorities.":"No score-limiting factors identified in the available logs."}</p>}
          {recovery&&recovery.missing.length>0&&<p className="text-xs text-muted-foreground">Missing data: {recovery.missing.join("; ")}.</p>}
          {recovery?.painCapped&&<p className="text-xs text-muted-foreground">Reported pain can cap readiness. Historical reports do not confirm current symptoms.</p>}</>}
        </SheetContent></Sheet>
        <Sheet open={historyOpen} onOpenChange={setHistoryOpen}><SheetContent side="bottom" swipeToClose className="max-h-[85dvh] overflow-y-auto rounded-t-2xl p-5" data-analytics-recovery-reports>
          <SheetTitle>Body report history</SheetTitle><SheetDescription>Past reports are not confirmation of current symptoms.</SheetDescription>
          {regionalClientId&&historyOpen&&<Suspense fallback={<p role="status">Loading history…</p>}><InjuryArchive clientId={regionalClientId} inline onPick={r=>{setHistoryOpen(false);setSymptomsOnly(true);recoveryMap.onToggle(true);openReport([r]);}}/></Suspense>}
        </SheetContent></Sheet>
      </>}
      {!recoveryMap && recoverySummary}
      {!compact && !recoveryMap && <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{recovering?"Today's recovery · estimated from logs":"Tap a muscle · selected training period"}</p>
        <button type="button" aria-pressed={display==="list"} onClick={()=>{setDisplay(d=>d==="body"?"list":"body");setPicked(null);setSheetOpen(false);}} className="min-h-11 px-2 text-xs font-medium">{display==="body"?"Muscle list":"Body view"}</button>
      </div>}
      {compact && !recoveryMap && <div className="flex items-center justify-between gap-2"><p className="text-xs text-muted-foreground">Working sets · last 7 days</p><button type="button" aria-pressed={display==="list"} className="min-h-11 px-2 text-xs text-muted-foreground" onClick={()=>{setDisplay(d=>d==="body"?"list":"body");setPicked(null);setSheetOpen(false);}}>{display==="body"?"List":"Body"}</button></div>}
      {display==="list"&&recoveryMap&&<button type="button" className="min-h-11 text-sm font-medium" onClick={()=>setDisplay("body")}>Back to body view</button>}
      {display==="body"?<div className="mx-auto w-full max-w-md" data-muscle-workspace>
        {/* One mounted viewer: changing the metric repaints textures, not the camera. */}
        <BodyView colorOf={symptomMode?()=>null:recovering?(recoveryMap!.loading?()=>null:recoveryMap!.colorOf):colorOf} picked={picked} onPick={pickFromBody} dark={dark}
          heightClass={compact?"h-[clamp(240px,36dvh,320px)] md:h-[340px]":"h-[clamp(300px,48dvh,400px)] md:h-[400px]"} compactControls minimalControls={compact && !!recoveryMap} focusAreas={!!recoveryMap} pulsePaused={detailOpen} emphasizeMarks={symptomMode} preferMuscles={recovering&&!symptomMode} onRegionPick={regionalResults ? openRegion : undefined} onList={()=>{setDisplay("list");setPicked(null);setSheetOpen(false);}} marks={recovering&&!recoveryMap!.loading?recoveryMap!.marks:undefined}
          onMarkPick={symptomMode?(marks)=>{const matches=reports.filter(r=>marks.some(m=>m.region===r.region&&m.site===r.site&&m.side===r.side));if(matches.length){openReport(matches);return true;}return false;}:undefined}/>
        {!recoveryMap&&<p className="text-center text-xs text-muted-foreground">Drag to rotate · Tap for details</p>}
      </div>:recovering?<div className="divide-y divide-border/60">{read.rows.map(r=><button key={r.muscle} type="button" className="flex min-h-11 w-full items-center gap-2 text-left text-sm" onClick={()=>pickFromBody(r.muscle)}><span className="h-2.5 w-2.5 rounded-full" style={{background:recoveryMap!.colorOf(r.muscle)??undefined}}/><span className="flex-1">{r.muscle}</span><span className="text-xs text-muted-foreground">{recoveryMap!.loading?"Loading":RECOVERY_LABEL[recoveryMap!.data.muscles[r.muscle]?.state??"none"]} ›</span></button>)}</div>:<MuscleList read={read} mode={mode} dark={dark} picked={phone?null:picked} onPick={pickFromBody} coached={coached} credit={credit} onExercise={onExercise}/>}
      {regionalResults && start && end && <>
        {!recoveryMap&&<RegionalAnatomyLinks onPick={openRegion}/>}
        <Sheet open={region !== null} onOpenChange={open=>{if(!open)setRegion(null);}}>
          <SheetContent side="bottom" swipeToClose className="max-h-[85dvh] overflow-y-auto rounded-t-2xl p-5">
            <SheetTitle>{REGIONS.find(r=>r.key===region)?.label ?? "Anatomy details"}</SheetTitle>
            <SheetDescription>Logged exercise exposure · selected period</SheetDescription>
            {region && <RegionalAnatomy key={region} region={region} results={regionalResults} start={start} end={end} clientId={regionalClientId} blockId={regionalBlockId}/>}
          </SheetContent>
        </Sheet>
      </>}
      {recovering?<div className="space-y-2">
        {recoveryMap!.loading?<p role="status" className="text-xs text-muted-foreground">Loading recovery…</p>:<><Popover><PopoverTrigger asChild><button type="button" className="mx-auto flex min-h-11 items-center gap-2 text-xs text-muted-foreground">{symptomMode?"Report key":"Fatigue"}{!symptomMode&&<span className="flex gap-0.5">{RECOVERY_STATES.map(state=><span key={state} className="h-2 w-5 rounded-sm" style={{background:RECOVERY_COLORS[dark?"dark":"light"][state]}}/>)}</span>}<span aria-hidden>ⓘ</span></button></PopoverTrigger><PopoverContent className="w-72 space-y-2 text-xs"><div className="flex flex-wrap justify-center items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" aria-label="Estimated fatigue legend" hidden={symptomMode}>
          {RECOVERY_STATES.map((state,i)=><span key={state} className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm" style={{background:RECOVERY_COLORS[dark?"dark":"light"][state]}}/>{RECOVERY_WORDS[i]}</span>)}
        </div>
        {recoveryMap!.marks.length>0&&<div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">{(["limit","general","reported"] as const).filter(t=>recoveryMap!.marks.some(m=>m.tone===t)).map(t=><span key={t} className="inline-flex items-center gap-1"><span className="h-2.5 w-3 rounded-sm border" style={{borderColor:MARK_COLORS[dark?"dark":"light"][t],background:t==="reported"?"transparent":`repeating-linear-gradient(45deg, ${MARK_COLORS[dark?"dark":"light"][t]} 0 2px, transparent 2px 4px)`}}/>{t==="limit"?"Pain / joint symptoms":t==="general"?"Other symptoms":"Reported soreness / tightness"}</span>)}</div>}
        <p className="mt-2 text-center text-xs text-muted-foreground">Fatigue is estimated from logs, not a measure of healing.</p></PopoverContent></Popover>
        </>}
        
            </div>:<>
        {display==="body"&&<Popover><PopoverTrigger asChild><button type="button" className="mx-auto flex min-h-11 items-center gap-2 text-xs text-muted-foreground">Volume <span className="flex gap-0.5">{WORKLOAD_LEVELS[dark?"dark":"light"].map((c,i)=><span key={i} className="h-2 w-4 rounded-sm" style={{background:c}}/>)}</span> ⓘ</button></PopoverTrigger><PopoverContent className="w-72"><ModeLegend mode={mode} dark={dark}/></PopoverContent></Popover>}
        {!compact && <details className="border-t border-border/60 text-xs"><summary className="flex min-h-11 cursor-pointer items-center font-medium">Map options</summary>
          <div className="space-y-2 pb-2"><div className="flex items-center gap-2">
            <select aria-label="Muscle heatmap metric" value={mode} onChange={e=>setMode(e.target.value as MuscleMode)} className="min-h-11 min-w-0 flex-1 rounded-lg border border-border bg-background px-2 text-sm" data-muscle-metric-select>
              {MUSCLE_MODES.filter(m=>m.key!=="development").map(m=><option key={m.key} value={m.key}>{m.key==="fit"?"Plan vs actual":"Training volume"}</option>)}<option value="change">Compare periods</option>
            </select><InfoTip label="About muscle colours">{modeMeans(mode, read.reference)}</InfoTip>{onCredit&&<MapSettings credit={credit} onCredit={onCredit} phone={phone}/>}
          </div>
      {mode==="change"&&<div className="my-2 space-y-2"><select aria-label="Compare muscle training period" className="min-h-10 w-full rounded-lg border bg-background px-2 text-xs" value={comparePeriod} onChange={e=>setComparePeriod(e.target.value)}><option value="previous">Previous equal period</option>{periods.filter(p=>start&&p.end<start).map(p=><option key={p.id} value={p.id}>{p.name} · {p.start} – {p.end}</option>)}<option value="custom">Custom dates</option></select>{comparePeriod==="custom"&&<div className="grid grid-cols-2 gap-2"><label className="text-xs">From<input className="block min-h-10 w-full rounded-lg border bg-background text-xs" type="date" value={customStart} onChange={e=>setCustomStart(e.target.value)}/></label><label className="text-xs">To<input className="block min-h-10 w-full rounded-lg border bg-background text-xs" type="date" max={start} value={customEnd} onChange={e=>setCustomEnd(e.target.value)}/></label></div>}{comparison&&start&&(!comparison.start||!comparison.end||comparison.end<comparison.start||comparison.end>=start)?<p className="text-xs text-muted-foreground">Choose a valid earlier period; showing previous equal period until then.</p>:<p className="text-xs text-muted-foreground">Comparing equal elapsed days.</p>}</div>}

      {mode==="change"&&!hasComparison&&<p className="mt-2 text-xs text-muted-foreground">No comparable training logs in the selected periods.</p>}
      {credit !== DEFAULT_SUPPORT_CREDIT && onCredit && (
        <p className="mt-1 text-[12px] text-muted-foreground" data-muscle-credit-note>
          Supporting muscles count as{" "}
          {credit === 1 ? "a full set" : "nothing"} here.{" "}
          <button
            type="button"
            onClick={() => onCredit(DEFAULT_SUPPORT_CREDIT)}
            className="font-medium text-foreground underline underline-offset-2"
          >
            Back to half a set
          </button>
        </p>
      )}

          </div>
        </details>}
        {!recoveryMap&&!compact&&!phone&&display==="body"&&pickedRow&&<MuscleDetail row={pickedRow} mode={mode} coached={coached} credit={credit} enough={read.enoughData} onExercise={onExercise} onClear={()=>setPicked(null)}/>}
      </>}
      {severeReport&&<p className="text-xs text-rose-600 dark:text-rose-300" data-recent-severe-report>Severe symptom reported: {severeReport.label} · {severeReport.day}</p>}
      <Sheet open={detailOpen} onOpenChange={setSheetOpen}>
        <SheetContent side="bottom" swipeToClose hideCloseButton className="max-h-[82dvh] gap-0 overflow-y-auto rounded-t-[22px] p-0 pb-[max(env(safe-area-inset-bottom),1rem)]" data-muscle-sheet>
          <span aria-hidden className="mx-auto mt-2.5 block h-1 w-10 rounded-full bg-muted-foreground/30"/>
          <SheetTitle className="sr-only">{picked??"Reported symptoms"}</SheetTitle><SheetDescription className="sr-only">{recovering?"Recent recovery and reported symptoms":"Training details for the selected muscle"}</SheetDescription>
          {recovering?<div className="space-y-3 p-5" data-analytics-recovery-muscle>
            <div className="flex items-center justify-between"><h3 className="text-lg font-semibold">{selectedReports.length?"Report details":picked??"Reported symptoms"}</h3><button type="button" className="h-11 w-11" aria-label="Close recovery detail" onClick={()=>setSheetOpen(false)}><X className="mx-auto h-4 w-4"/></button></div>
            {symptomMode&&!selectedReports.length&&!reports.some(r=>picked&&r.muscles.includes(picked))&&<p className="text-sm text-muted-foreground">No recent symptom report linked to this region.</p>}{recoveryMap?.loading?<p>Loading recovery…</p>:recoveryMuscle&&<><p className="text-sm font-medium">{RECOVERY_LABEL[recoveryMuscle.state]}</p><div className="grid grid-cols-2 gap-3"><Stat label="Last trained" value={recoveryMuscle.lastTrained??"No recent log"}/><Stat label="Sets in last 3 days" value={fmtSets(recoveryMuscle.sets72h)}/></div>{recoveryMuscle.mainExercise&&<p className="text-sm text-muted-foreground">Main contributing exercise: {recoveryMuscle.mainExercise}</p>}<MuscleActivityContributions muscle={recoveryMuscle}/></>}
            {selectedReports.length>0?<>
              {selectedReports.length>1&&<label className="block text-xs text-muted-foreground">Reported area<select className="mt-1 block min-h-11 w-full rounded-lg border bg-background px-2 text-sm text-foreground" value={selectedReportIndex} onChange={e=>setSelectedReportIndex(Number(e.target.value))}>{selectedReports.map((r,i)=><option key={r.reportId??i} value={i}>{r.label}</option>)}</select></label>}
              <Suspense fallback={<p role="status">Loading report…</p>}><InjuryDetail key={selectedReports[selectedReportIndex]?.reportId??selectedReportIndex} report={selectedReports[selectedReportIndex]??selectedReports[0]} clientId={regionalClientId}/></Suspense>
            </>:reports.filter(r=>picked&&r.muscles.includes(picked)).map((r,i)=><button type="button" key={r.label+r.day+i} onClick={()=>openReport([r])} className="flex min-h-12 w-full items-center justify-between border-t py-2 text-left"><span><span className="block font-medium">{r.label}</span><span className="text-sm text-muted-foreground">{classLabel(r.cls)} · {r.day}</span></span><span>›</span></button>)}
            <p className="text-xs text-muted-foreground">{!symptomMode&&"Today’s fatigue is estimated from recent training and activity. "}Past symptoms are reports, not confirmation of current pain or a diagnosis.</p>
          </div>:compact&&pickedRow?<div className="space-y-3 p-5"><div className="flex items-center justify-between"><h3 className="text-lg font-semibold">{pickedRow.muscle}</h3><button type="button" className="h-11 w-11" aria-label="Close muscle detail" onClick={()=>setSheetOpen(false)}><X className="mx-auto h-4 w-4"/></button></div><p className="text-xs text-muted-foreground">Last 7 days · logged working sets</p><div className="grid grid-cols-2 gap-3"><Stat label="Credited sets" value={fmtSets(pickedRow.period.total)}/><Stat label="Days trained" value={String(pickedRow.period.days)}/></div><div className="grid grid-cols-2 gap-3"><Stat label="Direct sets" value={pickedRow.period.direct}/><Stat label="Supporting sets" value={pickedRow.period.supporting}/>{pickedRow.averageRpe!=null&&<Stat label="Average RPE" value={pickedRow.averageRpe.toFixed(1)}/>}</div>{pickedRow.period.before&&<p className="text-sm text-muted-foreground">{periodChangeWords(pickedRow.period,shortRange(pickedRow.period.before.start,pickedRow.period.before.end))}</p>}{pickedRow.exercises.length>0&&<details><summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">Exercises</summary>{pickedRow.exercises.map(e=><p className="py-1 text-sm" key={e.name}>{e.name}</p>)}</details>}</div>:pickedRow&&<MuscleDetail row={pickedRow} mode={mode} coached={coached} credit={credit} enough={read.enoughData} onExercise={onExercise?(name)=>{setSheetOpen(false);onExercise(name)}:undefined} onClear={()=>setSheetOpen(false)} bare/>}
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** The supporting-muscle setting: a small popover on a computer, a bottom sheet on a phone. */
function MapSettings({
  credit,
  onCredit,
  phone,
}: {
  credit: SupportCredit;
  onCredit: (c: SupportCredit) => void;
  phone: boolean;
}) {
  const [open, setOpen] = useState(false);
  const trigger = (
    <button
      type="button"
      aria-label="Map settings: how supporting muscles are counted"
      className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
      data-muscle-settings
      onClick={phone ? () => setOpen(true) : undefined}
    >
      <SlidersHorizontal className="h-4 w-4" />
      {credit !== DEFAULT_SUPPORT_CREDIT && (
        <span aria-hidden className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-foreground" />
      )}
    </button>
  );
  const body = (
    <CreditChoices
      credit={credit}
      onPick={(c) => {
        onCredit(c);
        setOpen(false);
      }}
    />
  );
  if (phone)
    return (
      <>
        {trigger}
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent
            side="bottom"
            swipeToClose
            hideCloseButton
            className="gap-0 rounded-t-[22px] px-5 pb-[max(env(safe-area-inset-bottom),1rem)] pt-0"
            data-muscle-settings-sheet
          >
            <span
              aria-hidden
              className="mx-auto mt-2.5 block h-1 w-10 rounded-full bg-muted-foreground/30"
            />
            <SheetTitle className="mt-4 text-[17px] font-semibold">
              How supporting muscles are counted
            </SheetTitle>
            <SheetDescription className="sr-only">
              Choose how a set counts for a muscle the exercise only helps.
            </SheetDescription>
            {body}
          </SheetContent>
        </Sheet>
      </>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="end" className="w-80 rounded-xl p-4" data-muscle-settings-popover>
        <div className="text-[14px] font-semibold text-foreground">
          How supporting muscles are counted
        </div>
        {body}
      </PopoverContent>
    </Popover>
  );
}

function CreditChoices({
  credit,
  onPick,
}: {
  credit: SupportCredit;
  onPick: (c: SupportCredit) => void;
}) {
  return (
    <div>
      <p className="mt-2 text-[14px] leading-relaxed text-foreground/85">
        Exercises often train more than one muscle. For example, bench press mainly trains your
        chest but also works your triceps. We count supporting muscles as half a set by default.
      </p>
      <div className="mt-3 space-y-1" role="radiogroup" aria-label="Count a supporting muscle as">
        {SUPPORT_CREDITS.map((c) => (
          <button
            key={c.value}
            type="button"
            role="radio"
            aria-checked={credit === c.value}
            onClick={() => onPick(c.value)}
            className={cn(
              "flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 text-left text-[14px] transition",
              credit === c.value ? "bg-secondary font-semibold text-foreground" : "hover:bg-muted/60",
            )}
            data-credit={c.value}
          >
            <span>
              {c.label}
              {c.value === DEFAULT_SUPPORT_CREDIT && (
                <span className="ml-1.5 font-normal text-muted-foreground">(default)</span>
              )}
            </span>
            {credit === c.value && <Check className="h-4 w-4" />}
          </button>
        ))}
      </div>
      <p className="mt-2 text-[12px] text-muted-foreground">
        Changes the map, the list and the muscle numbers on this page. Saved on this device.
      </p>
    </div>
  );
}

function ModeLegend({ mode, dark }: { mode: MuscleMode; dark: boolean }) {
  const p = PALETTE[dark ? "dark" : "light"];
  const skin = BODY_THEME[dark ? "dark" : "light"].skin;
  const sw = (c: string, label: string, outline = false) => (
    <span key={label} className="inline-flex items-center gap-1.5">
      <span
        className={cn("h-3 w-3 shrink-0 rounded-[3px]", outline && "border border-border")}
        style={{ background: c }}
      />
      {label}
    </span>
  );
  return (
    <div
      className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-muted-foreground"
      data-muscle-legend
    >
      {mode === "change"
        ? [sw("#bf665d", "Fewer sets"), sw(p.steady, "Similar"), sw("#36a6cf", "More sets"), sw(skin, "No data", true)]
        : mode === "distribution"
        ? [sw(skin,"No logged work",true), ...[1,2,3,4].map(l=><span key={l} className="h-3 w-3 rounded-[3px]" style={{background:levelColor(l as MuscleLevel,dark)??skin}}/>), <span key="more">More work</span>]
        : mode === "fit"
          ? [
              sw(p.supported, "On track"),
              sw(p.look, "Lighter"),
              sw(p.gap, "Below target"),
              sw(p.more, "Above target"),
              sw(skin, "Too early to tell", true),
            ]
          : [
              sw(p.supported, "Lifts improving"),
              sw(p.look, "Worth a look"),
              sw(p.steady, "No clear signal"),
              sw(skin, "Too early to tell", true),
            ]}
    </div>
  );
}

// ── the body ───────────────────────────────────────────────────────────

/** Where the camera goes for each area (the drawing's y mapped into the 3D world, y up). */
export type BodyFocus = "full" | "head" | "hands" | "feet";
const FOCUS_CAM: Record<BodyFocus, { zoom: number; panY: number; pitch: number }> = {
  full: { zoom: 1, panY: 0, pitch: 0.04 },
  head: { zoom: 3, panY: 0.83, pitch: 0.02 },
  hands: { zoom: 2.2, panY: -0.15, pitch: 0.04 },
  feet: { zoom: 2.9, panY: -0.9, pitch: 0.12 },
};
const FOCUS_LABEL: Record<BodyFocus, string> = { full: "Body", head: "Head", hands: "Hands", feet: "Feet" };


/**
 * The 3D body (2D where WebGL2 isn't there), coloured by `colorOf`. Shared by
 * the muscle training map and the Workouts page's recovery (`preview`: a
 * small still body on the dashboard, no controls and no gestures, its tap the
 * caller's; the full-screen recovery page uses the interactive one).
 */
export function BodyView({
  colorOf,
  picked,
  onPick,
  dark,
  onList,
  preview = false,
  heightClass,
  ariaLabel = "Body coloured by the selected mode. Drag to rotate or pan, pinch to zoom, tap a muscle for details.",
  marks,
  focusAreas = false,
  compactControls = false,
  minimalControls = false,
  onMarkPick,
  onRegionPick,
  pulsePaused = false,
  emphasizeMarks = false,
  preferMuscles = false,
}: {
  pulsePaused?: boolean;
  emphasizeMarks?: boolean;
  preferMuscles?: boolean;
  onRegionPick?: (region: TrainingRegion)=>void;
  colorOf: (m: FineMuscle) => string | null;
  picked: FineMuscle | null;
  onPick: (m: FineMuscle | null) => void;
  dark: boolean;
  /** Reported symptoms drawn over the colours (paint.ts: a hatch and an edge on the spot). */
  marks?: BodyMark[];
  /** Body · Head · Hands · Feet: the camera goes there in one tap (the full-screen views). */
  focusAreas?: boolean;
  compactControls?: boolean;
  minimalControls?: boolean;
  onMarkPick?: (marks:BodyMark[])=>boolean;
  /** the List button (the muscle map's table view); none when not given */
  onList?: () => void;
  preview?: boolean;
  heightClass?: string;
  ariaLabel?: string;
}) {
  const [mode3d, setMode3d] = useState<"loading" | "3d" | "2d">("loading");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const rendRef = useRef<import("@/lib/body3d/renderer").BodyRenderer | null>(null);
  const animRef = useRef<number | null>(null);
  const reduced =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const [snap, setSnap] = useState<ViewSnap>("front");
  const [pulseView,setPulseView]=useState<ViewKey>("front");
  const markSignature=JSON.stringify(marks??[]);
  const pulseMark=useMemo(()=>pulseMarkFor(JSON.parse(markSignature) as BodyMark[],pulseView),[markSignature,pulseView]);
  // The interactive canvas owns both axes; scroll the surrounding page outside it.
  const [dragMode, setDragMode] = useState<DragMode>("auto");
  const [expanded,setExpanded]=useState(false);
  const [viewerToolsOpen, setViewerToolsOpen] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const syncZoomed = useCallback(() => {
    const r = rendRef.current;
    setZoomed(!!r && r.cam.zoom > PAN_ZOOM);
    if(r){setSnap(viewSnap(r.cam.yaw));const c=Math.cos(r.cam.yaw);setPulseView(c>.5?"front":c<-.5?"back":"side");}
  }, []);
  const arenaId = `body3d:${useId()}`;

  // build after the page paints: the mesh takes ~200 ms once, then it's cached
  useEffect(() => {
    let cancelled = false;
    const start = () => {
      void (async () => {
        try {
          const [{ bodyMesh }, { BodyRenderer, webgl2Available }] = await Promise.all([
            import("@/lib/body3d/body-mesh"),
            import("@/lib/body3d/renderer"),
          ]);
          if (cancelled) return;
          if (!webgl2Available()) return setMode3d("2d");
          const mesh = bodyMesh();
          if (cancelled || !canvasRef.current) return;
          const r = new BodyRenderer(canvasRef.current, mesh);
          r.cam = { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 };
          rendRef.current = r;
          setMode3d("3d");
        } catch {
          setMode3d("2d");
        }
      })();
    };
    const w = window as any;
    const h = w.requestIdleCallback
      ? w.requestIdleCallback(start, { timeout: 600 })
      : window.setTimeout(start, 60);
    return () => {
      cancelled = true;
      if (w.cancelIdleCallback) w.cancelIdleCallback(h);
      else window.clearTimeout(h);
      rendRef.current?.dispose();
      rendRef.current = null;
      if (animRef.current) cancelAnimationFrame(animRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const draw = useCallback(() => {
    const r = rendRef.current;
    const c = canvasRef.current;
    const box = boxRef.current;
    if (!r || !c || !box) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(box.clientWidth * dpr);
    const h = Math.round(box.clientHeight * dpr);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    r.render();
  }, []);

  // repaint the skin whenever the colours, the pick or the theme change
  useEffect(() => {
    const r = rendRef.current;
    if (mode3d !== "3d" || !r) return;
    const th = BODY_THEME[dark ? "dark" : "light"];
    const views = (["front", "back", "side"] as ViewKey[]).map((k) =>
      paintView(k, colorOf, th, picked, undefined, marks ?? [], dark, emphasizeMarks),
    );
    r.setTheme(dark);
    r.setTextures(views as [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement]);
    draw();
  }, [mode3d, colorOf, picked, dark, draw, marks, emphasizeMarks]);

  // One visible injury cue, with quiet gaps and no idle GPU loop. The
  // texture is anchored to the body so turning/pinching keeps it on the spot.
  useEffect(()=>{
    const r=rendRef.current, box=boxRef.current;
    if(mode3d!=="3d"||!r||!box||!pulseMark||preview||reduced||pulsePaused)return;
    const media=window.matchMedia("(prefers-reduced-motion: reduce)");
    r.setPulseMasks((["front","back","side"] as ViewKey[]).map(k=>paintPulseMask(k,pulseMark)) as [HTMLCanvasElement,HTMLCanvasElement,HTMLCanvasElement],pulseMark.side);
    let frame=0,timer=0,visible=false,disposed=false;
    const stop=()=>{cancelAnimationFrame(frame);window.clearTimeout(timer);r.setPulse(0);draw();};
    const run=()=>{
      if(disposed||!visible||document.hidden||media.matches)return;
      const start=performance.now();let last=0;
      const step=(now:number)=>{
        if(disposed||!visible||document.hidden||media.matches){stop();return;}
        const elapsed=now-start;
        if(elapsed>=2600){r.setPulse(0);draw();timer=window.setTimeout(run,emphasizeMarks?2400:7600);return;}
        // Two gentle 1.3-second waves, at no more than 30 renders/sec.
        if(now-last>=32){last=now;r.setPulse(Math.pow(Math.sin(Math.PI*elapsed/1300),2)*0.95);draw();}
        frame=requestAnimationFrame(step);
      };
      frame=requestAnimationFrame(step);
    };
    const refresh=()=>{stop();if(visible&&!document.hidden&&!media.matches)timer=window.setTimeout(run,500);};
    const observer=typeof IntersectionObserver!=="undefined"?new IntersectionObserver(([entry])=>{visible=entry.isIntersecting&&entry.intersectionRatio>=.25;refresh();},{threshold:[0,.25]}):null;
    if(observer)observer.observe(box);else{visible=true;refresh();}
    document.addEventListener("visibilitychange",refresh);media.addEventListener?.("change",refresh);
    return()=>{disposed=true;observer?.disconnect();document.removeEventListener("visibilitychange",refresh);media.removeEventListener?.("change",refresh);stop();};
  },[mode3d,pulseMark,preview,reduced,pulsePaused,draw,emphasizeMarks]);

  // Explicit view shortcuts animate the same camera as touch gestures.
  const animateTo = useCallback(
    (target: Partial<CameraState>, ms = 360) => {
      const r = rendRef.current;
      if (!r) return;
      if (animRef.current != null) cancelAnimationFrame(animRef.current);
      animRef.current = null;
      const from = { ...r.cam };
      // the short way round
      const ty = shortestYaw(from.yaw, target.yaw ?? from.yaw);
      const to = { ...from, ...target, yaw: ty };
      if (reduced) {
        r.cam = to;
        draw();
        syncZoomed();
        return;
      }
      const t0 = performance.now();
      const step = (t: number) => {
        const k = Math.min(1, (t - t0) / ms);
        const e = 1 - Math.pow(1 - k, 3);
        r.cam = {
          yaw: from.yaw + (to.yaw - from.yaw) * e,
          pitch: from.pitch + (to.pitch - from.pitch) * e,
          zoom: from.zoom + (to.zoom - from.zoom) * e,
          panX: from.panX + (to.panX - from.panX) * e,
          panY: from.panY + (to.panY - from.panY) * e,
        };
        draw();
        syncZoomed();
        if (k < 1) animRef.current = requestAnimationFrame(step);
        else animRef.current = null;
      };
      animRef.current = requestAnimationFrame(step);
    },
    [draw, reduced, syncZoomed],
  );
  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(box);
    return () => ro.disconnect();
  }, [draw, mode3d]);

  // One pointer owner and one camera, shared by embedded and expanded views.
  const ptrs = useRef(new Map<number, Point>());
  const gesture = useRef<{ start: Point; t: number; moved: boolean; forcePan: boolean; pick: boolean } | null>(null);
  const stopAnimation = () => {
    if (animRef.current != null) cancelAnimationFrame(animRef.current);
    animRef.current = null;
  };
  const endGesture = useCallback(() => {
    const ids = [...ptrs.current.keys()];
    ptrs.current.clear();
    gesture.current = null;
    const box = boxRef.current;
    for (const id of ids) {
      if (box?.hasPointerCapture?.(id)) box.releasePointerCapture(id);
    }
    releaseGesture(arenaId);
    syncZoomed();
  }, [arenaId, syncZoomed]);
  useEffect(() => {
    const stop = onGestureReset(endGesture);
    return () => { stop(); endGesture(); };
  }, [endGesture]);
  useEffect(() => { endGesture(); }, [expanded, endGesture]);
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = rendRef.current;
    if (!r || (e.pointerType === "mouse" && ![0, 1, 2].includes(e.button))) return;
    if (!ptrs.current.size && e.pointerType !== "mouse" && isBackEdge(e.clientX)) return;
    if (!claimGesture(arenaId)) return;
    const point = { x: e.clientX, y: e.clientY };
    ptrs.current.set(e.pointerId, point);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic or ended pointer */ }
    stopAnimation();
    if (e.pointerType === "mouse") e.currentTarget.focus({ preventScroll: true });
    if (gesture.current) {
      gesture.current.moved = true;
      gesture.current.pick = false;
    } else {
      gesture.current = { start: point, t: performance.now(), moved: false,
        forcePan: e.button === 1 || e.button === 2 || e.shiftKey, pick: e.button === 0 && !e.shiftKey };
    }
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = rendRef.current, g = gesture.current;
    const prev = ptrs.current.get(e.pointerId);
    if (!r || !g || !prev) return;
    if (heldByOther(arenaId)) return endGesture();
    const before = [...ptrs.current.values()];
    const point = { x: e.clientX, y: e.clientY };
    ptrs.current.set(e.pointerId, point);
    const after = [...ptrs.current.values()];
    const rect = e.currentTarget.getBoundingClientRect();
    const viewport = { width: rect.width, height: rect.height };
    if (after.length >= 2) {
      g.moved = true;
      g.pick = false;
      if (after.length !== 2) return;
      const local = (p: Point) => ({ x: p.x - rect.left, y: p.y - rect.top });
      const oldDistance = distance(before[0], before[1]);
      const ratio = oldDistance > 2 ? distance(after[0], after[1]) / oldDistance : 1;
      r.cam = zoomCamera(r.cam, ratio, local(midpoint(before[0], before[1])), local(midpoint(after[0], after[1])), viewport);
    } else {
      if (!g.moved && distance(point, g.start) <= 6) return;
      const origin = g.moved ? prev : g.start;
      g.moved = true;
      r.cam = dragCamera(r.cam, point.x - origin.x, point.y - origin.y, viewport, dragMode, g.forcePan || e.shiftKey);
    }
    draw();
    syncZoomed();
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = rendRef.current, g = gesture.current;
    if (!ptrs.current.has(e.pointerId)) return;
    ptrs.current.delete(e.pointerId);
    if (ptrs.current.size) return;
    endGesture();
    if (r && g && g.pick && !g.moved && distance(g.start, { x: e.clientX, y: e.clientY }) <= 6 && performance.now() - g.t < 400) {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const hit = r.pick(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
      if (!hit) return onPick(null);
      const { front, back } = hit.weights;
      const view: ViewKey =
        front >= back && front >= hit.weights.side
          ? "front"
          : back >= hit.weights.side
            ? "back"
            : "side";
      const [x, y, z] = hit.p;
      const px=view==="front"?x:view==="back"?400-x:z+205;
      if(onMarkPick&&marks?.length&&onMarkPick(marksAt(view,px,y,marks,18)))return;
       const muscle=muscleAt(view,px,y);
       if(preferMuscles&&muscle)return onPick(muscle);
      const region=regionForSite(partAt(atlasView(view,"R").parts.filter(p=>!p.deep),[px,y],4)?.region);
      if(region && onRegionPick){if(focusAreas)focusOn(region);onRegionPick(region);return;}
      const m =
        view === "front"
          ? muscleAt("front", x, y)
          : view === "back"
            ? muscleAt("back", 400 - x, y)
            : muscleAt("side", z + 205, y);
      onPick(m);
    }
  };
  // Ignore capture loss for an already lifted pointer; cancellation never selects anatomy.
  const onCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!ptrs.current.has(e.pointerId)) return;
    endGesture();
  };
  // Wheel zoom in fullscreen or a focused desktop viewer, plus trackpad pinch anywhere on the canvas.
  // Plain scrolling over the unfocused embedded viewer still scrolls the page.
  useEffect(() => {
    const box = boxRef.current;
    if (!box || preview) return;
    const onWheel = (e: WheelEvent) => {
      const r = rendRef.current;
      if (!r || !(expanded || document.activeElement === box || e.ctrlKey || e.metaKey || e.shiftKey)) return;
      if (!e.cancelable) return;
      e.preventDefault();
      if (animRef.current != null) cancelAnimationFrame(animRef.current);
      animRef.current = null;
      const rect = box.getBoundingClientRect();
      const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1;
      const point = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      r.cam = zoomCamera(r.cam, Math.exp(-Math.max(-200, Math.min(200, e.deltaY * scale)) * 0.0025), point, point, { width: rect.width, height: rect.height });
      draw();
      syncZoomed();
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => box.removeEventListener("wheel", onWheel);
  }, [draw, mode3d, syncZoomed, expanded, preview]);
  const [focus, setFocus] = useState<BodyFocus>("full");
  useEffect(()=>{if(!expanded)return;const close=(e:KeyboardEvent)=>{if(e.key==="Escape")setExpanded(false);};document.addEventListener("keydown",close);return()=>document.removeEventListener("keydown",close);},[expanded]);
  const reset = () => {
    setFocus("full");
    setDragMode("auto");
    endGesture();
    animateTo({ yaw: 0, zoom: 1, panX: 0, panY: 0, pitch: 0 });
  };
  const focusOn = (f: BodyFocus) => {
    setFocus(f);
    endGesture();
    animateTo({ ...FOCUS_CAM[f], panX: 0 });
  };

  const turnTo = (v: ViewSnap) => {
    const r = rendRef.current;
    if (!r) return;
    endGesture();
    animateTo({ yaw: snapYaw(v, r.cam.yaw), pitch: 0 });
  };

  const quietViewer = minimalControls && !expanded;
  const viewerControlClass = "grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground data-[state=open]:bg-muted/60 data-[state=open]:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  if (mode3d === "2d")
    return <div><Body2D colorOf={colorOf} picked={picked} onPick={onPick} dark={dark} still={preview} marks={marks} onMarkPick={onMarkPick} onRegionPick={onRegionPick} emphasizeMarks={emphasizeMarks} preferMuscles={preferMuscles} pulseMark={!preview&&!pulsePaused&&!reduced?pulseMark:null} />{!preview&&(onRegionPick||onList)&&<div className="flex justify-center gap-2"><Popover><PopoverTrigger asChild><button type="button" className="min-h-11 rounded-lg bg-muted/40 px-3 text-sm" aria-label="Navigate anatomy"><PersonStanding className="inline h-4 w-4"/> Regions</button></PopoverTrigger><PopoverContent className="w-44 p-2">{onRegionPick&&REGIONS.map(r=><button type="button" key={r.key} className="min-h-11 w-full text-left text-sm" onClick={()=>onRegionPick(r.key)}>{r.label}</button>)}{onList&&<button type="button" className="min-h-11 w-full text-left text-sm" onClick={onList}>Muscle list</button>}</PopoverContent></Popover></div>}</div>;
  return (
    <div className={cn("relative",expanded&&"fixed inset-0 z-50 flex flex-col justify-center bg-background p-4")} data-body3d={mode3d} data-body-preview={preview ? "" : undefined}>
      {!preview && focusAreas && (
        <div className={cn("flex justify-end", quietViewer ? "pointer-events-none absolute right-1 top-1 z-10" : "mb-1")}>
          <div className={cn("inline-flex items-center rounded-xl", quietViewer ? "pointer-events-auto flex-col bg-card/90" : "gap-0.5 bg-muted/30 p-0.5")} role="group" aria-label="Body viewer controls" data-body-viewer-tools>
            {!quietViewer && <><Popover>
              <PopoverTrigger asChild>
                <button type="button" aria-label="Navigate anatomy" title="Navigate anatomy" className={viewerControlClass}>
                  <PersonStanding className="h-4 w-4" aria-hidden />
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-44 p-2" data-body-focus>
                {(Object.keys(FOCUS_CAM) as BodyFocus[]).map(f => (
                  <button key={f} type="button" onClick={() => focusOn(f)} aria-pressed={focus === f} data-body-focus-area={f} className="flex min-h-11 w-full items-center rounded-lg px-3 text-sm hover:bg-muted">
                    {FOCUS_LABEL[f]}
                  </button>
                ))}
              </PopoverContent>
            </Popover>
            <Popover>
              <PopoverTrigger asChild>
                <button type="button" aria-label="Rotate body" title="Rotate body" className={viewerControlClass}>
                  <Rotate3D className="h-4 w-4" aria-hidden />
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-36 p-2">
                {(["front", "side", "back"] as const).map(v => (
                  <button key={v} type="button" className="min-h-11 w-full rounded-lg px-3 text-left text-sm capitalize hover:bg-muted" aria-pressed={snap === v} onClick={() => turnTo(v)}>
                    {v}{snap === v && <Check className="ml-2 inline h-3.5 w-3.5" aria-hidden />}
                  </button>
                ))}
              </PopoverContent>
            </Popover></>}
            <Popover open={viewerToolsOpen} onOpenChange={setViewerToolsOpen}>
              <PopoverTrigger asChild>
                <button type="button" aria-label="Viewer tools" title="Viewer tools" className={viewerControlClass}>
                  <SlidersHorizontal className="h-4 w-4" aria-hidden />
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className={cn("max-h-[65dvh] overflow-y-auto p-2", quietViewer ? "w-64" : "w-56")}>
                {quietViewer && <>
                  <div className="px-2 py-1 text-xs font-medium text-muted-foreground">View</div>
                  <div className="grid grid-cols-3 gap-1">
                    {(["front", "side", "back"] as const).map(v => <button key={v} type="button" aria-pressed={snap === v} className={cn("min-h-11 rounded-lg text-xs capitalize hover:bg-muted", snap === v && "bg-muted font-semibold")} onClick={() => { turnTo(v); setViewerToolsOpen(false); }}>{v}</button>)}
                  </div>
                  <div className="mt-1 border-t border-border/60 px-2 pt-2 text-xs font-medium text-muted-foreground">Focus area</div>
                  <div className="grid grid-cols-2 gap-1" data-body-focus>
                    {(Object.keys(FOCUS_CAM) as BodyFocus[]).map(f => <button key={f} type="button" aria-pressed={focus === f} data-body-focus-area={f} className={cn("min-h-11 rounded-lg text-xs hover:bg-muted", focus === f && "bg-muted font-semibold")} onClick={() => { focusOn(f); setViewerToolsOpen(false); }}>{FOCUS_LABEL[f]}</button>)}
                  </div>
                </>}
                <div className={cn("px-3 py-1 text-xs text-muted-foreground", quietViewer && "mt-1 border-t border-border/60 pt-2")}>Drag mode</div>
                {(["auto", "pan"] as const).map(m => (
                  <button key={m} type="button" aria-pressed={dragMode === m} className="flex min-h-11 w-full items-center justify-between rounded-lg px-3 text-left text-sm hover:bg-muted" onClick={() => { endGesture(); setDragMode(m); if (quietViewer) setViewerToolsOpen(false); }}>
                    {m === "auto" ? "Rotate" : "Move body"}{dragMode === m && <Check className="h-4 w-4" aria-hidden />}
                  </button>
                ))}
                <p className="px-3 py-2 text-xs text-muted-foreground">Drag to rotate at any zoom. Pinch to zoom; two fingers to move. Scroll outside the body.</p>
                <button type="button" className="min-h-11 w-full px-3 text-left text-sm" onClick={() => { reset(); setViewerToolsOpen(false); }}>Reset view</button>
                {onList && <button type="button" className="min-h-11 w-full px-3 text-left text-sm" onClick={() => { setViewerToolsOpen(false); setExpanded(false); onList(); }}>Muscle list</button>}
              </PopoverContent>
            </Popover>
            <button type="button" aria-label={expanded ? "Close fullscreen" : "Expand body viewer"} title={expanded ? "Close fullscreen" : "Expand body viewer"} className={viewerControlClass} onClick={() => setExpanded(v => !v)}>
              {expanded ? <Minimize2 className="h-4 w-4" aria-hidden /> : <Maximize2 className="h-4 w-4" aria-hidden />}
            </button>
            {zoomed && (
              <button type="button" aria-label="Reset view" title="Reset view" className={viewerControlClass} onClick={reset}>
                <RotateCcw className="h-4 w-4" aria-hidden />
              </button>
            )}
          </div>
        </div>
      )}
      <div
        ref={boxRef}
        className={cn(
          "relative w-full select-none overflow-hidden rounded-2xl",
          expanded?"h-[75dvh]":heightClass ?? "h-[420px] md:h-[480px]",
          // Keep touch-action stable throughout a gesture (Safari decides at touch start).
          preview ? "pointer-events-none" : "touch-none overscroll-contain cursor-grab active:cursor-grabbing focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary",
          "bg-[radial-gradient(ellipse_at_50%_40%,var(--muted)_0%,transparent_70%)]",
        )}
        onPointerDown={preview ? undefined : onDown}
        onPointerMove={preview ? undefined : onMove}
        onPointerUp={preview ? undefined : onUp}
        onPointerCancel={preview ? undefined : onCancel}
        onLostPointerCapture={preview ? undefined : onCancel}
        data-gesture={preview ? undefined : "x y"}
        tabIndex={preview ? undefined : 0}
        onContextMenu={preview ? undefined : (e) => e.preventDefault()}
        onKeyDown={preview ? undefined : (e) => {
          const r = rendRef.current;
          if (!r || e.ctrlKey || e.metaKey || e.altKey) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const viewport = { width: rect.width, height: rect.height };
          const center = { x: rect.width / 2, y: rect.height / 2 };
          const directions: Record<string, [number, number]> = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] };
          if (e.key === "Home") { e.preventDefault(); reset(); return; }
          if (!directions[e.key] && !["+", "=", "-"].includes(e.key)) return;
          e.preventDefault();
          stopAnimation();
          if (directions[e.key]) r.cam = dragCamera(r.cam, ...directions[e.key], viewport, dragMode, e.shiftKey);
          else r.cam = zoomCamera(r.cam, e.key === "-" ? 1 / 1.15 : 1.15, center, center, viewport);
          draw(); syncZoomed();
        }}
        onDoubleClick={preview ? undefined : reset}
        role="img"
        aria-label={ariaLabel}
      >
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
        {mode3d === "loading" && (
          <div className="absolute inset-0 jf-skeleton rounded-2xl bg-muted/40" aria-hidden />
        )}
      </div>
      {!preview && !focusAreas && (!compactControls || zoomed || onList) && (
      <div className="mt-2 flex items-center justify-center gap-2">
        {!compactControls && (
        <Segmented
          value={snap}
          onChange={turnTo}
          options={[
            { key: "front", label: "Front" },
            { key: "side", label: "Side" },
            { key: "back", label: "Back" },
          ]}
          label="Turn the body to"
          size="sm"
          className="flex-1"
        />
        )}
        <button
          type="button"
          onClick={reset}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:text-foreground"
          aria-label="Reset the view"
        >
          <RotateCcw className="h-4 w-4" />
        </button>
        {onList && (
          <button
            type="button"
            onClick={onList}
            className="h-9 shrink-0 rounded-lg border border-border px-2.5 text-[12px] font-medium text-muted-foreground hover:text-foreground"
            data-muscle-show-list
          >
            List
          </button>
        )}
      </div>
      )}
    </div>
  );
}

/** The front and back drawings side by side, coloured the same way: the fallback, and lighter on old phones. */
function Body2D({
  colorOf,
  picked,
  onPick,
  dark,
  still = false,
  marks,
  onMarkPick,
  onRegionPick,
  pulseMark,
  emphasizeMarks = false,
  preferMuscles = false,
}: {
  pulseMark?: BodyMark | null;
  emphasizeMarks?: boolean;
  preferMuscles?: boolean;
  onRegionPick?: (region: TrainingRegion)=>void;
  colorOf: (m: FineMuscle) => string | null;
  picked: FineMuscle | null;
  onPick: (m: FineMuscle | null) => void;
  dark: boolean;
  /** a small preview: no taps of its own, as tall as its box */
  still?: boolean;
  marks?: BodyMark[];
  onMarkPick?: (marks:BodyMark[])=>boolean;
}) {
  const th = BODY_THEME[dark ? "dark" : "light"];
  const markColors = MARK_COLORS[dark ? "dark" : "light"];
  const hatchId = useId().replace(/:/g, "");
  return (
    <div className={cn("grid grid-cols-2 gap-2", still && "pointer-events-none")} data-body2d data-symptom-emphasis={emphasizeMarks?"true":undefined}>
      <style>{`@media(prefers-reduced-motion:no-preference){[data-body2d] [data-pulse-mark]{animation:body-symptom-cue 10.2s ease-in-out infinite}@keyframes body-symptom-cue{0%,12.7%,25.5%,100%{opacity:0}6.4%,19.1%{opacity:.9}}[data-body2d][data-symptom-emphasis="true"] [data-pulse-mark]{animation:body-symptom-cue 5s ease-in-out infinite}}`}</style>
      {(["front", "back"] as const).map((k) => {
        const v = atlasView(k, "R");
        return (
          <figure key={k} className="min-w-0">
            <svg
              viewBox="0 0 400 920"
              className={still ? "h-[150px] w-full" : "h-[340px] w-full"}
              role="img"
              aria-label={`${k === "front" ? "Front" : "Back"} of the body`}
              onClickCapture={still?undefined:e=>{
                if(!onMarkPick&&!preferMuscles)return;
                const matrix=e.currentTarget.getScreenCTM();
                if(!matrix)return;
                const point=e.currentTarget.createSVGPoint();
                point.x=e.clientX;point.y=e.clientY;
                const {x,y}=point.matrixTransform(matrix.inverse());
                if(onMarkPick&&marks?.length&&onMarkPick(marksAt(k,x,y,marks,18))){
                  e.stopPropagation();return;
                }
                const muscle=preferMuscles?muscleAt(k,x,y):null;
                if(muscle){e.stopPropagation();onPick(muscle);}
              }}
            >
              <path d={v.silhouette} fill={th.skin} />
              <path d={v.head} fill={th.skin} />
              {v.parts
                .filter((p) => !p.deep && p.kind === "muscle" && muscleOfSite(p.site))
                .map((p) => {
                  const m = muscleOfSite(p.site)!;
                  return (
                    <path
                      key={p.id}
                      d={p.d}
                      fill={colorOf(m) ?? th.skin}
                      stroke={picked === m ? th.pickEdge : th.line}
                      strokeWidth={picked === m ? 2.4 : 0.8}
                      onClick={() => onPick(m)}
                      className="cursor-pointer"
                    >
                      <title>{m}</title>
                    </path>
                  );
                })}
              {onRegionPick && v.parts.filter(p=>!p.deep && regionForSite(p.region)).map(p=><path key={"region-"+p.id} d={p.d} fill="transparent" className="cursor-pointer" onClick={()=>onRegionPick(regionForSite(p.region)!)}><title>{REGIONS.find(r=>r.key===regionForSite(p.region))?.label}</title></path>)}
              {pulseMark && k === (atlasView("front","R").parts.some(p=>partShowsMark(p,pulseMark,true)&&(!p.deep||p.site===pulseMark.site))?"front":"back") && v.parts.filter(p=>(!p.deep||p.site===pulseMark.site)&&partShowsMark(p,pulseMark,true)).map(p=><path key={"pulse-"+p.id} d={p.d} fill="none" stroke={markColors.limit} strokeWidth={emphasizeMarks?8:5} opacity={0} pointerEvents="none" data-pulse-mark/>)}
              {marks?.length ? (
                <>
                  <defs>
                    {(["limit", "general", "reported"] as const).map((t) => (
                      <pattern key={t} id={`${hatchId}-${t}`} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                        {t === "reported" ? <circle cx="4" cy="4" r="1.1" fill={markColors[t]} opacity="0.7" /> : <line x1="0" y1="0" x2="0" y2="8" stroke={markColors[t]} strokeWidth="2.4" opacity="0.85" />}
                      </pattern>
                    ))}
                  </defs>
                  {(["reported", "general", "limit"] as const).flatMap((t) =>
                    v.parts
                      .filter((p) => (!p.deep || marks.some((m) => m.site === p.site)) && marks.some((m) => m.tone === t && partShowsMark(p, m, true)))
                      .map((p) => (
                        <g key={`${t}-${p.id}`} pointerEvents="none">
                          {emphasizeMarks&&<path d={p.d} fill={markColors[t]} opacity={t==="reported"?0.18:0.35}/>}
                          <path d={p.d} fill={`url(#${hatchId}-${t})`} stroke={markColors[t]} strokeWidth={emphasizeMarks?(t==="reported"?3:4):1.8} strokeDasharray={t === "reported" ? "3 2.5" : undefined} data-body-mark={t}/>
                        </g>
                      )),
                  )}
                </>
              ) : null}
            </svg>
            <figcaption className="text-center text-[11px] text-muted-foreground">
              {k === "front" ? "Front" : "Back"}
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}

// ── detail & list ──────────────────────────────────────────────────────

function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[12px] text-muted-foreground">{label}</div>
      <div className="text-[20px] font-semibold leading-tight tabular-nums text-foreground">{value}</div>
      {sub && <div className="text-[11px] leading-snug text-muted-foreground">{sub}</div>}
    </div>
  );
}

function MuscleDetail({
  row,
  mode,
  credit,
  enough,
  onClear,
  onExercise,
  bare = false,
}: {
  row: MuscleReadRow | undefined;
  mode: MuscleMode;
  coached: boolean;
  credit: SupportCredit;
  enough: boolean;
  onClear: () => void;
  onExercise?: (name: string) => void;
  bare?: boolean;
}) {
  if (!row)
    return (
      <div
        className="rounded-2xl bg-muted/40 p-4 text-[13px] text-muted-foreground"
        data-muscle-detail-empty
      >
        {enough || mode === "distribution"
          ? "Tap a muscle to see its sets. Drag to turn the body."
          : "There isn't enough training in this period to tell yet. Pick a longer period above."}
      </div>
    );
  const p = row.period;
  const status =
    mode === "change"
      ? !row.period.before ? "No comparable prior period" : row.period.total > row.period.before.total ? "More training" : row.period.total < row.period.before.total ? "Less training" : "Similar training"
      : mode === "fit"
      ? (row.targetSets != null ? row.fit.words : `${FIT_WORD[row.fit.status]} · relative training balance`)
      : mode === "development"
        ? DEV_WORD[row.dev.status]
        : p.total>0?"Logged training in this period":"No working sets logged in this period";
  const change = periodChangeWords(p, p.before ? shortRange(p.before.start, p.before.end) : undefined);
  const supportingSub =
    p.supporting === 0
      ? "none"
      : credit === 0
        ? "not counted"
        : credit === 1
          ? "counted in full"
          : `counted as ${fmtSets(p.supporting * credit)}`;
  return (
    <div
      className={cn("text-[13px]", bare ? "px-5 pt-4" : "rounded-2xl bg-muted/40 p-4")}
      data-muscle-detail={row.muscle}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[18px] font-semibold text-foreground">{row.muscle}</div>
          <div className="text-[13px] text-muted-foreground">{status}</div>
        </div>
        <button
          type="button"
          onClick={onClear}
          aria-label="Close"
          className="-mr-2 -mt-1 inline-flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground hover:bg-muted/60 hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-3" data-muscle-stats>
        <Stat label="Credited sets" value={fmtSets(p.total)} sub={row.perWeek > 0 ? `about ${fmtSets(row.perWeek)} a week` : undefined} />
        <Stat label="Direct sets" value={p.direct} sub="Primary muscle work" />
        <Stat label="Supporting sets" value={p.supporting} sub={supportingSub} />
        <Stat label="Days trained" value={p.days} />
        {mode!=="change"?<Stat label="Average RPE" value={row.averageRpe ?? "—"} sub={row.averageRpe==null?"No rated sets":"rated sets · RPE"}/>:<Stat
          label="Change"
          value={
            p.changePct != null ? (
              <span className={p.changePct >= 5 ? "text-success" : undefined}>
                {p.changePct > 0 ? "+" : p.changePct < 0 ? "−" : ""}
                {Math.abs(p.changePct)}%
              </span>
            ) : p.before && p.before.total <= 0 && p.total > 0 ? (
              "New"
            ) : (
              "—"
            )
          }
          sub={p.before ? "vs comparison period" : "nothing earlier to compare"}
        /> }
      </div>
      {change && <p className="mt-3 text-[13px] text-foreground/85" data-muscle-change>{change}</p>}
      {mode==="fit"&&row.targetSets==null&&<p className="mt-2 text-xs text-muted-foreground">No elapsed plan available. This is relative training balance, not adherence.</p>}
      {row.targetSets!=null && mode!=="change" && <div className="mt-3 border-t border-border pt-2 text-xs"><div className="flex items-baseline justify-between gap-2"><span className="font-medium">Elapsed plan adherence</span><strong className="text-base tabular-nums">{row.targetSets>0?Math.round(p.total/row.targetSets*100)+"%":p.total>0?"Unplanned":"No target"}</strong></div><div className="mt-1 flex justify-between text-muted-foreground"><span>{fmtSets(p.total)} completed / {fmtSets(row.targetSets)} planned credited sets</span></div>{row.targetSets>0&&<div className="mt-1.5 h-1.5 rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{width:Math.min(100,p.total/row.targetSets*100)+"%"}}/></div>}</div>}
      {mode!=="change"&&row.dev.evidence.length>0&&<details className="mt-2 border-t border-border text-xs"><summary className="min-h-11 cursor-pointer pt-2 font-medium">Exercise performance evidence</summary>
        <div className="space-y-1 pb-2 text-muted-foreground">{row.dev.evidence.slice(0,3).map(e=><p key={e}>{e}</p>)}</div>
      </details>}
      {row.exercises.length > 0 && (
        <div className="mt-3">
          <div className="text-[12px] font-medium text-muted-foreground">Exercises that trained it</div>
          <ul className="mt-1 space-y-1">
            {row.exercises.map((e) => (
              <li key={e.name}>
                <button type="button" disabled={!onExercise} onClick={() => onExercise?.(e.name)} className="flex min-h-10 w-full items-center justify-between gap-2 text-left">
                  <span className="min-w-0 text-foreground">{e.name}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">{e.sets} set{e.sets === 1 ? "" : "s"}{e.direct ? "" : " · supporting"}{onExercise ? " ›" : ""}</span>
                </button>
                <div className="h-1 rounded-full bg-muted"><div className="h-1 rounded-full bg-foreground/40" style={{ width: `${100 * e.sets / Math.max(1, ...row.exercises.map((x) => x.sets))}%` }} /></div>
              </li>
            ))}
          </ul>
        </div>
      )}

    </div>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function shortRange(a: string, b: string): string {
  const d = (s: string) => `${MONTHS[Number(s.slice(5, 7)) - 1]} ${Number(s.slice(8, 10))}`;
  return a.slice(0, 7) === b.slice(0, 7) ? `${d(a)} – ${Number(b.slice(8, 10))}` : `${d(a)} – ${d(b)}`;
}

function MuscleList({
  read,
  mode,
  dark,
  picked,
  onPick,
  coached,
  credit,
  onExercise,
}: {
  read: MuscleRead;
  mode: MuscleMode;
  dark: boolean;
  picked: FineMuscle | null;
  onPick: (m: FineMuscle | null) => void;
  coached: boolean;
  credit: SupportCredit;
  onExercise?: (name: string) => void;
}) {
  const order: Record<string, number> = {
    gap: 0,
    look: 1,
    more: 2,
    opportunity: 0,
    strength: 1,
    supported: 3,
    steady: 3,
    unknown: 4,
  };
  const rows = [...read.rows].sort((a, b) =>
    mode === "distribution"
      ? b.period.total - a.period.total
      : mode === "fit"
        ? order[a.fit.status] - order[b.fit.status] || b.perWeek - a.perWeek
        : order[a.dev.status] - order[b.dev.status] || b.perWeek - a.perWeek,
  );
  const max = Math.max(1, ...rows.map((r) => r.period.total));
  const pickedRow = picked ? read.rows.find((r) => r.muscle === picked) : undefined;
  return (
    <div className="mt-2" data-muscle-list>
      <ul className="space-y-1">
        {rows.map((r) => {
          const c = muscleColor(r, mode, dark) ?? "var(--muted-foreground)";
          return (
            <li key={r.muscle}>
              <button
                type="button"
                onClick={() => onPick(picked === r.muscle ? null : r.muscle)}
                aria-pressed={picked === r.muscle}
                aria-expanded={picked === r.muscle}
                className={cn(
                  "flex min-h-11 w-full items-center gap-3 rounded-lg px-1.5 text-left transition hover:bg-muted/40",
                  picked === r.muscle && "bg-muted/60",
                )}
              >
                <span className="w-24 shrink-0 truncate text-[14px] text-foreground">
                  {r.muscle}
                </span>
                <span className="relative h-2.5 flex-1 rounded-full bg-muted/60">
                  <span
                    className="absolute inset-y-0 left-0 rounded-full"
                    style={{
                      width: `${(r.period.total / max) * 100}%`,
                      background: c,
                      minWidth: r.period.total > 0 ? 4 : 0,
                    }}
                  />
                </span>
                <span className="w-24 shrink-0 text-right text-[13px] tabular-nums text-muted-foreground">
                  {mode === "distribution"
                    ? `${fmtSets(r.period.total)} set${r.period.total === 1 ? "" : "s"}`
                    : mode === "change"
                      ? r.period.before ? `${r.period.total - r.period.before.total > 0 ? "+" : ""}${fmtSets(r.period.total - r.period.before.total)} sets` : "No data"
                      : mode === "fit"
                      ? FIT_SHORT[r.fit.status]
                      : r.dev.status === "unknown" || r.dev.status === "steady"
                        ? `${fmtSets(r.period.total)} sets`
                        : DEV_SHORT[r.dev.status]}
                </span>
              </button>
              {picked === r.muscle && pickedRow && (
                <div className="mb-2 mt-1">
                  <MuscleDetail
                    row={pickedRow}
                    mode={mode}
                    coached={coached}
                    credit={credit}
                    enough={read.enoughData}
                    onExercise={onExercise}
                    onClear={() => onPick(null)}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

