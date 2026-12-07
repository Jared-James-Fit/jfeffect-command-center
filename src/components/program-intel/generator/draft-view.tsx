/**
 * The run on screen: its stages while it works, and the finished draft:
 * the quality scorecard (plain statuses with reasons, never a score), the
 * strategy and decisions it was built from, and the whole program week by
 * week with every prescription. Preview & edit opens the program editor;
 * nothing reaches the client until Assign.
 */
import { useMemo, useState } from "react";
import { draftBlockDates } from "@/lib/program-intel/next-program";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, CalendarCheck, FileSearch, Loader2, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { AssignmentTrainingCalendar } from "@/components/schedule/AssignmentTrainingCalendar";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { BuiltProgram, Strategy } from "@/lib/program-intel/generator-schemas";
import { fmtRx, rxForWeek, savedProgramBlocks } from "@/lib/program-intel/program-view";
import { withoutFixedLoads } from "@/lib/program-intel/loading";
import { BRAIN_LABEL, type IntelRecords } from "@/lib/program-intel/types";
import { addDays, assignChecks, mondayOnOrAfter, weekOf } from "@/lib/program-intel/horizon";
import type { IntelJob } from "../use-program-intel";
import { SectionTitle, StatusIcon } from "./overview";
import { DecisionCard, StrategySummary } from "./strategy-view";
import { RunProgressBar, stepLine, useRunEta } from "./run-progress";
import { stoppedWords } from "@/lib/program-intel/run-eta";
import { isGeneratedLabel } from "@/lib/program-intel/program-name";

