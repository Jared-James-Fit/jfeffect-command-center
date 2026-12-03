/**
 * The goal summary (Nov 26 2026, docs/GOAL_INTELLIGENCE.md): one compact card
 * placed where the coach already works (the client's Summary, Training, a
 * competition, a meeting), reading the one goal ledger. Each goal says, in
 * order: the client's target, Cleo's projection, the approved target,
 * feasibility and progress, time left and Cleo's recommended action, with the
 * reasoning (the six approaches, the pace, the source quote, the history) one
 * tap away. The coach approves, edits, dismisses or keeps the plan in place;
 * nothing here changes a program (a programming change is handed to the
 * Training tab's Cleo dock to show and apply), and the only message is the
 * client update, which waits in its review window with Preview, Edit, Hold,
 * Cancel and Send now.
 */
import { Fragment, useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Info, MessageSquare, Plus, Target } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { CompactWeightInput, draftKg, type WeightDraft } from "@/components/compact-weight-input";
import { dualRange, dualLoadText, inputKg, type DualWeight } from "@/lib/dual-weight";
import { WeightOther } from "@/components/dual-weight";
import { handOffToCleo } from "@/lib/cleo-handoff";
import { discussedKg, inferredUnitKey, reviewTarget, reviewedSourceUnit, validMeetIncrement, nearestMeetTarget, targetDifficulty, goalApproachOptions } from "@/lib/goal-intel/competition-review";
import {
  addGoalFn,
  decideGoalFn,
  decideGoalRecommendationFn,
  getClientGoalsFn,
  goalUpdateActionFn,
  setGoalUpdateSettingsFn,
} from "@/lib/goal-intel/goal-intel.functions";
import { changesSignature, type OutboxChange } from "@/lib/goal-intel/outbox";
import {
  APPROACHES,
  APPROACH_LABEL,
  KIND_WORD,
  fmtClientTarget,
  type ApproachKey,
  type GoalKind,
  type GoalRow,
  type Lift,
  type Unit,
} from "@/lib/goal-intel/types";

export const clientGoalsKey = (clientId: string) => ["client-goals", clientId] as const;

type View = Awaited<ReturnType<typeof getClientGoalsFn>>;

const CONF_WORD: Record<string, string> = { high: "High confidence", medium: "Medium confidence", low: "Low confidence" };

/** A feasibility score's tone: green supported, amber a stretch, red very high risk (never a chance). */
function scoreTone(score: number | null | undefined) {
  if (score == null) return "text-muted-foreground";
  if (score >= 70) return "text-emerald-700 dark:text-emerald-300";
  if (score >= 30) return "text-amber-700 dark:text-amber-300";
  return "text-destructive";
}

function goalWeight(kg: number | null | undefined, unit: Unit, hi: number | null = null, recorded?: Unit): DualWeight | null {
  return kg == null || !Number.isFinite(Number(kg)) ? null : dualRange(Number(kg), hi, unit, recorded);
}
function sourceKg(value: number | null, unit: Unit | null, fallback: number | null): number | null {
  return value != null && unit ? inputKg(Number(value), unit) : fallback;
}
function goalDisplayUnit(g: GoalRow, unit: Unit): Unit {
  return g.competition_id && (g.kind === "lift" || g.kind === "total" || g.kind === "bodyweight") ? "kg" : unit;
}
function WeightWords({ weight }: { weight: DualWeight | null }) {
  return weight ? <>{weight.primary} <WeightOther className="text-[10px]">({weight.secondary})</WeightOther></> : <>—</>;
}
const approvedWords = (g: GoalRow, unit: Unit) => goalWeight(sourceKg(g.approved_value, g.approved_unit, g.approved_kg), unit, null, g.approved_unit ?? undefined);


/** The top of the client's own range, in their unit, for "Approve 225 lb". */
const clientTop = (g: GoalRow) => (g.client_value != null && g.client_unit ? `${Number(g.client_value_max ?? g.client_value)} ${g.client_unit}` : null);

const ago = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("en-CA", { month: "short", day: "numeric" }) : "";