export function PipelineProgress({ job, onRetry, onDiscard, busy }: { job: IntelJob; onRetry: () => void; onDiscard: () => void; busy: boolean }) {
  const stages = job.progress?.stages ?? [];
  const failed = job.status === "error";
  const eta = useRunEta(job);
  const live = eta ? stepLine(eta) : null;
  return (
    <Card className="space-y-2.5 p-3.5" data-testid="gen-progress" data-status={job.status}>
      <SectionTitle hint={failed ? "stopped" : "keeps going if you leave"}>{job.kind === "strategy" ? "Writing the strategy" : "Building the program"}</SectionTitle>
      {eta ? <RunProgressBar eta={eta} /> : null}
      <ol className="space-y-1.5">
        {(stages.length ? stages : [{ key: "context", label: "Starting…", status: "running" as const }]).map((s) => {
          const running = s.status === "running" && !failed;
          // the reason is said once, in the box below; the step only says it stopped here
          const stoppedHere = failed && s.status === "error" && !!job.error && job.error.slice(0, 200) === s.detail;
          const detail = running && live ? live : stoppedHere ? "Stopped here" : s.detail;
          return (
            <li key={s.key} className="flex items-start gap-2 text-[12px]">
              {running ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" /> : <StatusIcon status={s.status === "skipped" ? "skipped" : s.status} />}
              <span className="min-w-0">
                <span className={cn("font-semibold", s.status === "pending" && "text-muted-foreground")}>{s.label}</span>
                {detail ? <span className={cn("block text-[11px] text-muted-foreground", running && eta?.slow && "text-amber-700 dark:text-amber-300")} data-testid={running ? "gen-step-live" : undefined}>{detail}</span> : null}
              </span>
            </li>
          );
        })}
      </ol>
      {failed && (() => {
        const why = stoppedWords(job.error);
        return (
        <div className="space-y-2 rounded-xl bg-destructive/10 p-2.5 text-[12px]" data-testid="gen-stopped">
          <div className="font-semibold text-destructive">{why.headline}</div>
          <div className="text-[12px] text-muted-foreground">Try again picks up at the step that stopped; nothing finished is redone.</div>
          {why.detail ? (
            <details className="text-[11px] text-muted-foreground">
              <summary className="cursor-pointer select-none">Details</summary>
              <div className="mt-1 break-words font-mono">{why.detail}</div>
            </details>
          ) : null}
          <div className="flex gap-1.5">
            <Button size="sm" variant="outline" disabled={busy} onClick={onRetry}><RotateCcw className="mr-1.5 h-4 w-4" /> Try again</Button>
            <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={onDiscard}><Trash2 className="mr-1.5 h-4 w-4" /> Discard</Button>
          </div>
        </div>
        );
      })()}
    </Card>
  );
}

const OVERALL: Record<string, [string, string]> = {
  passed: ["Passed", "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"],
  review: ["Needs review", "bg-amber-500/15 text-amber-800 dark:text-amber-200"],
  failed: ["Failed validation", "bg-destructive/12 text-destructive"],
};
const ROW_LABEL: Record<string, string> = { passed: "Passed", review: "Needs review", failed: "Failed", skipped: "Not checked" };

export function Scorecard({ audit, restrictionReview = false }: { audit: any; restrictionReview?: boolean }) {
  if (!audit?.scorecard) return null;
  const rows = audit.scorecard as Array<{ criterion: string; label: string; status: string; reasons: string[] }>;
  const counts = (s: string) => rows.filter((r) => r.status === s).length;
  // nothing to review, only checks that couldn't run (a first program's history, unknown equipment): said as such, not as a warning
  const partly = audit.overall === "review" && !counts("review") && !counts("failed");
  const [label, cls] = restrictionReview ? ["Restriction review required", "bg-amber-500/15 text-amber-800 dark:text-amber-200"] : partly ? ["Partly checked", "bg-secondary text-foreground"] : OVERALL[audit.overall] ?? OVERALL.review;
  return (
    <div className="space-y-1.5" data-testid="gen-scorecard">
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn("rounded-full px-2.5 py-1 text-[12px] font-semibold", cls)} data-testid="gen-overall">{label}</span>
        <span className="text-[11px] text-muted-foreground">{counts("passed")} passed · {counts("review")} to review · {counts("failed")} failed · {counts("skipped")} not checked</span>
      </div>
      <details className="rounded-xl border border-border/60" data-audit-details><summary className="cursor-pointer p-3 text-sm font-medium">{counts("failed") ? "Review failed checks" : "Quality check details"}</summary>
      <ul className="divide-y divide-border/50 border-t border-border/60">
        {rows.map((r) => (
          <li key={r.criterion}>
            <details className="px-2.5 py-1.5" open={r.status === "failed"}>
              <summary className={cn("flex cursor-pointer select-none items-center gap-2 text-[12px]", !r.reasons.length && "cursor-default")}>
                <StatusIcon status={r.status} />
                <span className="flex-1 font-semibold">{r.label}</span>
                <span className="text-[11px] text-muted-foreground">{ROW_LABEL[r.status]}</span>
              </summary>
              {r.reasons.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-8 text-[11px] text-muted-foreground">{r.reasons.map((x, i) => <li key={i}>{x}</li>)}</ul>}
            </details>
          </li>
        ))}
      </ul></details>
      {audit.overall !== "passed" && <p className="text-[11px] text-muted-foreground">Not called fully validated: {restrictionReview ? "the internal engine cannot interpret free-text restrictions; review every prescription before assignment" : audit.overall === "failed" ? "a check needs correction before scheduling" : partly ? "some checks couldn't run automatically" : "some checks need your eye or couldn't run automatically"}. Each reason says where.</p>}
    </div>
  );
}

export function ProgramWeeks({ program, sessions, unmatched }: { program: BuiltProgram; sessions?: Array<{ block: number; week: number; day: number; minutes: number }>; unmatched: string[] }) {
  const [bi, setBi] = useState(0);
  const [week, setWeek] = useState(1);
  const block = program.blocks[bi];
  if (!block) return null;
  const miss = new Set(unmatched.map((u) => u.toLowerCase()));
  return (
    <div className="space-y-2" data-testid="gen-program-weeks">
      {program.blocks.length > 1 && (
        <div className="flex gap-1 overflow-x-auto [scrollbar-width:none]">
          {program.blocks.map((b, i) => (
            <button key={i} type="button" onClick={() => { setBi(i); setWeek(1); }} className={cn("h-8 shrink-0 rounded-full px-3 text-[11px] font-bold", i === bi ? "bg-foreground text-background" : "bg-secondary text-muted-foreground")}>
              {i + 1}. {b.name}
            </button>
          ))}
        </div>
      )}
      <div className="text-[12px]">
        <b>{block.name}</b> · {block.weeks} weeks{block.objective ? <span className="text-muted-foreground"> · {block.objective}</span> : null}
        {block.deload_rule ? <div className="text-[11px] text-muted-foreground">Deload: {block.deload_rule}</div> : null}
        {(block.progression_rules ?? []).length > 0 && <div className="text-[11px] text-muted-foreground">Progression: {block.progression_rules.join(" · ")}</div>}
      </div>
      <div className="flex gap-1 overflow-x-auto [scrollbar-width:none]" role="tablist" aria-label="Week">
        {Array.from({ length: block.weeks }, (_, i) => i + 1).map((w) => {
          const phase = block.week_phases?.find((p) => p.week === w)?.phase;
          return (
            <button key={w} type="button" role="tab" aria-selected={w === week} onClick={() => setWeek(w)} className={cn("h-9 shrink-0 rounded-xl px-3 text-[11px] font-bold leading-tight", w === week ? "bg-primary text-primary-foreground" : "bg-secondary text-muted-foreground")} data-testid={`gen-week-${w}`}>
              W{w}{phase ? <span className="block text-[9px] font-semibold opacity-80">{phase}</span> : null}
            </button>
          );
        })}
      </div>
      <div className="space-y-2">
        {block.days.map((d, di) => {
          const est = sessions?.find((s) => s.block === bi && s.week === week && s.day === di)?.minutes;
          return (
            <details key={`${bi}-${week}-${di}`} className="rounded-xl bg-secondary/40 p-2.5" data-testid="gen-day">
              <summary className="cursor-pointer text-[13px] font-semibold"><span>{/^day\s*\d+\b/i.test(d.title) ? d.title : `Day ${di + 1} — ${d.title}`}</span> <span className="text-xs font-normal text-muted-foreground">· {d.exercises.length} exercises</span>
              <span className="float-right text-xs font-normal text-muted-foreground">
                {est ? `~${est} min` : null}</span></summary>
              {d.focus ? <div className="text-[11px] text-muted-foreground">{d.focus}</div> : null}
              <ol className="mt-1.5 space-y-1.5">
                {d.exercises.map((e, ei) => {
                  const rx = rxForWeek(e, week);
                  const notInLib = !e.exercise_id && miss.has(e.exercise_name.trim().toLowerCase());
                  return (
                    <li key={ei} className="rounded-lg bg-background p-2 text-[12px]">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className={cn("font-bold", notInLib && "text-amber-600")}>{e.superset ? `${e.superset} ` : ""}{e.exercise_name}</span>
                          {notInLib ? <span className="ml-1 text-[10px] font-bold text-amber-600">not in library</span> : null}
                          <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{[e.role, e.station].filter(Boolean).join(" · ")}</div>
                        </div>
                        <div className="shrink-0 text-right font-bold tabular-nums">{fmtRx(rx)}</div>
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        {[e.rest_seconds != null ? `rest ${Math.floor(e.rest_seconds / 60)}:${String(e.rest_seconds % 60).padStart(2, "0")}` : null, e.tempo ? `tempo ${e.tempo}` : null].filter(Boolean).join(" · ")}
                        {withoutFixedLoads(rx.notes) ? <div>{withoutFixedLoads(rx.notes)}</div> : null}
                        {withoutFixedLoads(e.progression) ? <div>Progress: {withoutFixedLoads(e.progression)}</div> : null}
                        {e.substitutions?.length ? <div>Swap: {e.substitutions.map((s) => s.exercise_name).join(" or ")}</div> : null}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </details>
          );
        })}
      </div>
    </div>
  );
}

function savedPrescription(r:{sets:number|null;reps_text:string|null;rpe:string|null;rir:string|null;percentage?:number|null;duration_seconds?:number|null;load_kg?:number|null;load_lb?:number|null;load_unit?:string|null}) {
  const reps=r.duration_seconds!=null ? Math.round(r.duration_seconds/60*10)/10+" min" : r.reps_text;
  const work=[r.sets!=null?r.sets+" ×":null,reps].filter(Boolean).join(" ");
  const load=r.load_unit==="lb"&&r.load_lb!=null?r.load_lb+" lb":r.load_kg!=null?r.load_kg+" kg":r.load_lb!=null?r.load_lb+" lb":null;
  return [work,r.rpe?"@"+r.rpe+" RPE":r.rir?r.rir+" RIR":null,r.percentage!=null?r.percentage+"%":null,load].filter(Boolean).join(" · ")||"—";
}
function SavedProgramWeeks({records,blockIds}:{records:IntelRecords;blockIds:string[]}) {
  const blocks=useMemo(()=>savedProgramBlocks(records,blockIds),[records,blockIds]);
  const [blockId,setBlockId]=useState<string|null>(null);
  const [weekId,setWeekId]=useState<string|null>(null);
  const block=blocks.find(b=>b.id===blockId)??blocks[0];
  const week=block?.weeksSaved.find(w=>w.id===weekId)??block?.weeksSaved[0];
  if(!block) return <p className="text-xs text-muted-foreground">Saved blocks are unavailable. Open the program to check its current state.</p>;
  return <div className="space-y-2" data-testid="gen-saved-program-weeks">
    {blocks.length>1&&<div className="flex gap-1 overflow-x-auto">{blocks.map((b,i)=><button key={b.id} type="button" onClick={()=>{setBlockId(b.id);setWeekId(null);}} className={cn("h-8 shrink-0 rounded-full px-3 text-[11px] font-bold",b.id===block.id?"bg-foreground text-background":"bg-secondary text-muted-foreground")}>{i+1}. {b.name??"Block"}</button>)}</div>}
    <div className="flex items-center justify-between gap-2 text-xs"><span><b>{block.name??"Block"}</b> · {block.weeksSaved.length} weeks</span><Link className="shrink-0 text-primary underline-offset-2 hover:underline" to="/admin/blocks/$blockId" params={{blockId:block.id}}>Open block</Link></div>
    <div className="flex gap-1 overflow-x-auto" role="tablist" aria-label="Saved week">{block.weeksSaved.map(w=><button key={w.id} type="button" role="tab" aria-selected={w.id===week?.id} onClick={()=>setWeekId(w.id)} className={cn("h-9 shrink-0 rounded-xl px-3 text-[11px] font-bold",w.id===week?.id?"bg-primary text-primary-foreground":"bg-secondary text-muted-foreground")}>W{w.week_index}{w.phase&&<span className="block text-[9px]">{w.phase}</span>}</button>)}</div>
    {week?.daysSaved.map(d=><div key={d.id} className="rounded-xl bg-secondary/40 p-2.5">
      <div className="flex justify-between gap-2 text-[13px] font-bold"><span>Day {d.day_index}: {d.title??"Workout"}</span>{d.completed&&<span className="text-xs font-medium text-success">Completed</span>}</div>
      {d.focus&&<p className="text-[11px] text-muted-foreground">{d.focus}</p>}
      <ol className="mt-1.5 space-y-1.5">{d.rowsSaved.map(r=><li key={r.id} className="rounded-lg bg-background p-2 text-xs">
        <div className="flex justify-between gap-2"><span className="font-bold">{r.name}</span><span className="text-right font-bold tabular-nums">{savedPrescription(r)}</span></div>
        {r.setBlocks.map(b=><div key={b.id} className="text-[11px] text-muted-foreground">{b.label||b.block_type||"Set block"}: {savedPrescription(b)}</div>)}
        <div className="text-[11px] text-muted-foreground">{[r.rest_seconds!=null?"rest "+Math.floor(r.rest_seconds/60)+":"+String(r.rest_seconds%60).padStart(2,"0"):null,r.tempo?"tempo "+r.tempo:null,r.purpose_label].filter(Boolean).join(" · ")}</div>
        {r.notes&&<div className="text-[11px] text-muted-foreground">{r.notes}</div>}
      </li>)}</ol>
    </div>)}
  </div>;
}

export function DraftView({
  job,
  today,
  busy,
  onAssign,
  onDiscard,
  onInspect,
  onRename,
  onImproveDraft,
  records,
  plan,
}: {
  job: IntelJob;
  today: string;
  busy: boolean;
  onAssign: (startDate: string, acknowledge: boolean, allowOverlap: boolean) => void;
  onDiscard: () => void;
  /** Rename the program (its draft and, once assigned, what the athlete reads); resolves true when saved. */
  onRename?: (name: string) => Promise<boolean>;
  onImproveDraft?: (blockId:string,title:string)=>void;
  records?: IntelRecords;
  /** The run's inspector: the admin's only (undefined hides it and the model name). */
  onInspect?: () => void;
  /** Where the next program goes: its planned start, when the current one ends, and the deadline on file. */
  plan?: { start: string; currentEnd: string | null; deadline: { name: string; date: string } | null };
}) {
  const program: BuiltProgram | null = job.result?.program ?? null;
  const strategy: Strategy | null = job.result?.strategy ?? null;
  const blockIds: string[] = job.result?.blockIds ?? [];
  const unmatched: string[] = job.result?.unmatched ?? [];
  const audit = job.result?.audit ?? null;
  // the start it was written for (after the program running now), else the planned one, else next Monday
  const written: string | null = job.result?.setup?.startDate ?? null;
  const fallbackStart = plan?.start ?? mondayOnOrAfter(addDays(today, 1));
  const [pickedStart, setPickedStart] = useState<string | null>(null);
  const explicitStart = Array.isArray(job.options?.edited) && job.options.edited.includes("startDate");
  const start = pickedStart ?? (explicitStart && written && written >= today ? written : fallbackStart);
  const setStart = setPickedStart;
  const [confirming, setConfirming] = useState(false);
  const [ack, setAck] = useState(false);
  const [overlapOk, setOverlapOk] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  if (!program) return null;
  const generic = isGeneratedLabel(program.program_name);
  const saveName = async () => {
    if (!onRename || naming == null) return;
    const next = naming.trim();
    if (!next || next === program.program_name) return setNaming(null);
    if (await onRename(next)) setNaming(null);
  };
  const editedDraft=job.result?.draftEdited===true;
  const failed = audit?.overall === "failed" || editedDraft;
  const weeks = program.blocks.reduce((n, b) => n + b.weeks, 0);
  const deadline = plan?.deadline ?? null;
  const endsAtDeadline = !!deadline && job.result?.setup?.durationMode === "goal" && weekOf(written ?? start, deadline.date) === (job.result?.setup?.weeks ?? weeks);
  const checks = assignChecks({ start, weeks, currentEnd: plan?.currentEnd ?? null, deadline, endsAtDeadline });
  const overlap = checks.some((c) => c.id === "overlap");
  const timeline = start ? draftBlockDates(start, program.blocks.map(b=>b.weeks)) : [];
  const formatDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-CA", {month:"short",day:"numeric",timeZone:"UTC"});
  return (
    <Card className="space-y-3 p-3.5" data-testid="gen-draft" data-status={job.status}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[12px] font-medium text-muted-foreground">{job.status === "assigned" ? "Assigned" : job.status === "discarded" ? "Discarded draft" : "Draft · hidden from the client"}</div>
          {naming != null ? (
            <form className="mt-1 flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); void saveName(); }} data-testid="gen-rename">
              <Input autoFocus value={naming} maxLength={60} onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setNaming(null); }} aria-label="Program name" placeholder="Westerns Prep" className="h-9 min-w-0 flex-1 text-[15px]" />
              <Button type="submit" size="sm" className="h-9" disabled={busy || !naming.trim()}>Save</Button>
              <Button type="button" size="sm" variant="ghost" className="h-9" onClick={() => setNaming(null)}>Cancel</Button>
            </form>
          ) : (
            <div className="flex min-w-0 items-center gap-1">
              <div className={cn("min-w-0 text-base font-bold leading-tight", generic && "text-muted-foreground")} data-testid="gen-program-name">{program.program_name}</div>
              {onRename && job.status !== "discarded" && (
                <Button type="button" size="icon" variant="ghost" className="h-8 w-8 shrink-0" aria-label="Rename program" onClick={() => setNaming(generic ? "" : program.program_name)} data-testid="gen-rename-open">
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          )}
          {generic && naming == null && onRename && job.status !== "discarded" ? (
            <div className="text-[11px] text-muted-foreground">No name yet. Name it so {job.status === "assigned" ? "the athlete sees" : "the athlete will see"} what it's for.</div>
          ) : null}
          <div className="text-[11px] text-muted-foreground">{BRAIN_LABEL[job.brain]} · {job.created_at.slice(0, 10)}{onInspect && job.model ? ` · ${job.model}` : ""}{job.result?.engine === "history" ? (job.result?.firstProgram ? " · internal first-program draft" : job.result?.adaptedProgram ? " · internal adapted draft" : " · internal history-based continuation") : job.result?.strategySource === "coach" ? " · from your approved strategy" : " · recommended strategy auto-accepted"}</div>
        </div>
        {onInspect && <Button size="sm" variant="ghost" className="h-8 shrink-0 px-2 text-[11px]" onClick={onInspect} data-testid="gen-inspect"><FileSearch className="mr-1 h-3.5 w-3.5" /> Context</Button>}
      </div>
      <div className="grid grid-cols-3 gap-2 rounded-xl bg-secondary/40 p-3 text-center" data-draft-summary><div><b className="block text-lg">{weeks}</b><span className="text-xs text-muted-foreground">Weeks</span></div><div><b className="block text-lg">{program.blocks.length}</b><span className="text-xs text-muted-foreground">Blocks</span></div><div><b className="block text-lg">{program.blocks[0]?.days.length ?? 0}</b><span className="text-xs text-muted-foreground">Days/week</span></div></div>
      {job.status === "ready" && <div className="space-y-2 rounded-xl border border-border p-3" data-draft-timeline><div className="flex items-center justify-between gap-2"><b className="text-sm">Automatic schedule</b><span className="text-xs text-muted-foreground">{timeline.length ? `${formatDate(timeline[0].start)} – ${formatDate(timeline[timeline.length-1].end)}` : "Choose start"}</span></div>{timeline.map((d,i)=><div key={i} className="flex items-center justify-between gap-2 text-xs"><span>Block {i+1} · {program.blocks[i].weeks}w</span><span className="text-muted-foreground">{formatDate(d.start)} – {formatDate(d.end)}</span></div>)}<p className="text-xs text-muted-foreground">All blocks follow one another. Review once, schedule the entire program.</p></div>}
      {job.status !== "assigned" && audit && !editedDraft && <Scorecard audit={audit} restrictionReview={job.result?.restrictionReview === true} />}
      {job.status !== "assigned" && editedDraft && <p className="rounded-lg border border-amber-500/40 p-3 text-xs text-muted-foreground">This program was edited after generation. The original scorecard and week-by-week snapshot are no longer current. Open the saved blocks to review the revised prescriptions before assigning.</p>}
      {job.status !== "assigned" && !editedDraft && unmatched.length > 0 && (
        <div className="flex gap-1.5 rounded-xl bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span><b>{unmatched.length} not in your library:</b> {unmatched.join(", ")}. In the draft by name only; pick the library exercise in the editor. No exercise was created.</span>
        </div>
      )}
      {strategy && job.status !== "assigned" && (
        <details className="rounded-xl bg-secondary/30 p-2.5">
          <summary className="cursor-pointer select-none text-[13px] font-bold">Strategy and decisions ({strategy.decisions.length})</summary>
          <div className="mt-2 space-y-3">
            <StrategySummary strategy={strategy} compact />
            <div className="space-y-2">{strategy.decisions.map((d, i) => <DecisionCard key={i} d={d} />)}</div>
            <p className="text-[11px] text-muted-foreground">{job.result?.engine === "history" ? "Review these rule-based decisions and your coaching instructions before assigning. The draft uses internal records only." : "Each decision also waits in the athlete's memory as a proposed hypothesis: approve the ones you agree with so the next review can check what came of them."}</p>
          </div>
        </details>
      )}
      {job.status === "assigned" ? <div className="space-y-2"><SectionTitle hint="current saved prescriptions">Assigned program</SectionTitle>{records ? <SavedProgramWeeks records={records} blockIds={blockIds} /> : <p className="text-xs text-muted-foreground">Open the saved program for the latest prescriptions.</p>}</div> : !editedDraft && <details className="rounded-xl border border-border p-3" data-draft-preview><summary className="cursor-pointer text-sm font-semibold">Preview workouts · all blocks</summary><div className="mt-3"><ProgramWeeks program={program} sessions={audit?.sessions} unmatched={unmatched} /></div></details>}
      {job.status === "ready" && (
        <div className="space-y-2 border-t border-border/60 pt-3">
          {onImproveDraft && blockIds[0] && <Button type="button" variant="outline" className="min-h-11 w-full" disabled={busy} onClick={()=>onImproveDraft(blockIds[0],program.program_name)} data-testid="gen-improve-draft"><Pencil className="mr-1.5 h-4 w-4"/> Improve this draft</Button>}
          <details className="rounded-xl border border-border p-3"><summary className="cursor-pointer text-sm font-medium">Edit individual blocks</summary><div className="mt-2 flex flex-wrap gap-1.5">
            {blockIds.map((id, i) => (
              <Button key={id} asChild size="sm" variant="outline" className="h-9">
                <Link to="/admin/blocks/$blockId" params={{ blockId: id }}><Pencil className="mr-1.5 h-3.5 w-3.5" /> Preview & edit{blockIds.length > 1 ? ` block ${i + 1}` : ""}</Link>
              </Button>
            ))}
          </div></details>
          {confirming ? (
            <div className="space-y-2 rounded-xl bg-secondary/50 p-2.5">
              <Label className="text-xs">Start date</Label>
              <Input type="date" value={start} onChange={(e) => { setStart(e.target.value); setOverlapOk(false); }} className="h-11" />
              {records?.client.id && <AssignmentTrainingCalendar clientId={records.client.id} start={start} onStartChange={(date) => { setStart(date); setOverlapOk(false); }} blockIds={blockIds} programName={program.program_name} />}
              {checks.map((c) => (
                <div key={c.id} className="space-y-1 rounded-lg bg-amber-500/10 p-2 text-[12px] text-amber-900 dark:text-amber-100" data-testid={`gen-assign-${c.id}`}>
                  <p>{c.text}</p>
                  {c.suggest && c.suggest !== start && (
                    <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => setStart(c.suggest!)}>
                      Start {c.suggest}
                    </Button>
                  )}
                </div>
              ))}
              {overlap && (
                <label className="flex items-start gap-2 text-[12px]">
                  <input type="checkbox" className="mt-0.5" checked={overlapOk} onChange={(e) => setOverlapOk(e.target.checked)} />
                  <span>Start anyway: I'll end the current program myself.</span>
                </label>
              )}
              {failed && (
                <label className="flex items-start gap-2 text-[12px] text-destructive">
                  <input type="checkbox" className="mt-0.5" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                  <span>{editedDraft ? "I reviewed the edited blocks, their prescriptions, and all current restrictions. I confirm the revised draft is appropriate to assign." : job.result?.restrictionReview ? "I reviewed all current restrictions and every retained prescription, made any necessary changes in the editor, and confirmed this draft is appropriate to assign." : "This draft failed validation. I’ve reviewed the scorecard (and fixed it in the editor if needed) and want to assign it."}</span>
                </label>
              )}
              <p className="text-[11px] text-muted-foreground">Assigning makes it visible to the client and places the workouts on their training days. Earlier programs and logged workouts aren't touched.</p>
              <div className="flex gap-1.5">
                <Button size="sm" className="h-10 flex-1" disabled={busy || !start || (failed && !ack) || (overlap && !overlapOk)} onClick={() => onAssign(start, ack, overlap && overlapOk)} data-testid="gen-assign-confirm">
                  {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <CalendarCheck className="mr-1.5 h-4 w-4" />} Schedule all {program.blocks.length} blocks
                </Button>
                <Button size="sm" variant="ghost" className="h-10" onClick={() => setConfirming(false)}>Cancel</Button>
              </div>
            </div>
          ) : (
            <div className="flex gap-1.5">
              <Button size="sm" className="h-10 flex-1" onClick={() => setConfirming(true)} data-testid="gen-assign"><CalendarCheck className="mr-1.5 h-4 w-4" /> Review & schedule program</Button>
              <Button size="sm" variant="ghost" className="h-10 text-destructive" disabled={busy} onClick={onDiscard}><Trash2 className="mr-1.5 h-4 w-4" /> Discard</Button>
            </div>
          )}
        </div>
      )}
      {job.status === "assigned" && blockIds[0] && (
        <Button asChild size="sm" variant="outline" className="h-9"><Link to="/admin/blocks/$blockId" params={{ blockId: blockIds[0] }}>Open the program</Link></Button>
      )}
    </Card>
  );
}