export function GoalSummary({
  clientId,
  competitionId,
  compact = false,
  hideWhenEmpty = false,
  onOpenTraining,
  className,
}: {
  clientId: string;
  /** only the goals at this competition (Competition Intelligence) */
  competitionId?: string | null;
  /** a slimmer card (Training, a competition, a meeting) */
  compact?: boolean;
  hideWhenEmpty?: boolean;
  /** where a programming recommendation goes (the Training tab's Cleo dock) */
  onOpenTraining?: () => void;
  className?: string;
}) {
  const read = useServerFn(getClientGoalsFn);
  const q = useQuery({ queryKey: clientGoalsKey(clientId), queryFn: () => read({ data: { clientId } }), staleTime: 60_000 });
  const [showClosed, setShowClosed] = useState(false);
  const [showAside, setShowAside] = useState(false);
  const [adding, setAdding] = useState(false);
  const view = q.data;
  const goals = useMemo(() => {
    const all = (view?.goals ?? []) as GoalRow[];
    return competitionId ? all.filter((g) => g.competition_id === competitionId) : all;
  }, [view, competitionId]);
  const open = goals.filter((g) => g.status === "proposed" || g.status === "active");
  // what needs the coach first: proposed, then an open recommendation, then the rest by date
  const ordered = [...open].sort((a, b) => rank(a) - rank(b) || String(a.deadline ?? "9999").localeCompare(String(b.deadline ?? "9999")));
  const closed = goals.filter((g) => g.status === "achieved" || g.status === "missed").slice(-5).reverse();
  const aside = goals.filter(g => g.status === "dismissed").sort((a,b) => b.updated_at.localeCompare(a.updated_at));
  const toReview = open.filter((g) => g.status === "proposed" || g.recommendation_status === "open").length;

  if (q.isPending) return compact ? null : <Card className={cn("h-24 animate-none bg-muted/40", className)} aria-busy />;
  if (q.isError) {
    return compact ? null : (
      <Card className={cn("p-4 text-sm text-muted-foreground", className)}>
        Goals couldn't load. <button className="underline" onClick={() => q.refetch()}>Try again</button>
      </Card>
    );
  }
  if (!view) return null;
  if (!open.length && !aside.length && !view.outbox && hideWhenEmpty) return null;
  const unit = view.unit as Unit;

  return (
    <Card className={cn("min-w-0 p-4", className)} data-goal-summary aria-label="Goals">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-base font-semibold">
          <Target className="h-4 w-4 text-muted-foreground" aria-hidden /> Goals
          {toReview > 0 && (
            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-200" data-goals-to-review>
              {toReview} to review
            </span>
          )}
        </h3>
        <Button variant="ghost" size="sm" className="h-9" onClick={() => setAdding(true)} aria-label="Add a goal">
          <Plus className="mr-1 h-4 w-4" /> Add
        </Button>
      </div>

      {!open.length && (
        <p className="mt-2 text-sm text-muted-foreground">
          No goals yet. They come from meetings, check-ins and their messages for you to approve, or add one.
        </p>
      )}

      <ul className="mt-2 divide-y divide-border">
        {groupCompetitionGoals(ordered).map((group) => group.length === 1 && !(group[0].competition_id && group[0].kind === "lift" && group[0].lift) ? (
          <GoalItem key={group[0].id} g={group[0]} view={view} unit={unit} compact={compact} onOpenTraining={onOpenTraining} />
        ) : (
          <CompetitionGoalGroup key={group.length === 1 ? group[0].id : group[0].competition_id} goals={group} view={view} unit={unit} onOpenTraining={onOpenTraining} />
        ))}
      </ul>

      {view.outbox && <OutboxRow key={view.outbox.id} view={view} />}

      {closed.length > 0 && (
        <div className="mt-2">
          <button className="flex min-h-9 items-center gap-1 text-xs text-muted-foreground" onClick={() => setShowClosed((v) => !v)}>
            {showClosed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />} Past goals ({closed.length})
          </button>
          {showClosed && (
            <ul className="space-y-1 text-xs">
              {closed.map((g) => (
                <li key={g.id} className="flex justify-between gap-2" data-goal-outcome={g.status}>
                  <span className="truncate">{g.title}</span>
                  <span className={g.status === "achieved" ? "text-emerald-700 dark:text-emerald-300" : "text-muted-foreground"}>
                    {g.status === "achieved" ? "Achieved" : "Missed"}
                    {g.outcome?.actualKg != null ? ` · ${dualLoadText(g.outcome.actualKg, goalDisplayUnit(g, unit))}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {aside.length > 0 && <div className="mt-2 border-t border-border pt-2">
        <button type="button" className="flex min-h-9 items-center gap-1 text-xs text-muted-foreground" aria-expanded={showAside} onClick={() => setShowAside(v => !v)}><ChevronDown className={cn("size-3.5", !showAside && "-rotate-90")} /> Set aside ({aside.length})</button>
        {showAside && <ul className="divide-y divide-border">{aside.map(g => <SetAsideGoal key={g.id} g={g} view={view} unit={unit} />)}</ul>}
      </div>}
      {adding && <AddGoalDialog view={view} competitionId={competitionId ?? null} onClose={() => setAdding(false)} />}
    </Card>
  );
}

function groupCompetitionGoals(goals: GoalRow[]): GoalRow[][] {
  const seen = new Set<string>();
  const result: GoalRow[][] = [];
  for (const g of goals) {
    if (seen.has(g.id)) continue;
    const group = g.competition_id && g.kind === "lift"
      ? goals.filter(x => x.kind === "lift" && x.competition_id === g.competition_id)
      : [g];
    // Keep ambiguous or duplicate lifts individual rather than implying a total.
    const unique = group.every(x => x.lift) && new Set(group.map(x => x.lift)).size === group.length;
    const rows = unique && group.length > 1
      ? [...group].sort((a, b) => ["squat", "bench", "deadlift"].indexOf(a.lift ?? "") - ["squat", "bench", "deadlift"].indexOf(b.lift ?? ""))
      : [g];
    rows.forEach(x => seen.add(x.id));
    result.push(rows);
  }
  return result;
}

const DIFFICULTY_TONE: Record<ApproachKey, string> = {
  easy: "text-emerald-700 dark:text-emerald-300",
  conservative: "text-teal-700 dark:text-teal-300",
  moderate: "text-sky-700 dark:text-sky-300",
  high: "text-amber-700 dark:text-amber-300",
  very_aggressive: "text-orange-700 dark:text-orange-300",
  extreme: "text-red-700 dark:text-red-300",
};
const DIFFICULTY_GUIDE: Record<ApproachKey, string> = {
  easy: "Most margin",
  conservative: "Extra margin",
  moderate: "Near forecast",
  high: "Upper forecast",
  very_aggressive: "Beyond forecast",
  extreme: "Major reach",
};
function DifficultyLabel({ band, label }: { band: ApproachKey | null; label: string }) {
  return <span className={cn("inline-flex items-center gap-1.5 font-medium", band ? DIFFICULTY_TONE[band] : "text-muted-foreground")}><span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />{label}</span>;
}

const COMPARISON_HELP = {
  Discussed: "What the athlete or coach recorded or discussed. It is a goal, not evidence that the lift is ready.",
  Projected: "Expected meet-day performance estimated from available training and competition evidence. Not a guarantee.",
  Target: "The working goal for review. It can be a Cleo suggestion, a rounded discussed target, a coach edit or an approved goal. It is not a confirmed platform attempt.",
} as const;
function ComparisonHelp({ label }: { label: keyof typeof COMPARISON_HELP }) {
  const [open, setOpen] = useState(false);
  return <span className="inline-flex items-center gap-0.5">
    {label}
    <TooltipProvider delayDuration={180}><Popover open={open} onOpenChange={setOpen}><Tooltip>
      <TooltipTrigger asChild><PopoverTrigger asChild><button type="button" aria-label={`What does ${label} mean?`} className="inline-flex size-8 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:@min-[680px]:size-6"><Info className="size-3.5" aria-hidden /></button></PopoverTrigger></TooltipTrigger>
      {!open && <TooltipContent className="max-w-[250px] whitespace-normal border bg-popover text-popover-foreground shadow-md">{COMPARISON_HELP[label]}</TooltipContent>}
      <PopoverContent className="w-64 max-w-[calc(100vw-2rem)] p-3 text-xs leading-relaxed">{COMPARISON_HELP[label]}</PopoverContent>
    </Tooltip></Popover></TooltipProvider>
  </span>;
}

function GoalComparisonValue({ label, weight, fallback, className }: { label: keyof typeof COMPARISON_HELP; weight: DualWeight | null; fallback?: string | null; className?: string }) {
  return <div className={cn("min-w-0 [overflow-wrap:anywhere]", className)}>
    <div className="text-[11px] text-muted-foreground md:@min-[680px]:hidden"><ComparisonHelp label={label} /></div>
    {weight ? <><div className="font-medium tabular-nums">{weight.primary}</div><div className="text-xs text-muted-foreground tabular-nums">{weight.secondary}</div></> : <div>{fallback ?? "—"}</div>}
  </div>;
}
const GOAL_GRID = "grid min-w-0 grid-cols-2 items-start gap-x-3 gap-y-2 md:@min-[680px]:grid-cols-[minmax(0,0.8fr)_minmax(0,1.15fr)_minmax(0,0.85fr)_minmax(0,1.75fr)_5.5rem]";
 

function GoalEvidence({ g, source, expanded, onExpandedChange }: { g: GoalRow; source: string; expanded: boolean; onExpandedChange: (open: boolean) => void }) {
  const f = g.feasibility;
  const p = f?.projection;
  const basis = p?.basis ?? [];
  const reference = p?.source === "meet_forecast" ? "Competition forecast" : p?.source === "training_trend" ? "Training trend" : "Forecast unavailable";
  const why = source === "Cleo" ? f?.recommendedWhy : source === "Discussed" ? "Discussed upper end, rounded to the meet increment." : source === "Edited" ? "Coach-edited target." : "Previously approved target.";
  return <div className="min-w-0 border-t border-border/70 pt-2 text-xs" data-goal-evidence>
    <button type="button" aria-expanded={expanded} aria-controls={`goal-evidence-${g.id}`} onClick={() => onExpandedChange(!expanded)} className="flex min-h-10 w-full items-center justify-between gap-2 text-left font-medium md:@min-[680px]:min-h-8">
      <span>Sources &amp; reasoning <span className="font-normal text-muted-foreground">· {p ? CONF_WORD[f!.confidence] : "No forecast"}</span></span><ChevronDown className={cn("size-3.5 shrink-0", expanded && "rotate-180")} />
    </button>
    {expanded && <dl id={`goal-evidence-${g.id}`} className="divide-y divide-border/60 [overflow-wrap:anywhere]">
      <div className="space-y-1 py-2">
        <dt className="font-semibold">Discussed target</dt>
        <dd className="text-muted-foreground">{SOURCE_WORD[g.source_kind ?? ""] ?? "On file"}{g.source_at ? " · " + ago(g.source_at) : ""}{g.source_speaker === "unclear" ? " · Speaker unconfirmed" : ""}{g.client_unit_source === "inferred" ? " · Unit inferred" : ""}</dd>
        <dd>{g.source_quote ? "“" + g.source_quote + "”" : g.source_context ?? "No source excerpt recorded."}</dd>
        {g.source_kind === "meeting" && g.source_id && <dd><Link to="/admin/meetings/$sessionId" params={{sessionId:g.source_id}} target="_blank" rel="noopener noreferrer" className="inline-block py-1 underline underline-offset-2">Open meeting <span aria-hidden>↗</span></Link></dd>}
      </div>
      <div className="space-y-1 py-2">
        <dt className="font-semibold">Performance evidence</dt>
        <dd className="text-muted-foreground">{reference}{g.assessed_at ? " · Assessed " + ago(g.assessed_at) : ""}</dd>
        {p && <dd>Forecast range: <WeightWords weight={goalWeight(p.lowKg, "kg", p.highKg)} /></dd>}
        {basis.filter((line,i) => !(p?.source === "meet_forecast" && i === 0)).map((line,i)=><dd key={i} className="text-muted-foreground">{line}</dd>)}
        {(!basis.length || (p?.source === "meet_forecast" && basis.length <= 1)) && <dd className="text-muted-foreground">Detailed forecast inputs unavailable.</dd>}
        {f?.missing?.map((line,i)=><dd key={i} className="text-muted-foreground">{line}</dd>)}
        {g.competition_id && <dd><Link to="/admin/competition/$competitionId" params={{competitionId:g.competition_id}} target="_blank" rel="noopener noreferrer" className="inline-block py-1 underline underline-offset-2">Open forecast <span aria-hidden>↗</span></Link></dd>}
      </div>
      <div className="space-y-1 py-2">
        <dt className="font-semibold">Why this target?</dt>
        <dd>{why ?? "No recommendation rationale recorded."}</dd>
        {source === "Cleo" && f?.recommendationEvidence && <dd className="text-muted-foreground">Recorded preference: “{f.recommendationEvidence}”. Preference is not evidence of strength.</dd>}
      </div>
    </dl>}
  </div>;
}

function SetAsideAction({ g, busy = false, onDone }: { g: GoalRow; busy?: boolean; onDone?: () => void }) {
  const [open, setOpen] = useState(false);
  const { goal } = useGoalMutations(g.client_id);
  return <><Button size="sm" variant="ghost" className="h-9" disabled={busy || goal.isPending} onClick={() => setOpen(true)}>Set aside</Button>
    <Dialog open={open} onOpenChange={v => { if (!goal.isPending) setOpen(v); }}><DialogContent className="max-w-sm"><DialogHeader><DialogTitle>Set this goal aside?</DialogTitle><DialogDescription>{g.title} will leave the review queue. The original discussion, target and history stay saved. Restore it any time from Set aside in Goals.</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" disabled={goal.isPending} onClick={() => setOpen(false)}>Cancel</Button><Button disabled={goal.isPending} onClick={() => goal.mutate({goalId:g.id, decision:{action:"dismiss",expectedVersion:g.version}}, {onSuccess:()=>{setOpen(false);onDone?.();toast.success("Goal saved in Set aside");}})}>{goal.isPending ? "Saving…" : "Set aside goal"}</Button></DialogFooter></DialogContent></Dialog></>;
}
function SetAsideGoal({ g, view, unit }: { g: GoalRow; view: View; unit: Unit }) {
  const { goal } = useGoalMutations(g.client_id);
  return <li className="py-2 text-xs min-w-0"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="font-medium break-words">{g.title}</p><p className="text-muted-foreground">{fmtClientTarget(g) ?? g.client_text ?? g.source_context ?? "Saved goal"}</p></div><Button size="sm" variant="outline" disabled={goal.isPending} onClick={() => goal.mutate({goalId:g.id,decision:{action:"reopen",expectedVersion:g.version}}, {onSuccess:()=>toast.success("Goal restored")})}>Restore</Button></div><details className="mt-1"><summary className="cursor-pointer text-muted-foreground">Source &amp; history</summary><p className="mt-1 break-words">{g.source_quote ?? g.source_context ?? "No source excerpt recorded."}</p><GoalHistory g={g} view={view} unit={unit}/></details></li>;
}

function CompetitionGoalGroup({ goals, view, unit, onOpenTraining }: { goals: GoalRow[]; view: View; unit: Unit; onOpenTraining?: () => void }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [evidenceSelected, setEvidenceSelected] = useState<string | null>(null);
  const first = goals[0];
  const qc = useQueryClient();
  const decide = useServerFn(decideGoalFn);
  const [mode, setMode] = useState<"cleo" | "discussed">("cleo");
  const [drafts, setDrafts] = useState<Record<string, { draft: WeightDraft; version: number; rounded?: boolean }>>({});
  const [confirmedUnits, setConfirmedUnits] = useState<Record<string, boolean>>({});
  const [approvalRequest, setApprovalRequest] = useState<Array<{id:string; version:number}> | null>(null);
  const comp = view.competitions.find(c => c.id === first.competition_id);
  const increment = comp?.incrementKg ?? 2.5;
  const proposed = goals.filter(g => g.status === "proposed");
  const hasCleo = proposed.some(g => reviewTarget(g, increment, "cleo").basis === "Cleo suggested");
  const sourceUnits = (["kg", "lb"] as Unit[]).map(u => ({ unit: u, rows: proposed.filter(g => g.client_unit === u && inferredUnitKey(g)) })).filter(x => x.rows.length);
  const draftFor = (g: GoalRow): WeightDraft => {
    if (drafts[g.id]?.version === g.version) return drafts[g.id].draft;
    const target = reviewTarget(g, increment, mode);
    return { value: target.kg == null ? "" : String(target.kg), unit: "kg" };
  };
  const loadValid = (g: GoalRow) => { const d = draftFor(g); return validMeetIncrement(draftKg(d), increment) && Number(d.value) <= 3000; };
  const needsSourceReview = (g: GoalRow) => !!inferredUnitKey(g) && !reviewedSourceUnit(g, confirmedUnits);
  const requested = approvalRequest?.map(r => proposed.find(g => g.id === r.id && g.version === r.version)).filter((g):g is GoalRow => !!g) ?? [];
  const requestValid = !!approvalRequest && requested.length === approvalRequest.length && requested.every(loadValid);
  const batch = useMutation({
    mutationFn: async (items: GoalRow[]) => {
      let saved = 0;
      for (const g of items) {
        const d = draftFor(g);
        if (!loadValid(g)) throw new Error("Enter a valid target using the displayed weight increment.");
        try {
          await decide({ data: { goalId: g.id, decision: { action: "approve", value: Number(d.value), unit: d.unit, expectedVersion: g.version, confirmedSourceUnit: reviewedSourceUnit(g, confirmedUnits) ?? null, changeReason: drafts[g.id]?.rounded ? "round_up" : undefined, clientFacing: g.client_facing } } });
          saved++;
        } catch (error) {
          throw new Error(`${saved} of ${items.length} targets saved. ${error instanceof Error ? error.message : "Refresh and review the remaining targets."}`);
        }
      }
      return saved;
    },
    onSuccess: n => { setApprovalRequest(null); setSelected(null); toast.success(`${n} target${n === 1 ? "" : "s"} approved`); },
    onError: error => { setApprovalRequest(null); toast.error(error.message); },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: clientGoalsKey(first.client_id) });
      qc.invalidateQueries({ queryKey: ["competition-workspace", first.client_id] });
      qc.invalidateQueries({ queryKey: ["coaching-meetings", first.client_id] });
    },
  });
  const requestApproval = (items: GoalRow[]) => {
    if (!items.length || !items.every(loadValid)) { toast.error("Enter valid meet-increment targets first."); return; }
    if (!items.some(needsSourceReview)) batch.mutate(items);
    else setApprovalRequest(items.map(g => ({id:g.id,version:g.version})));
  };
  const projected = goals.map(g => g.feasibility?.projection?.expectedKg ?? null);
  const targets = goals.map(g => g.status === "proposed" ? draftKg(draftFor(g)) : sourceKg(g.approved_value, g.approved_unit, g.approved_kg));
  const sum = (xs: Array<number | null>) => goals.length === 3 && xs.every(x => x != null) ? xs.reduce<number>((n, x) => n + (x ?? 0), 0) : null;
  const discussedLow = sum(goals.map(g => discussedKg(g, false)));
  const discussedHigh = sum(goals.map(g => discussedKg(g)));
  const sources = [...new Set(goals.map(g => g.source_kind ? (g.source_kind === "meeting" ? "Meeting" : SOURCE_WORD[g.source_kind] ?? "On file") + (g.source_at ? " · " + ago(g.source_at) : "") : null).filter(Boolean))];
  const editMode = (next: "cleo" | "discussed") => setMode(next);
  const clearDraft = (id: string) => setDrafts(old => { const next = {...old}; delete next[id]; return next; });
  return <li className="@container min-w-0 py-3" data-competition-goal-group>
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="text-sm font-semibold">{first.event_title ?? "Competition targets"}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{sources.join(" / ")}{sources.length ? " · " : ""}{increment} kg {comp?.rulesConfirmed ? "meet increments" : "draft rounding"}</p>
      </div>
      <span className="shrink-0 text-xs text-muted-foreground">{first.feasibility?.timeLeft?.line ?? ""}</span>
    </div>
    {proposed.length > 0 && <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {hasCleo && <Button size="sm" variant={mode === "cleo" ? "secondary" : "ghost"} className="h-8 px-2" disabled={batch.isPending} onClick={() => editMode("cleo")}>Cleo suggested</Button>}
      <Button size="sm" variant={mode === "discussed" || !hasCleo ? "secondary" : "ghost"} className="h-8 px-2" disabled={batch.isPending} onClick={() => editMode("discussed")}>Discussed upper end</Button>

    </div>}
    <details className="mt-1 text-xs text-muted-foreground">
      <summary className="min-h-9 cursor-pointer py-2">Difficulty guide</summary>
      <div className="grid grid-cols-2 gap-2 rounded-lg border border-border p-2.5 md:@min-[680px]:grid-cols-3">
        {APPROACHES.map(a => <div key={a.key} className="min-w-0"><DifficultyLabel band={a.key} label={a.label} /><div className="text-[11px]">{DIFFICULTY_GUIDE[a.key]}</div></div>)}
        <p className="col-span-full text-[11px]">Relative to the forecast, not the probability of a successful lift.</p>
      </div>
    </details>
    <Dialog open={approvalRequest !== null} onOpenChange={v => { if (!v && !batch.isPending) setApprovalRequest(null); }}>
      <DialogContent className="max-w-sm max-h-[85dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>Review goal targets</DialogTitle><DialogDescription>Save the targets below. Cleo inferred the units of the original discussion; you can verify them if you know, or leave the source unverified.</DialogDescription></DialogHeader>
        <div className="space-y-2 text-sm" data-goal-approval-checks>
          {requested.map(g => <div key={g.id} className="flex justify-between gap-2"><span className="capitalize">{g.lift}</span><span className="font-medium">{dualLoadText(draftKg(draftFor(g))!, "kg")}</span></div>)}
          {sourceUnits.filter(({rows})=>rows.some(g=>requested.some(r=>r.id===g.id))).map(({unit:u,rows}) => {
            const relevant = rows.filter(g=>requested.some(r=>r.id===g.id));
            return <div key={u} className="rounded-md border border-border p-2.5 space-y-1.5">
              <p className="text-xs font-medium">Original discussion · Cleo assumed {u}</p>
              {relevant.map(g=><p key={g.id} className="text-xs text-muted-foreground"><span className="capitalize">{g.lift}</span>: {g.client_value}{g.client_value_max != null ? "–"+g.client_value_max : ""} {u} (inferred)</p>)}
              <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" checked={relevant.every(g=>!!reviewedSourceUnit(g,confirmedUnits))} disabled={batch.isPending} onChange={e=>{const checked=e.target.checked;setConfirmedUnits(old=>({...old,...Object.fromEntries(relevant.map(g=>[inferredUnitKey(g)!,checked]))}));}} /> Yes, those numbers were in {u}</label>
              <p className="text-[11px] text-muted-foreground">Optional. Leave unchecked if unsure; the original units remain unverified.</p>
            </div>;
          })}
          <p className="text-xs text-muted-foreground">These are goal targets, not final platform attempts. Meet rules are verified separately in competition planning.</p>
          {approvalRequest && requested.length !== approvalRequest.length && <p className="text-muted-foreground">A goal changed. Cancel and review again.</p>}
        </div>
        <DialogFooter><Button variant="outline" disabled={batch.isPending} onClick={()=>setApprovalRequest(null)}>Cancel</Button><Button disabled={batch.isPending || !requestValid} onClick={()=>batch.mutate(requested)}>{batch.isPending?"Saving…":`Approve ${requested.length} target${requested.length===1?"":"s"}`}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <div className="mt-2 min-w-0" data-goal-responsive-comparison>
      <div className={cn(GOAL_GRID, "hidden items-center pb-1 text-xs text-muted-foreground md:@min-[680px]:grid")}><span>Lift</span><ComparisonHelp label="Discussed" /><ComparisonHelp label="Projected" /><ComparisonHelp label="Target" /><span /></div>
          {goals.map((g, i) => {
            const discussed = goalWeight(discussedKg(g, false), "kg", discussedKg(g), g.client_unit ?? undefined);
            const proj = goalWeight(projected[i], "kg");
            const target = goalWeight(targets[i], "kg", null, g.status === "proposed" ? draftFor(g).unit : g.approved_unit ?? undefined);
            const suggestion = reviewTarget(g, increment, mode);
            const edited = drafts[g.id]?.version === g.version;
            const rating = targetDifficulty(g, targets[i]);
            const source = g.status === "active" ? "Approved" : edited ? "Edited" : suggestion.approach ? "Cleo" : "Discussed";
            const isOpen = selected === g.id;
            const approachOptions = goalApproachOptions(g, increment);
            const exactApproach = approachOptions.find(a => targets[i] != null && Math.abs(a.kg - targets[i]!) < 1e-6)?.key ?? "custom";
            return <Fragment key={g.id}>
              <div className={cn(GOAL_GRID, "border-t border-border py-3 text-sm md:@min-[680px]:py-2 md:@min-[680px]:text-xs", isOpen && "bg-muted/30")} data-goal-review-row={g.id}>
                <div className="col-start-1 row-start-1 min-w-0 self-center md:@min-[680px]:self-start">
                  <div className="font-semibold capitalize">{g.lift}</div>
                  <div className="text-[11px] text-muted-foreground">{g.title.toLowerCase().includes("third attempt") ? "Third attempt" : "Lift goal"}</div>
                </div>
                <GoalComparisonValue label="Discussed" weight={discussed} fallback={fmtClientTarget(g)} className="col-span-2 col-start-1 row-start-3 md:@min-[680px]:col-span-1 md:@min-[680px]:col-start-2 md:@min-[680px]:row-start-1" />
                <GoalComparisonValue label="Projected" weight={proj} className="col-start-1 row-start-2 md:@min-[680px]:col-start-3 md:@min-[680px]:row-start-1" />
                <div className="col-start-2 row-start-2 min-w-0 md:@min-[680px]:col-start-4 md:@min-[680px]:row-start-1">
                  <GoalComparisonValue label="Target" weight={target} fallback="Enter target" />
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]"><DifficultyLabel band={rating.band} label={rating.label} /><span className="text-muted-foreground">{source}</span></div>
                </div>
                <Button variant={isOpen ? "secondary" : "ghost"} size="sm" className="col-start-2 row-start-1 h-11 min-w-0 justify-self-end px-2 gap-1 md:@min-[680px]:col-start-5 md:@min-[680px]:h-9" disabled={batch.isPending} aria-expanded={isOpen} aria-controls={`goal-review-${g.id}`} onClick={() => { setSelected(isOpen ? null : g.id); setEvidenceSelected(null); }}>{isOpen ? "Close" : "Review"}<ChevronDown className={cn("size-3.5", isOpen && "rotate-180")} /></Button>
                <p className="col-span-full min-w-0 text-xs leading-relaxed text-muted-foreground md:@min-[680px]:col-start-2 md:@min-[680px]:col-span-4 md:@min-[680px]:row-start-2">{rating.summary}{g.client_unit_source === "inferred" && !reviewedSourceUnit(g, confirmedUnits) ? " · Source unit inferred" : ""}<span className="block text-[11px]">{g.feasibility?.projection?.source === "meet_forecast" ? "Competition forecast" : g.feasibility?.projection?.source === "training_trend" ? "Training trend" : "No usable forecast"}{g.source_at ? " · " + (g.source_kind === "meeting" ? "Meeting " : "Source ") + ago(g.source_at) : ""} · <button type="button" className="inline-flex min-h-7 items-center underline underline-offset-2 text-foreground" onClick={() => { setSelected(g.id); setEvidenceSelected(g.id); }}>Evidence <ChevronRight className="size-3" /></button></span></p>
              </div>
              {isOpen && <div data-goal-review-inline={g.id} id={`goal-review-${g.id}`} className="mb-2 min-w-0 rounded-b-md border border-t-0 border-border bg-muted/25 p-2.5 text-sm [overflow-wrap:anywhere] md:@min-[680px]:text-xs">
                <div className="min-w-0 space-y-2">
                  {g.status === "proposed" ? <>
                    <div className="flex flex-wrap items-center justify-between gap-1"><p className="font-medium">Edit target</p>{edited && <Button size="sm" variant="ghost" className="h-7 px-2" disabled={batch.isPending} onClick={() => clearDraft(g.id)}>Reset draft</Button>}</div>
                    <div className="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-2">
                      {approachOptions.length > 0 ? <div className="min-w-0 w-full md:@min-[680px]:w-auto">
                        <Select value={exactApproach} disabled={batch.isPending} onValueChange={key => { const a = approachOptions.find(o => o.key === key); if (a) setDrafts(old => ({...old,[g.id]:{draft:{value:String(a.kg),unit:"kg"},version:g.version}})); }}>
                          <SelectTrigger aria-label={`${g.lift} approach`} className="h-11 min-w-0 max-w-full text-xs md:@min-[680px]:h-9">
                            <SelectValue>{exactApproach === "custom" ? "Custom target" : <span className="inline-flex items-center gap-2"><DifficultyLabel band={rating.band} label={rating.label} /><span className="tabular-nums">{targets[i] != null ? dualLoadText(targets[i]!, "kg") : "—"}</span></span>}</SelectValue>
                          </SelectTrigger>
                          <SelectContent className="w-[340px] max-w-[calc(100vw-2rem)]" collisionPadding={12}>
                            {exactApproach === "custom" && <SelectItem value="custom" disabled>Custom target</SelectItem>}
                            {approachOptions.map(a => <SelectItem key={a.key} value={a.key} className="min-h-12 whitespace-normal py-2" textValue={a.label}>
                              <span className="block min-w-0">
                                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5"><DifficultyLabel band={a.band} label={a.label} /><span className="tabular-nums font-medium">{dualLoadText(a.kg,"kg")}</span></span>
                                <span className="mt-0.5 block text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]">{a.summary}</span>
                              </span>
                            </SelectItem>)}
                          </SelectContent>
                        </Select>
                      </div> : null}
                      <CompactWeightInput key={g.id} draft={draftFor(g)} onChange={(draft, rounded) => setDrafts(old => ({...old,[g.id]:{draft,rounded,version:g.version}}))} incrementKg={increment} confirmed={!!comp?.rulesConfirmed} disabled={batch.isPending} />
                    </div>
                    {!validMeetIncrement(draftKg(draftFor(g)), increment) && <p className="text-xs text-muted-foreground">Choose a positive multiple of {increment} kg.</p>}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" className="h-11 md:@min-[680px]:h-9" disabled={batch.isPending} onClick={() => requestApproval([g])}>Approve this target</Button>
                      <SetAsideAction g={g} busy={batch.isPending} onDone={()=>setSelected(null)}/>
                      <details className="text-xs"><summary className="cursor-pointer text-muted-foreground">History</summary><GoalHistory g={g} view={view} unit="kg" /></details>
                    </div>
                    <GoalEvidence g={g} source={source} expanded={evidenceSelected === g.id} onExpandedChange={open => setEvidenceSelected(open ? g.id : null)} />
                  </> : <><GoalEvidence g={g} source={source} expanded={evidenceSelected === g.id} onExpandedChange={open => setEvidenceSelected(open ? g.id : null)} /><ul><GoalItem key={g.id} g={g} view={view} unit={unit} compact onOpenTraining={onOpenTraining} /></ul></>}
                </div>
              </div>}
            </Fragment>;
          })}
          {goals.length === 3 && <div className={cn(GOAL_GRID, "border-t border-border py-3 text-sm md:@min-[680px]:text-xs")}>
            <div className="col-span-2 font-semibold md:@min-[680px]:col-span-1">Total</div>
            <GoalComparisonValue label="Discussed" weight={goalWeight(discussedLow, "kg", discussedHigh, "lb")} className="col-span-2 col-start-1 row-start-3 md:@min-[680px]:col-span-1 md:@min-[680px]:col-start-2 md:@min-[680px]:row-start-1" />
            <GoalComparisonValue label="Projected" weight={goalWeight(sum(projected), "kg")} className="col-start-1 row-start-2 md:@min-[680px]:col-start-3 md:@min-[680px]:row-start-1" />
            <GoalComparisonValue label="Target" weight={goalWeight(sum(targets), "kg")} className="col-start-2 row-start-2 font-semibold md:@min-[680px]:col-start-4 md:@min-[680px]:row-start-1" />
          </div>}
    </div>
    {proposed.length > 0 && <div className="mt-2 flex flex-wrap items-end justify-between gap-2">
      <p className="text-[11px] text-muted-foreground">Goal targets only. Confirmed platform attempts stay unchanged.</p>
      <Button size="sm" className="h-11 w-full md:@min-[680px]:h-9 md:@min-[680px]:w-auto" disabled={batch.isPending} onClick={() => requestApproval(proposed)}>{batch.isPending ? "Saving…" : `Approve ${proposed.length} target${proposed.length === 1 ? "" : "s"}`}</Button>
    </div>}
  </li>;
}

function rank(g: GoalRow) {
  if (g.status === "proposed" && g.kind !== "preference") return 0;
  if (g.recommendation_status === "open") return 1;
  if (g.kind === "preference") return 3;
  return 2;
}

function useGoalMutations(clientId: string) {
  const qc = useQueryClient();
  const decide = useServerFn(decideGoalFn);
  const decideRec = useServerFn(decideGoalRecommendationFn);
  const done = () => {
    qc.invalidateQueries({ queryKey: clientGoalsKey(clientId) });
    qc.invalidateQueries({ queryKey: ["competition-workspace", clientId] });
  };
  const goal = useMutation({
    mutationFn: (x: { goalId: string; decision: any; expectVersion?: number | null }) => decide({ data: x }),
    onSuccess: done,
    onError: (e: any) => toast.error(e?.message ?? "That didn't save."),
  });
  const rec = useMutation({
    mutationFn: (x: { goalId: string; action: "approve" | "dismiss" | "maintain"; value?: number | null; unit?: Unit | null; expectKey?: string | null }) => decideRec({ data: x }),
    onSuccess: done,
    onError: (e: any) => toast.error(e?.message ?? "That didn't save."),
  });
  return { goal, rec };
}

function GoalItem({ g, view, unit, compact, onOpenTraining }: { g: GoalRow; view: View; unit: Unit; compact: boolean; onOpenTraining?: () => void }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [restoreDraft, setRestoreDraft] = useState<WeightDraft | null>(null);
  unit = goalDisplayUnit(g, unit);
  const { goal, rec } = useGoalMutations(g.client_id);
  const f = g.feasibility;
  const busy = goal.isPending || rec.isPending;
  const said = g.client_value != null && !g.client_unit ? null : fmtClientTarget(g);
  const approved = approvedWords(g, unit);
  const clientWeight = g.client_unit ? goalWeight(sourceKg(g.client_value, g.client_unit, g.client_kg), unit, sourceKg(g.client_value_max, g.client_unit, g.client_kg_max), g.client_unit) : null;
  const projected = goalWeight(f?.projection?.expectedKg, unit);
  const comp = view.competitions.find(c => c.id === g.competition_id);
  const measurable = g.kind === "lift" || g.kind === "total" || g.kind === "bodyweight";
  const recOpen = g.recommendation_status === "open" && g.recommendation;
  const first = view.firstName ?? "them";

  // the version this card shows: a goal that changed since is checked again, never approved blind
  const approveAs = (decision: any, msg: string) => goal.mutate({ goalId: g.id, decision, expectVersion: g.version }, { onSuccess: () => toast.success(msg) });

  return (
    <li className="py-3" data-goal={g.kind} data-goal-status={g.status}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{g.title}</p>
          {g.kind === "preference" && <p className="text-xs text-muted-foreground">{g.client_text ?? g.approved_text}</p>}
        </div>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground" data-goal-time>
          {g.deadline ? f?.timeLeft?.line ?? g.deadline : measurable ? "No date" : g.status === "active" ? "Active" : "For review"}
        </span>
      </div>

      {g.source_kind && (
        <div className="mt-1 text-xs leading-snug text-muted-foreground" data-goal-source>
          <span className="font-medium">{SOURCE_WORD[g.source_kind] ?? "On file"}{g.source_at ? ` · ${ago(g.source_at)}` : ""}</span>
          {g.source_speaker ? ` · ${g.source_speaker === "unclear" ? "Speaker unconfirmed" : g.source_speaker === "athlete" ? "Athlete" : "Coach"}` : ""}
          {g.source_quote ? <p className="mt-0.5">“{g.source_quote}”</p> : g.source_context ? <p className="mt-0.5">{g.source_context}</p> : null}
        </div>
      )}

      {measurable && (
        <dl className="mt-1.5 grid grid-cols-3 gap-2 text-xs" data-goal-numbers>
          <Num label={g.source_speaker === "coach" ? "Coach discussed" : "Discussed"} value={clientWeight?.primary ?? said ?? (g.client_value != null ? "Unit needed" : "—")} secondary={clientWeight?.secondary} note={g.client_unit_source === "inferred" ? "unit inferred" : g.tentative ? "tentative" : null} />
          <Num
            label="Projected"
            value={projected?.primary ?? (measurable ? "—" : "Not scored")}
            secondary={projected?.secondary}
          />
          <Num label="Approved" value={approved?.primary ?? g.approved_text ?? "—"} secondary={approved?.secondary} strong={!!approved} note={g.approved_approach ? APPROACH_LABEL[g.approved_approach] : null} />
        </dl>
      )}

      {!measurable && g.kind !== "preference" && <p className="mt-1 text-xs">{g.approved_text ?? g.client_text ?? g.source_context}</p>}
      {f && measurable && (
        <div className="mt-2" data-goal-feasibility>
          <p className={cn("text-xs", scoreTone(f.score))} title={f.headline + " · " + CONF_WORD[f.confidence]}>
            {f.score == null ? "Not enough data" : f.score >= 70 ? "Supported" : f.score >= 30 ? "Stretch target" : "High risk"}
            {f.recommendedWhy ? <span className="text-muted-foreground"> · {f.recommendedWhy}</span> : f.action?.line ? <span className="text-muted-foreground"> · {f.action.line}</span> : null}
          </p>
          {f.progress?.line && !compact && <p className="text-[11px] text-muted-foreground">Progress: {f.progress.line}{f.progress.pct != null ? ` (${f.progress.pct}%)` : ""}</p>}
        </div>
      )}

      {/* Cleo's recommended action and the coach's choices */}
      {g.status === "proposed" && g.kind !== "preference" && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {measurable && said ? (
            <Button size="sm" className="h-9" disabled={busy} onClick={() => approveAs({ action: "approve" }, `Approved ${clientTop(g) ?? ""}`.trim())} data-goal-approve>
              {g.client_unit_source === "inferred" ? `Confirm ${g.client_unit} & approve ` : "Approve "}{clientWeight ? <WeightWords weight={goalWeight(sourceKg(g.client_value_max ?? g.client_value, g.client_unit, g.client_kg_max ?? g.client_kg), unit, null, g.client_unit ?? undefined)} /> : clientTop(g)}
            </Button>
          ) : !measurable ? (
            <Button size="sm" className="h-9" disabled={busy} onClick={() => approveAs({ action: "approve" }, "Kept as a goal")} data-goal-approve>
              Keep as a goal
            </Button>
          ) : null}
          {measurable && f?.recommended && f.approaches?.length ? (
            <Button
              size="sm"
              variant="outline"
              className="h-9"
              disabled={busy}
              onClick={() =>
                approveAs(
                  { action: "approve", approach: f.recommended, approachKg: f.approaches?.find((a) => a.key === f.recommended)?.targetKg ?? null },
                  `Approved ${APPROACH_LABEL[f.recommended as ApproachKey]}`,
                )
              }
              data-goal-approve-recommended
            >
              {APPROACH_LABEL[f.recommended]} <WeightWords weight={goalWeight(f.approaches.find((a) => a.key === f.recommended)?.targetKg, unit)} />
            </Button>
          ) : null}
          {measurable && (
            <Button size="sm" variant="outline" className="h-9" disabled={busy} onClick={() => setEditing(true)}>
              Edit
            </Button>
          )}
          <SetAsideAction g={g} busy={busy}/>
        </div>
      )}
      {g.status === "proposed" && g.kind === "preference" && (
        <div className="mt-2 flex gap-1.5">
          <Button size="sm" variant="outline" className="h-9" disabled={busy} onClick={() => approveAs({ action: "approve" }, "Kept with the event")}>
            Keep
          </Button>
          <SetAsideAction g={g} busy={busy}/>
        </div>
      )}
      {g.status === "active" && recOpen && g.recommendation && (
        <div className="mt-2 rounded-lg bg-muted/50 p-2.5" data-goal-recommendation={g.recommendation.kind}>
          <p className="text-xs font-medium">Cleo: {g.recommendation.line}</p>
          {g.recommendation.benefit && <p className="text-[11px] text-muted-foreground">Expected benefit: {g.recommendation.benefit.toLowerCase()}.</p>}
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Button
              size="sm"
              className="h-9"
              disabled={busy}
              onClick={() =>
                rec.mutate(
                  { goalId: g.id, action: "approve", expectKey: g.recommendation?.key ?? null },
                  {
                    onSuccess: (out: any) => {
                      if (out?.handoff) {
                        handOffToCleo(g.client_id, "training", out.handoff);
                        toast.success("Approved. It's in Training's Cleo box to review and apply.");
                        onOpenTraining?.();
                      } else toast.success("Approved");
                    },
                  },
                )
              }
            >
              {g.recommendation.kind === "adjust_program" ? "Adjust programming" : g.recommendation.suggestedKg != null ? `Approve ${dualLoadText(g.recommendation.suggestedKg, unit)}` : "Approve"}
            </Button>
            {g.recommendation.suggestedKg != null && (
              <Button size="sm" variant="outline" className="h-9" disabled={busy} onClick={() => setEditing(true)}>
                Edit
              </Button>
            )}
            <Button size="sm" variant="outline" className="h-9" disabled={busy} onClick={() => rec.mutate({ goalId: g.id, action: "maintain", expectKey: g.recommendation?.key ?? null }, { onSuccess: () => toast.success("Keeping the current plan") })}>
              Keep plan
            </Button>
            <Button size="sm" variant="ghost" className="h-9" disabled={busy} onClick={() => rec.mutate({ goalId: g.id, action: "dismiss" }, { onSuccess: () => toast.success("Dismissed") })}>
              Dismiss
            </Button>
          </div>
        </div>
      )}
      {g.status === "active" && !recOpen && measurable && !editing && (
        <Button size="sm" variant="outline" className="mt-2 h-9" disabled={busy} onClick={() => setEditing(true)}>Edit target</Button>
      )}
      {g.status === "active" && !recOpen && f?.action && f.action.kind === "maintain" && !compact && (
        <p className="mt-1 text-[11px] text-muted-foreground">{f.action.line}</p>
      )}

      {editing && <EditGoalInline g={g} view={view} unit={unit} initial={restoreDraft} incrementKg={g.kind === "lift" && g.competition_id ? comp?.incrementKg ?? 2.5 : undefined} confirmed={comp?.rulesConfirmed} onClose={() => { setEditing(false); setRestoreDraft(null); }} />}
      <div className="mt-1 flex items-center gap-3">
        <button type="button" className="flex min-h-9 items-center gap-1 text-xs text-muted-foreground" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />} Details
        </button>
        <button type="button" className="flex min-h-9 items-center gap-1 text-xs text-muted-foreground" onClick={() => setHistoryOpen(v => !v)} aria-expanded={historyOpen}>
          {historyOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />} History
        </button>
      </div>
      {open && <GoalDetails g={g} view={view} unit={unit} busy={busy} onApprove={approveAs} first={first} />}
      {historyOpen && <GoalHistory g={g} view={view} unit={unit} onRestore={g.status === "active" && !editing ? d => { setRestoreDraft(d); setEditing(true); } : undefined} />}
    </li>
  );
}

function Num({ label, value, secondary, note, strong }: { label: string; value: string; secondary?: string; note?: string | null; strong?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className={cn("break-words tabular-nums", strong ? "font-semibold" : "")}>{value}</dd>
      {secondary && <dd><WeightOther className="text-[10px]">({secondary})</WeightOther></dd>}
      {note && <dd className="truncate text-[10px] text-muted-foreground">{note}</dd>}
    </div>
  );
}

function GoalDetails({ g, view, unit, busy, onApprove, first }: { g: GoalRow; view: View; unit: Unit; busy: boolean; onApprove: (d: any, msg: string) => void; first: string }) {
  const f = g.feasibility;
  const { goal } = useGoalMutations(g.client_id);
  return (
    <div className="mt-1 space-y-2 rounded-lg border border-border p-2.5 text-xs" data-goal-details>
      {f?.approaches?.length ? (
        <div>
          <p className="mb-1 font-medium">Approaches</p>
          <ul className="space-y-1" data-goal-approaches>
            {f.approaches.map((a) => (
              <li key={a.key} className={cn("flex items-center justify-between gap-2", f.band === a.key && "font-medium")}>
                <span className="min-w-0">
                  {a.label}
                  {f.recommended === a.key ? <span className="text-muted-foreground"> · recommended</span> : null}
                  <span className="block truncate text-[10px] text-muted-foreground">{a.line}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2 tabular-nums">
                  <WeightWords weight={goalWeight(a.targetKg, unit)} /> · {a.score}
                  <Button size="sm" variant="ghost" className="h-8 px-2" disabled={busy} onClick={() => onApprove({ action: "approve", approach: a.key, approachKg: a.targetKg }, `Approved ${a.label}`)}>
                    Use
                  </Button>
                </span>
              </li>
            ))}
          </ul>
          {f.recommendedWhy && <p className="mt-1 text-muted-foreground">Why {APPROACH_LABEL[f.recommended as ApproachKey] ?? "this"}: {f.recommendedWhy}.</p>}
        </div>
      ) : null}
      {f?.pace?.requiredPctPerWeek != null && (
        <p className="text-muted-foreground">
          Pace: needs {f.pace.requiredPctPerWeek}% a week
          {f.pace.demonstratedPctPerWeek != null ? `; they've shown ${f.pace.demonstratedPctPerWeek}%` : ""}
          {f.pace.usualPctPerWeek ? ` (usual ${f.pace.usualPctPerWeek[0]}–${f.pace.usualPctPerWeek[1]}%)` : ""}.
        </p>
      )}
      {f?.projection && <p className="text-muted-foreground">Projected range: <WeightWords weight={goalWeight(f.projection.lowKg, unit, f.projection.highKg)} /></p>}
      {f?.projection?.basis?.length ? <p className="text-muted-foreground">Projection from: {f.projection.basis.join("; ")}.</p> : null}
      {f?.reasons?.length ? <p className="text-muted-foreground">{f.reasons.join(" · ")}</p> : null}
      {f?.missing?.length ? <p className="text-amber-700 dark:text-amber-300">Missing: {f.missing.join("; ")}</p> : null}
      {g.source_quote && (
        <p className="text-muted-foreground">
          “{g.source_quote}” <span className="whitespace-nowrap">· {SOURCE_WORD[g.source_kind ?? ""] ?? "on file"}{g.source_at ? `, ${ago(g.source_at)}` : ""}</span>
        </p>
      )}
      {g.source_context && !g.source_quote && <p className="text-muted-foreground">{g.source_context}</p>}
      {g.status === "active" && (
        <label className="flex min-h-9 items-center justify-between gap-2">
          <span>Tell {first} when it changes</span>
          <Switch checked={g.client_facing} onCheckedChange={(v) => goal.mutate({ goalId: g.id, decision: { action: "client_facing", clientFacing: v } })} />
        </label>
      )}
      {g.status === "active" && (
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="ghost" className="h-8" disabled={busy} onClick={() => onApprove({ action: "result", result: "achieved" }, "Marked achieved")}>
            Achieved
          </Button>
          <Button size="sm" variant="ghost" className="h-8" disabled={busy} onClick={() => onApprove({ action: "result", result: "missed" }, "Marked missed")}>
            Missed
          </Button>
          <Button size="sm" variant="ghost" className="h-8" disabled={busy} onClick={() => onApprove({ action: "archive" }, "Closed")}>
            Close goal
          </Button>
        </div>
      )}

    </div>
  );
}

const SOURCE_WORD: Record<string, string> = {
  meeting: "said in a meeting",
  checkin: "their check-in",
  message: "their message",
  coach: "set by the coach",
  profile: "their profile",
  competition: "the competition",
  form: "a form",
};
const HISTORY_WORD: Record<string, string> = {
  proposed: "Read from what they said",
  approved: "Approved",
  edited: "Target changed",
  dismissed: "Dismissed",
  archived: "Closed",
  achieved: "Achieved",
  missed: "Missed",
  created: "Added",
  synced: "Updated elsewhere in the app",
  recommendation: "Cleo recommended a change",
  recommendation_approved: "Recommendation approved",
  recommendation_dismissed: "Recommendation dismissed",
  plan_maintained: "Kept the current plan",
  client_target_changed: "Their target changed",
  client_update_queued: "Update for them prepared",
  client_told: "They were told",
};

function GoalHistory({ g, view, unit, onRestore }: { g: GoalRow; view: View; unit: Unit; onRestore?: (d: WeightDraft) => void }) {
  const [limit, setLimit] = useState(5);
  const history = (view.history ?? []).filter(h => h.goal_id === g.id);
  return (
    <div className="mt-1 space-y-2 rounded-lg border border-border p-2.5 text-xs" data-goal-history>
      {!history.length && <p className="text-muted-foreground">No recorded changes yet.</p>}
      {history.slice(0, limit).map((h, i) => {
        const before = h.detail?.before;
        const after = h.detail?.after;
        const b = goalWeight(sourceKg(before?.approved_value ?? null, before?.approved_unit ?? null, before?.approved_kg ?? null), unit);
        const a = goalWeight(sourceKg(after?.approved_value ?? null, after?.approved_unit ?? null, after?.approved_kg ?? null), unit);
        const changed = before?.approved_kg !== after?.approved_kg;
        const actor = h.actor === "cleo" ? "Cleo" : h.actor === "coach" ? "Coach" : h.actor === "athlete" ? "Athlete" : "System";
        const prev = before?.approved_kg != null ? { value: String(before.approved_value ?? before.approved_kg), unit: (before.approved_unit === "lb" && before.approved_value != null ? "lb" : "kg") as Unit } : null;
        return <div key={h.at + i} className="border-b border-border/60 pb-2 last:border-0 last:pb-0">
          <p className="font-medium">{HISTORY_WORD[h.action] ?? h.action.replace(/_/g, " ")}</p>
          {changed && (a || b) && <p className="mt-0.5 tabular-nums"><WeightWords weight={b} /> → <WeightWords weight={a} /></p>}
          {h.detail?.change_reason === "round_up" && <p className="text-[11px] text-muted-foreground">Rounded up to the meet increment.</p>}
          {h.detail?.change_reason === "restore" && <p className="text-[11px] text-muted-foreground">Restored previous target.</p>}
          {h.action === "recommendation" && typeof h.detail?.suggested_kg === "number" && <p className="text-muted-foreground">Suggested: <WeightWords weight={goalWeight(h.detail.suggested_kg, unit)} /></p>}
          <p className="text-[11px] text-muted-foreground">{actor} · {new Date(h.at).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</p>
          {changed && prev && onRestore && (h.action === "edited" || h.action === "approved") && <Button type="button" variant="ghost" size="sm" className="mt-1 h-8 px-2" onClick={() => onRestore(prev)}>Restore previous target</Button>}
        </div>;
      })}
      {history.length > limit && <Button type="button" size="sm" variant="ghost" className="h-8" onClick={() => setLimit(v => v + 5)}>Show older changes</Button>}
    </div>
  );
}

function EditGoalInline({ g, view, unit, initial, incrementKg, confirmed, onClose }: { g: GoalRow; view: View; unit: Unit; initial: WeightDraft | null; incrementKg?: number; confirmed?: boolean; onClose: () => void }) {
  const u0 = g.approved_unit ?? g.client_unit ?? unit;
  const suggested = g.recommendation_status === "open" ? g.recommendation?.suggestedKg : null;
  const start: WeightDraft = suggested != null ? { value: String(suggested), unit: "kg" }
    : g.approved_value != null && g.approved_unit ? { value: String(g.approved_value), unit: g.approved_unit }
    : g.approved_kg != null ? { value: String(g.approved_kg), unit: "kg" }
    : g.client_unit ? { value: String(g.client_value_max ?? g.client_value ?? ""), unit: g.client_unit }
    : { value: "", unit: u0 };
  const [draft, setDraft] = useState<WeightDraft>(initial ?? start);
  const [reason, setReason] = useState<"round_up" | "restore" | undefined>(initial ? "restore" : undefined);
  const [deadline, setDeadline] = useState(g.deadline ?? "");
  const [tell, setTell] = useState(g.client_facing);
  const [settings, setSettings] = useState(false);
  const { goal } = useGoalMutations(g.client_id);
  const kg = draftKg(draft);
  const unchanged = g.status === "active" && g.recommendation_status !== "open" && kg != null && g.approved_kg != null
    && Math.abs(kg - (sourceKg(g.approved_value, g.approved_unit, g.approved_kg) ?? -1)) < 1e-7
    && (g.competition_id || (deadline || null) === g.deadline) && tell === g.client_facing;
  const valid = kg != null && kg <= 1500 && Number(draft.value) <= 3000 && !unchanged;
  const save = () => {
    if (!valid || goal.isPending) return;
    goal.mutate({ goalId: g.id, decision: { action: "approve", value: Number(draft.value), unit: draft.unit, expectedVersion: g.version, changeReason: reason, deadline: g.competition_id ? undefined : deadline || null, clientFacing: tell } },
      { onSuccess: () => { toast.success("Target saved"); onClose(); } });
  };
  return <form className="mt-2 rounded-lg border border-border p-2" onSubmit={e => { e.preventDefault(); save(); }} data-goal-edit>
    {initial && <p className="mb-1 text-xs text-muted-foreground">Restore previous target — save to confirm.</p>}
    <div className="flex flex-wrap items-start justify-between gap-1.5">
      <CompactWeightInput draft={draft} onChange={(d, rounded) => { setDraft(d); setReason(rounded ? "round_up" : initial ? "restore" : undefined); }} autoFocus incrementKg={incrementKg} confirmed={confirmed} disabled={goal.isPending} />
      <div className="flex items-center gap-1">
        <Button type="submit" size="sm" className="h-9" disabled={!valid || goal.isPending}>{goal.isPending ? "Saving…" : "Save"}</Button>
        <Button type="button" size="sm" variant="ghost" className="h-9 px-2" disabled={goal.isPending} onClick={onClose}>Cancel</Button>
      </div>
    </div>
    <button type="button" className="mt-1 text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => setSettings(v => !v)} aria-expanded={settings}>More options</button>
    {settings && <div className="mt-2 space-y-2 text-xs">
      {!g.competition_id && <label className="block">Target date<Input type="date" value={deadline} onChange={e => setDeadline(e.target.value)} className="mt-1 h-9" /></label>}
      <label className="flex min-h-9 items-center justify-between gap-2"><span>Tell {view.firstName ?? "them"} after review</span><Switch checked={tell} onCheckedChange={setTell} /></label>
    </div>}
  </form>;
}

const ADD_KINDS: Array<{ kind: GoalKind; label: string }> = [
  { kind: "lift", label: "Lift" },
  { kind: "total", label: "Total" },
  { kind: "bodyweight", label: "Bodyweight" },
  { kind: "physique", label: "Physique" },
  { kind: "performance", label: "Strength" },
  { kind: "event", label: "Event" },
];

function AddGoalDialog({ view, competitionId, onClose }: { view: View; competitionId: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const add = useServerFn(addGoalFn);
  const [kind, setKind] = useState<GoalKind>("lift");
  const [lift, setLift] = useState<Lift>("squat");
  const [draft, setDraft] = useState<WeightDraft>({ value: "", unit: competitionId ? "kg" : view.unit as Unit });
  const value = draft.value;
  const u = draft.unit;
  const [deadline, setDeadline] = useState("");
  const [comp, setComp] = useState<string>(competitionId ?? "none");
  const [text, setText] = useState("");
  const [tell, setTell] = useState(true);
  const measurable = kind === "lift" || kind === "total" || kind === "bodyweight";
  // only a lift or the total is tied to a meet (that's the only kind the meet picker shows for)
  const atMeet = (kind === "lift" || kind === "total") && comp !== "none";
  const m = useMutation({
    mutationFn: () =>
      add({
        data: {
          clientId: view.clientId,
          kind: kind as any,
          lift: kind === "lift" ? lift : null,
          value: measurable ? Number(value) : null,
          unit: measurable ? u : null,
          deadline: atMeet ? null : deadline || null,
          competitionId: atMeet ? comp : null,
          text: measurable ? null : text,
          clientFacing: tell,
        },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: clientGoalsKey(view.clientId) });
      toast.success("Goal added");
      onClose();
    },
    onError: (e: any) => toast.error(e?.message ?? "That didn't save."),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Add a goal</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Kind">
            {ADD_KINDS.map((k) => (
              <button
                key={k.kind}
                role="radio"
                aria-checked={kind === k.kind}
                onClick={() => setKind(k.kind)}
                className={cn("min-h-9 rounded-full border px-3 text-xs", kind === k.kind ? "border-foreground bg-foreground text-background" : "border-border")}
              >
                {k.label}
              </button>
            ))}
          </div>
          {kind === "lift" && (
            <Select value={lift} onValueChange={(v) => setLift(v as Lift)}>
              <SelectTrigger className="h-10" aria-label="Lift">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="squat">Squat</SelectItem>
                <SelectItem value="bench">Bench</SelectItem>
                <SelectItem value="deadlift">Deadlift</SelectItem>
              </SelectContent>
            </Select>
          )}
          {measurable ? (
            <CompactWeightInput draft={draft} onChange={setDraft} incrementKg={kind === "lift" && comp !== "none" ? view.competitions.find(c => c.id === comp)?.incrementKg ?? 2.5 : undefined} confirmed={view.competitions.find(c => c.id === comp)?.rulesConfirmed} />
          ) : (
            <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={kind === "event" ? "Qualify for nationals" : "In their words"} rows={2} />
          )}
          {(view.competitions ?? []).length > 0 && (kind === "lift" || kind === "total") && (
            <Select value={comp} onValueChange={setComp}>
              <SelectTrigger className="h-10" aria-label="At a meet">
                <SelectValue placeholder="At a meet?" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">By a date</SelectItem>
                {view.competitions.map((c: any) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name} ({c.meet_date})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {!atMeet && <Input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} aria-label="By" className="h-10" />}
          <label className="flex min-h-9 items-center justify-between gap-2">
            <span>Tell {view.firstName ?? "them"} (after your review window)</span>
            <Switch checked={tell} onCheckedChange={setTell} />
          </label>
          <p className="text-[11px] text-muted-foreground">{KIND_WORD[kind]} goals you add are approved targets.</p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={m.isPending || (measurable ? !(Number(value) > 0) : text.trim().length < 2)} onClick={() => m.mutate()}>
            Add goal
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The waiting client update: what it says, when it goes and why it's waiting, and the coach's controls. */
function OutboxRow({ view }: { view: View }) {
  const o = view.outbox;
  const qc = useQueryClient();
  const act = useServerFn(goalUpdateActionFn);
  const saveSettings = useServerFn(setGoalUpdateSettingsFn);
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState<string>(o?.body ?? "");
  // the words follow the saved update until the coach starts changing them (a refresh never wipes an edit)
  const [dirty, setDirty] = useState(false);
  // which version of the update the edit was written from (a newer change landing meanwhile is caught on save)
  const [basedOn, setBasedOn] = useState<string | null>(null);
  useEffect(() => {
    if (!dirty) setBody(o?.body ?? "");
  }, [o?.body, dirty]);
  const m = useMutation({
    mutationFn: (action: any) => act({ data: { outboxId: o.id, clientId: view.clientId, action } }),
    onSuccess: (r: any, action: any) => {
      setDirty(false);
      qc.invalidateQueries({ queryKey: clientGoalsKey(view.clientId) });
      toast.success(action.action === "send_now" ? (r?.status === "sent" ? "Sent" : `Not sent: ${r?.status}`) : action.action === "edit" ? "Saved" : action.action === "hold" ? "Held" : action.action === "cancel" ? "Cancelled" : "Back on its window");
    },
    onError: (e: any) => toast.error(e?.message ?? "That didn't work."),
  });
  const s = useMutation({
    mutationFn: (x: { reviewMinutes: number; autoSend: boolean }) => saveSettings({ data: x }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: clientGoalsKey(view.clientId) });
      toast.success("Saved");
    },
    onError: (e: any) => toast.error(e?.message ?? "That didn't save."),
  });
  if (!o) return null;
  const mins = Math.max(0, Math.round((Date.parse(o.next_attempt_at ?? o.send_after) - Date.now()) / 60_000));
  const when =
    o.status === "held"
      ? o.status_line ?? "Held"
      : o.status === "sending"
        ? "Sending…"
        : o.wait_reason === "window" || !o.wait_reason
          ? `Sends ${mins > 0 ? `in ${mins} min` : "soon"} if ${view.firstName ? `${view.firstName}'s` : "they're"} offline`
          : o.status_line ?? "Waiting";
  return (
    <div className="mt-2 rounded-lg border border-border p-2.5" data-goal-outbox={o.status}>
      <button className="flex min-h-9 w-full items-center justify-between gap-2 text-left text-xs" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="flex min-w-0 items-center gap-1.5">
          <MessageSquare className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">
            <span className="font-medium">Update for {view.firstName ?? "them"}</span> · {when}
          </span>
        </span>
        <span className="shrink-0 text-muted-foreground">{open ? "Hide" : "Preview"}</span>
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          <Textarea
            value={body}
            onChange={(e) => {
              if (!dirty) setBasedOn(changesSignature((o.changes ?? []) as OutboxChange[]));
              setBody(e.target.value);
              setDirty(true);
            }}
            rows={6}
            className="text-sm"
            aria-label="Message"
            disabled={o.status === "sending"}
          />
          {o.status === "sending" ? (
            <p className="text-[11px] text-muted-foreground">It's going out now. If it doesn't, it comes back here to send again.</p>
          ) : (
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" className="h-9" disabled={m.isPending} onClick={() => m.mutate(body !== o.body ? { action: "edit", body, basedOn } : { action: "send_now" })}>
              {body !== o.body ? "Save" : "Send now"}
            </Button>
            {o.status === "held" ? (
              // words written before a newer change: they're checked (edit and save, or send now), never just resumed
              o.hold_reason === "changed_after_edit" ? null : (
                <Button size="sm" variant="outline" className="h-9" disabled={m.isPending} onClick={() => m.mutate({ action: "resume" })}>
                  Resume
                </Button>
              )
            ) : (
              <Button size="sm" variant="outline" className="h-9" disabled={m.isPending} onClick={() => m.mutate({ action: "hold" })}>
                Hold
              </Button>
            )}
            <Button size="sm" variant="ghost" className="h-9" disabled={m.isPending} onClick={() => m.mutate({ action: "cancel" })}>
              Cancel
            </Button>
          </div>
          )}
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span>Review window</span>
            <Select value={String(view.settings.reviewMinutes)} onValueChange={(v) => s.mutate({ reviewMinutes: Number(v), autoSend: view.settings.autoSend })}>
              <SelectTrigger className="h-8 w-24 text-xs" aria-label="Review window">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[15, 30, 60, 120, 240].map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n < 60 ? `${n} min` : `${n / 60} h`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <label className="flex items-center gap-1.5">
              Send by itself
              <Switch checked={view.settings.autoSend} onCheckedChange={(v) => s.mutate({ reviewMinutes: view.settings.reviewMinutes, autoSend: v })} />
            </label>
          </div>
          <p className="text-[11px] text-muted-foreground">Goes only when they're offline and outside their quiet hours. Never includes your notes or Cleo's analysis.</p>
        </div>
      )}
    </div>
  );
}
