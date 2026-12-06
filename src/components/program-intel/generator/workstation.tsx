/**
 * Program Intelligence, laid out the way a coach works (Nov 23 2026): what you
 * want (typed or spoken to Cleo) → the program's setup → the athlete at a
 * glance → what stands out (one card per issue, facts apart from
 * interpretations) → generate, review and assign. The detailed reads and the
 * full report sit under "Evidence and full report", loaded only when opened.
 * Generate Next Program is this same page (/next-program opens it on the
 * generate step).
 *
 * Under it, the generator's own workflow: Athlete data → performance
 * analysis → programming strategy → program construction → quality audit →
 * coach review → final draft.
 *
 * Everything above the actions is read from the records on the phone (no AI):
 * who the athlete is, what the last program tells us, data quality, patterns,
 * and a recommended setup the coach can accept or change. The fast path
 * builds with the recommended strategy in one tap; "Review strategy first"
 * shows the strategy to approve or edit before anything is built. The result
 * is a hidden draft with a quality scorecard; nothing is assigned until the
 * coach does it.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ErrorState } from "@/components/loading";
import { useServerFn } from "@tanstack/react-start";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/lib/auth";
import { assignIntelDraftFn, discardIntelDraftFn, queueIntelJobFn, programIntelAiAccessFn, renameIntelProgramFn, retryIntelJobFn } from "@/lib/program-intel/intel.functions";
import { generatedProgramOutcomes } from "@/lib/program-intel/outcomes";
import { blockStructure, findConflicts, horizonFor, redistribution, setupHorizon, type GenerationSetup, type SetupField } from "@/lib/program-intel/recommend";
import { DEFAULT_PROGRAM_WEEKS, MAX_PROGRAM_WEEKS } from "@/lib/program-intel/horizon";
import { MAX_PROGRAM_DIRECTION_CHARS } from "@/lib/program-intel/direction-limits";
import type { Strategy } from "@/lib/program-intel/generator-schemas";
import type { Brain } from "@/lib/program-intel/types";
import { useBrainOverride, useGeneratorIntel, useIntelJobs, useIntelRecords, useJobContext, useObservations, useSaveEquipmentProfile, useSaveLongTermGoal, type IntelJob } from "../use-program-intel";
import { DraftView, PipelineProgress } from "./draft-view";
import { ContextInspector } from "./inspector";
import { OutcomesCard } from "./outcomes-card";
import { DataQualityCard, DevelopmentCard, PatternsCard, ProgramReviewCard } from "./overview";
import { AdvancedControls, ConflictsCard, EquipmentSheet, SetupCard } from "./setup";
import { StrategyReview } from "./strategy-view";
import { FullReport, type IntelSearch } from "../ProgramIntelligencePage";
import { CoachDirectionCard, clearDirectionDraft, readDirectionDraft } from "../workflow/coach-direction";
import { SetupSheet, SetupSummary, setupTiles } from "../workflow/setup-summary";
import { AthleteSnapshot } from "../workflow/athlete-snapshot";
import { InsightList } from "../workflow/insight-cards";
import { buildInsights } from "@/lib/program-intel/insights";
import { directionSend, runInstructions, sameInstructions, type DirectionStage } from "@/lib/program-intel/direction-send";
import { useCleoAccess } from "@/hooks/use-cleo-access";
import { EditWithAiSheet } from "@/components/program-ai/edit-with-ai";
import { cn } from "@/lib/utils";
import { isCoachConsentMessage } from "@/lib/ai-consent/consent";
import { GeneralProgramDraft } from "./general-program-draft";

const HISTORY = { kind: "history" } as const;

const REPORT_DEFAULT: IntelSearch = { scope: "program", from: "", to: "", tab: "summary" };

/**
 * prefill: what Adjust program handed over ("rebuild the next 12 weeks…"): the coach's words as notes, and the weeks / days it read from them.
 * reportSearch: the full report's period and tab (Program Intelligence's address); a tab other than the summary opens the report.
 */
export function NextProgramWorkstation({ clientId, prefill, reportSearch }: { clientId: string; prefill?: { notes?: string; weeks?: number; days?: number; duration?: "goal" }; reportSearch?: IntelSearch }) {
  const { viewOnly, role } = useAuth();
  if (!viewOnly && role === "coach") {
    return (
      <>
        <PageHeader title="Program Intelligence" backTo={`/admin/clients/${clientId}?tab=training`} backLabel="Training" />
        <div className="space-y-4 p-4">
          <p className="text-sm text-muted-foreground">Review your athlete’s programming here. Build your own program in Training, or use Cleo to refine an existing plan.</p>
          <FullReport clientId={clientId} search={reportSearch ?? REPORT_DEFAULT} />
        </div>
      </>
    );
  }
  return <AdminProgramWorkstation clientId={clientId} prefill={prefill} reportSearch={reportSearch} />;
}

function AdminProgramWorkstation({ clientId, prefill, reportSearch }: { clientId: string; prefill?: { notes?: string; weeks?: number; days?: number; duration?: "goal" }; reportSearch?: IntelSearch }) {
  const { viewOnly, role } = useAuth();
  const cleo = useCleoAccess();
  // The run's inspector (models, prompts, calls) is AI infrastructure: the admin's, never a coach's.
  const canInspect = role === "admin";
  const qc = useQueryClient();
  const navigate = useNavigate();
  const records = useIntelRecords(clientId, HISTORY);
  const brain = useBrainOverride(clientId);
  const intel = useGeneratorIntel(records.data, brain.override);
  const jobs = useIntelJobs(clientId);
  const observations = useObservations(clientId);
  const saveEquipment = useSaveEquipmentProfile(clientId);
  const saveGoal = useSaveLongTermGoal(clientId);
  const queue = useServerFn(queueIntelJobFn);
  const retry = useServerFn(retryIntelJobFn);
  const assign = useServerFn(assignIntelDraftFn);
  const discard = useServerFn(discardIntelDraftFn);
  const rename = useServerFn(renameIntelProgramFn);
  const [setup, setSetup] = useState<GenerationSetup | null>(null);
  const [edited, setEdited] = useState<Set<SetupField>>(new Set());
  const editedRef = useRef(edited);
  editedRef.current = edited;
  const [privacySafe, setPrivacySafe] = useState(false);
  const [busy, setBusy] = useState(false);
  const checkAiAccess = useServerFn(programIntelAiAccessFn);
  const accessKey = ["program-intel-ai-access", clientId] as const;
  const access = useQuery({
    queryKey: accessKey,
    queryFn: () => checkAiAccess({ data: { clientId } }),
    enabled: !viewOnly && !!clientId,
    staleTime: 0,
  });
  const recordAccessLimited = access.data?.allowed === false;
  const recordAccessReady = access.data?.allowed === true;
  const [equipmentOpen, setEquipmentOpen] = useState(false);
  const [inspecting, setInspecting] = useState<IntelJob | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  // Adjust program on the program they're on now (the instructions box's "change the current program")
  const [adjust, setAdjust] = useState<{blockId:string;text:string}|null>(null);
  const [draftAdjust, setDraftAdjust] = useState<{blockId:string;title:string}|null>(null);
  const [reportOpen, setReportOpen] = useState(() => !!reportSearch && reportSearch.tab !== "summary");
  const generateRef = useRef<HTMLElement | null>(null);
  const [actionVisible, setActionVisible] = useState(false);
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const update = () => {
      const el = document.activeElement;
      setTyping(el instanceof HTMLElement && (el.matches("input, textarea, [contenteditable=true]") || !!el.closest("[contenteditable=true]")));
    };
    const blur = () => window.requestAnimationFrame(update);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", blur);
    return () => { document.removeEventListener("focusin", update); document.removeEventListener("focusout", blur); };
  }, []);
  useEffect(() => {
    const el = document.querySelector<HTMLElement>('[data-direction-send="generate"]') ?? generateRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setActionVisible(entry.isIntersecting), { rootMargin: "-60px 0px -160px 0px", threshold: 0 });
    observer.observe(el);
    return () => observer.disconnect();
  }, [!!intel, !!setup, jobs.data]);
  // /next-program opens on the generate step
  useEffect(() => {
    if (!prefill && reportSearch) return;
    const t = window.setTimeout(() => generateRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 400);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The recommendation follows the records (and the framework); what the coach changed stays theirs.
  useEffect(() => {
    if (!intel) return;
    setSetup((prev) => {
      const rec = intel.recommendation.setup;
      if (!prev) return rec;
      const next = { ...rec } as any;
      for (const k of editedRef.current) next[k] = (prev as any)[k];
      if (!editedRef.current.has("blocks") && editedRef.current.has("weeks")) {
        const hz = setupHorizon(next, intel.ctx);
        next.blocks = blockStructure(next.brain, next.weeks, hz.deadline?.kind === "meet" ? hz.deadline.week : null);
      }
      return next;
    });
  }, [intel]);

  const change = <K extends SetupField>(field: K, value: GenerationSetup[K]) => {
    setSetup((s) => {
      if (!s || !intel) return s;
      const next = { ...s, [field]: value } as GenerationSetup;
      const ed = editedRef.current;
      // Keep coach-owned block lengths intact; resize only the recommended structure.
      if ((field === "weeks" || field === "startDate" || field === "meetDate" || field === "brain") && !ed.has("blocks")) {
        const hz = setupHorizon(next, intel.ctx);
        next.blocks = blockStructure(next.brain, next.weeks, hz.deadline?.kind === "meet" ? hz.deadline.week : null);
      }
      if (field === "daysPerWeek" && !ed.has("trainingDays") && next.trainingDays.length !== next.daysPerWeek) {
        const pool = intel.ctx.schedule.committedDays.length === next.daysPerWeek ? intel.ctx.schedule.committedDays : intel.ctx.schedule.observedWeekdays.length === next.daysPerWeek ? intel.ctx.schedule.observedWeekdays : [];
        next.trainingDays = pool;
      }
      return next;
    });
    // a setting put back to the recommendation is no longer the coach's change
    const same = intel ? JSON.stringify(intel.recommendation.setup[field]) === JSON.stringify(value) : false;
    setEdited((e) => {
      const n = new Set(e);
      if (same) n.delete(field);
      else n.add(field);
      return n;
    });
  };
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current || !setup || !intel || !prefill) return;
    prefilled.current = true;
    if (prefill.notes?.trim()) change("coachNotes", prefill.notes.trim());
    // "Create the next program based on the goal timeline" / "Build the remaining 17 weeks until Nationals" / "a 6-week block"
    if (prefill.duration === "goal") {
      change("durationMode", "goal");
      change("weeks", horizonFor(intel.ctx, "goal", null, setup.startDate).weeks);
    } else if (prefill.weeks && prefill.weeks >= 1 && prefill.weeks <= MAX_PROGRAM_WEEKS) {
      change("durationMode", prefill.weeks === DEFAULT_PROGRAM_WEEKS ? "default" : "custom");
      change("weeks", prefill.weeks);
    }
    if (prefill.days && prefill.days >= 1 && prefill.days <= 7) change("daysPerWeek", prefill.days);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setup, intel, prefill]);
  // what the coach typed last time and didn't generate with yet (kept on this device)
  const draftLoaded = useRef(false);
  useEffect(() => {
    if (draftLoaded.current || !setup || !intel || prefill?.notes) return;
    draftLoaded.current = true;
    const d = readDirectionDraft(clientId);
    if (d.trim() && !setup.coachNotes.trim()) change("coachNotes", d);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setup, intel]);
  const setBrain = (b: Brain) => {
    brain.set.mutate(b === intel?.classification.auto ? null : b, { onError: (e: any) => toast.error(e?.message ?? "Couldn't save") });
    setEdited((e) => {
      const n = new Set(e);
      if (b === intel?.classification.auto) n.delete("brain");
      else n.add("brain");
      return n;
    });
  };
  const resetSetup = () => {
    setEdited(new Set());
    if (intel) setSetup(intel.recommendation.setup);
    if (brain.override) brain.set.mutate(null);
  };

  const conflicts = useMemo(() => {
    if (!intel || !setup) return [];
    const lookup = (r: { id: string | null; name: string }) => (r.id ? intel.exercises.get(r.id) : undefined) ?? { name: r.name, equipment: null };
    return findConflicts(setup, intel.ctx, intel.recommendation.baseline, lookup, intel.recommendation.setup);
  }, [intel, setup]);
  const red = useMemo(() => (intel && setup ? redistribution(setup, intel.recommendation.baseline) : null), [intel, setup]);
  const blockers = conflicts.filter((c) => c.severity === "blocker");
  // where an assigned program goes: after the one running now, aligned to the deadline on file
  const assignPlan = useMemo(() => {
    if (!intel) return undefined;
    const h = horizonFor(intel.ctx, "goal");
    return { start: h.start, currentEnd: intel.ctx.schedule.currentEnd ?? null, deadline: h.deadline ? { name: h.deadline.name, date: h.deadline.date } : null };
  }, [intel]);

  const approved = useMemo(
    () => (observations.data ?? []).filter((o) => (o.status === "approved" || o.status === "corrected") && o.kind !== "decision").map((o) => ({ statement: o.corrected_statement ?? o.statement, date: o.reviewed_at?.slice(0, 10) ?? o.created_at.slice(0, 10), category: o.category })),
    [observations.data],
  );
  const insights = useMemo(() => (intel ? buildInsights(intel, approved) : []), [intel, approved]);
  const tiles = useMemo(() => (intel && setup ? setupTiles(intel, setup, edited, conflicts) : []), [intel, setup, edited, conflicts]);
  const addToNotes = (line: string) => {
    if (!setup) return;
    const t = setup.coachNotes.trim();
    if (t.includes(line)) return;
    const next = t ? `${t}\n${line}` : line;
    if (next.length > MAX_PROGRAM_DIRECTION_CHARS) {
      toast.error("Instructions are too long to add this item. Edit the existing notes first.");
      return;
    }
    change("coachNotes", next);
    toast.success("Added to your instructions");
  };
  const all = jobs.data ?? [];
  const consumed = new Set(all.filter((j) => j.kind === "generate" && j.strategy_job_id).map((j) => j.strategy_job_id as string));
  const activeGenerate = all.find((j) => j.kind === "generate" && ["pending", "running", "error", "ready"].includes(j.status)) ?? null;
  const activeStrategy = activeGenerate ? null : all.find((j) => j.kind === "strategy" && ["pending", "running", "error", "ready"].includes(j.status) && !consumed.has(j.id)) ?? null;
  // a run that finishes (or stops) while the coach is watching says so, with a way straight to it
  const seen = useRef(new Map<string, string>());
  useEffect(() => {
    for (const j of [activeGenerate, activeStrategy]) {
      if (!j) continue;
      const before = seen.current.get(j.id);
      seen.current.set(j.id, j.status);
      if (before !== "pending" && before !== "running") continue;
      if (j.status === "ready") {
        const blockId: string | undefined = j.result?.blockIds?.[0];
        if (j.kind === "generate" && blockId)
          toast.success("The program is ready", {
            description: "Hidden from the client until you assign it.",
            action: { label: "Open it", onClick: () => void navigate({ to: "/admin/blocks/$blockId", params: { blockId } }) },
            duration: 12_000,
          });
        else toast.success(j.kind === "strategy" ? "The strategy is ready to review" : "The program is ready", { duration: 8_000 });
        document.querySelector<HTMLElement>('[data-testid="gen-scorecard"], [data-testid="gen-strategy"]')?.scrollIntoView({ behavior: "smooth", block: "start" });
      } else if (j.status === "error") toast.error("The run stopped", { description: "What happened is on the card, with Try again.", duration: 8_000 });
    }
  }, [activeGenerate, activeStrategy, navigate]);
  const earlier = all.filter((j) => j.kind === "generate" && j !== activeGenerate && j.status !== "discarded");
  const strategyCtx = useJobContext(activeStrategy?.status === "ready" ? activeStrategy.id : null);
  const assigned = all.filter((j) => j.kind === "generate" && j.status === "assigned");
  const outcomes = useMemo(() => (records.data ? generatedProgramOutcomes(records.data, assigned as any) : []), [records.data, assigned]);
  const recordedKeys = useMemo(() => new Set((observations.data ?? []).map((o) => o.finding_key ?? "").filter((k) => k.startsWith("outcome:"))), [observations.data]);

  const refresh = async (): Promise<void> => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["program-intel-jobs", clientId] }),
      qc.invalidateQueries({ queryKey: ["program-intel-records", clientId] }),
      qc.invalidateQueries({ queryKey: ["program-intel-observations", clientId] }),
      qc.invalidateQueries({ queryKey: ["client-training-schedule", clientId] }),
      qc.invalidateQueries({ queryKey: ["client-schedule", clientId] }),
      qc.invalidateQueries({ queryKey: ["intel-ready-drafts", clientId] }),
    ]);
  };
  // One action at a time, guarded before the first await, and busy until the jobs
  // list has the new run on it: Generate, Approve and Assign were tappable again in
  // the moment between the server answering and the list catching up.
  const runningRef = useRef(false);
  const run = async (fn: () => Promise<unknown>, ok?: string): Promise<boolean> => {
    if (runningRef.current) return false;
    runningRef.current = true;
    setBusy(true);
    try {
      await fn();
      if (ok) toast.success(ok);
      await refresh().catch(() => undefined);
      return true;
    } catch (e: any) {
      const message = e?.message ?? "That didn't work";
      if (isCoachConsentMessage(message)) {
        qc.setQueryData(accessKey, { allowed: false });
      } else {
        toast.error(message);
      }
      return false;
    } finally {
      runningRef.current = false;
      setBusy(false);
    }
  };
  const renameProgram = (jobId: string) => (name: string) => run(() => rename({ data: { jobId, name } }), "Renamed");
  type RunExtra = { engine?: "history"; strategy?: Strategy; strategyJobId?: string; setup?: GenerationSetup; edited?: string[] };
  const queueRun = (kind: "strategy" | "generate", extra: RunExtra = {}) => {
    const runSetup = extra.setup ?? setup!;
    return queue({
      data: {
        clientId,
        kind,
        scope: { kind: "history" },
        brain: runSetup.brain,
        options: { setup: runSetup, ...(extra.engine ? { engine: extra.engine } : {}), edited: extra.edited ?? [...edited], ...(extra.strategy ? { strategy: extra.strategy, strategyJobId: extra.strategyJobId } : {}), dataHash: intel?.dataHash },
        privacySafe: extra.engine === "history" ? false : privacySafe,
      },
    }).then((r) => {
      // the instructions are on the run now: the draft on this phone is done with. A run started
      // from older words (an approved strategy keeps what it was written with) leaves the new ones kept.
      if (!extra.engine && sameInstructions(runSetup.coachNotes, setup?.coachNotes)) clearDirectionDraft(clientId);
      return r;
    });
  };
  const start = (kind: "strategy" | "generate", extra: RunExtra = {}, ok?: string) =>
    run(() => queueRun(kind, extra), ok ?? (kind === "strategy" ? "Writing the strategy. You can leave; it keeps going." : "Building the program. You can leave; it keeps going."));

  if (viewOnly || role !== "admin")
    return (
      <>
        <PageHeader title="Program Intelligence" backTo={`/admin/clients/${clientId}?tab=training`} backLabel="Training" />
        <div className="p-4 text-sm text-muted-foreground">Automatic program generation is available to admins only.</div>
      </>
    );

  const name = records.data?.client.full_name ?? "";
  const running = (j: IntelJob | null) => !!j && (j.status === "pending" || j.status === "running");
  const busyRun = running(activeGenerate) || running(activeStrategy);
  // where the generate step stands: setup → (strategy) → build → review → assigned
  const editToday = intel?.ctx.today ?? "";
  const assignedBlocks = intel?.prevRec?.blocks.filter(b=>b.client_visible!==false && !b.archived && b.start_date && !/draft|archived|completed/i.test(b.status??"")) ?? [];
  const currentEditBlockId = assignedBlocks.find(b=>b.start_date!<=editToday && (!b.end_date || b.end_date>=editToday))?.id ?? assignedBlocks.find(b=>b.start_date!>editToday)?.id;
  const openCurrentEdit = currentEditBlockId ? (text:string)=>setAdjust({blockId:currentEditBlockId,text}) : undefined;
  const stage: "setup" | "strategy" | "building" | "review" = activeGenerate?.status === "ready" ? "review" : activeGenerate ? "building" : activeStrategy ? "strategy" : "setup";
  const STEPS: Array<[typeof stage, string]> = [["setup", "Set up"], ["strategy", "Strategy"], ["building", "Build"], ["review", "Review"]];
  const stepAt = STEPS.findIndex(([k]) => k === stage);
  // what Send does with the instructions right now (direction-send.ts)
  const directionStage: DirectionStage = running(activeGenerate)
    ? "building"
    : activeGenerate?.status === "ready"
      ? "draft_ready"
      : activeGenerate?.status === "error"
        ? "draft_error"
        : running(activeStrategy)
          ? "strategy_running"
          : activeStrategy?.status === "ready"
            ? "strategy_ready"
            : activeStrategy?.status === "error"
              ? "strategy_error"
              : "setup";
  const directionJob = activeGenerate ?? activeStrategy;
  const sendInfo = !recordAccessReady ? { action: null, label: "", hint: recordAccessLimited ? "Notes saved on this device." : "Checking client access…" } : setup ? directionSend({ stage: directionStage, notes: setup.coachNotes, used: runInstructions(directionJob), blocked: blockers.length > 0, cleo }) : null;
  const historyAvailable = !!intel?.prev?.coverage.loggedSets;
  const useInternalFirst = recordAccessLimited && !!intel?.firstProgram;
  const useHistory = recordAccessLimited && (historyAvailable || useInternalFirst);
  const buildDisabled = (!recordAccessReady && !useHistory) || busy || blockers.length > 0 || busyRun || !jobs.data;
  const buildNext = () => { if (!buildDisabled) void start("generate", useHistory ? { engine: "history" } : {}).then(ok => { if (ok) toRun(); }); };
  const strategyStale = !!activeStrategy && activeStrategy.status === "ready" && !!setup?.coachNotes.trim() && !sameInstructions(setup.coachNotes, runInstructions(activeStrategy));
  const toRun = () => window.setTimeout(() => generateRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 150);
  const rewriteStrategy = (ok = "Writing a new strategy") =>
    activeStrategy ? run(async () => { await discard({ data: { jobId: activeStrategy.id } }); await queueRun("strategy"); }, ok) : Promise.resolve(false);
  const sendDirection = async () => {
    const who = cleo ? "Cleo's" : "It's";
    let ok = false;
    switch (sendInfo?.action) {
      case "strategy":
        ok = await start("strategy", {}, `Sent. ${who} writing the strategy with your instructions. You can leave; it keeps going.`);
        break;
      case "rewrite":
        ok = await rewriteStrategy(`Sent. ${who} rewriting the strategy with your instructions.`);
        break;
      case "rebuild":
        ok = await start("generate", {}, "Sent. Building a new draft with your instructions. The last one is under Earlier programs.");
        break;
      case "restart": {
        const stopped = directionJob;
        if (!stopped) return;
        ok = await run(async () => { await discard({ data: { jobId: stopped.id } }); await queueRun(stopped.kind === "strategy" ? "strategy" : "generate"); }, "Sent. Starting over with your instructions.");
        break;
      }
      default:
        return;
    }
    if (ok) toRun();
  };
  return (
    <>
      <PageHeader title="Program Intelligence" subtitle={name || undefined} backTo={`/admin/clients/${clientId}?tab=training`} backLabel="Training" />
      <div className="mx-auto w-full min-w-0 max-w-4xl space-y-2 p-3 pb-24 sm:space-y-3 sm:p-6" data-testid="next-program-workstation">
        {records.isLoading || !intel || !setup ? (
          records.isError ? (
            <Card className="space-y-2 p-4 text-sm">
              <div className="font-semibold text-destructive">Couldn't read this client's records</div>
              <div className="text-xs text-muted-foreground">{(records.error as Error)?.message}</div>
              <Button size="sm" variant="outline" onClick={() => records.refetch()}>Try again</Button>
            </Card>
          ) : (
            <div className="space-y-3">
              <Skeleton className="h-40 rounded-2xl" />
              <Skeleton className="h-28 rounded-2xl" />
              <Skeleton className="h-64 rounded-2xl" />
            </div>
          )
        ) : (
          <>
            {/* a run under way or a draft waiting: said first, the detail is in step 5 */}
            {(busyRun || activeGenerate?.status === "ready" || activeGenerate?.status === "error" || activeStrategy?.status === "ready") && (
              <button
                type="button"
                onClick={() => generateRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
                className="flex w-full items-center gap-2 rounded-xl border border-border bg-card px-3 py-2.5 text-left text-sm"
                data-workflow-status={stage}
              >
                {busyRun ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <Check className="h-4 w-4 shrink-0 text-success" />}
                <span className="min-w-0 flex-1 truncate">
                  {running(activeGenerate) ? "Building the program…" : running(activeStrategy) ? "Writing the strategy…" : activeGenerate?.status === "ready" ? "A draft is ready to review" : activeGenerate?.status === "error" ? "The last run stopped" : "The strategy is ready to review"}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">Go to it ↓</span>
              </button>
            )}

            {/* Setup first; detailed analysis is available without blocking the generation action. */}
            <details open={stage !== "review"} className={stage === "review" ? "rounded-xl border border-border p-3" : ""}><summary className={stage === "review" ? "cursor-pointer text-sm font-medium" : "hidden"}>Program setup & coaching instructions</summary><div className="space-y-3">
            <SetupSummary tiles={tiles} setup={setup} editedCount={edited.size} onEdit={() => setSetupOpen(true)} onReset={resetSetup} />
            {conflicts.length > 0 && <ConflictsCard conflicts={conflicts} />}


            <CoachDirectionCard
              intel={intel}
              clientId={clientId}
              value={setup.coachNotes}
              onChange={(v) => change("coachNotes", v)}
              onAdjustCurrent={openCurrentEdit}
              send={stage === "setup" ? { action: null, label: "", hint: useInternalFirst ? "Builds a starter draft from saved goals, schedule and equipment without external AI. Review the draft and your notes before assigning. For AI drafting, the client must allow it in Account → Privacy & data." : useHistory ? "Uses the previous program and logged results internally. Notes and restrictions are for your review, not AI instructions. Any restrictions require review before assignment." : recordAccessLimited ? "Client AI permission is unavailable. Ask the client to check Account → Privacy & data, then refresh access." : "Review the finished draft before assigning." } : sendInfo}
              primary={stage === "setup" ? { label: useHistory ? "Generate internal draft" : intel.firstProgram ? "Generate first program" : "Generate next program", disabled: buildDisabled, onClick: buildNext } : undefined}
              options={stage === "setup" ? (
                <>
                  {jobs.isError && !jobs.data && <ErrorState error={jobs.error} what="earlier runs" size="inline" onRetry={() => jobs.refetch()} retrying={jobs.isFetching} />}
                  {blockers.length > 0 && <p className="text-xs text-destructive">Resolve setup conflicts first.</p>}
                  {recordAccessLimited ? (
                    <details className="space-y-1" data-testid="gen-consent-fallback"><summary className="min-h-11 cursor-pointer py-3 text-xs text-muted-foreground">More options</summary>
                      {canInspect ? <GeneralProgramDraft key={clientId} /> : <p className="text-sm text-muted-foreground">You can build a general program manually, or ask an admin to draft one.</p>}
                      <Button variant="ghost" className="min-h-11 w-full" disabled={access.isFetching} onClick={() => void access.refetch()}>Refresh client-record access</Button>
                    </details>
                  ) : (
                    <>
                      {!recordAccessReady && <p className="text-xs text-muted-foreground">{access.isError ? "Could not check client access." : "Checking client access…"}</p>}
                      {access.isError && <Button variant="outline" className="min-h-11 w-full" onClick={() => void access.refetch()}>Refresh access</Button>}
                      <details className="group text-xs text-muted-foreground">
                        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between [&::-webkit-details-marker]:hidden">More options <ChevronDown className="h-4 w-4 group-open:rotate-180" /></summary>
                        <Button variant="outline" className="min-h-11 w-full" disabled={!recordAccessReady || buildDisabled} onClick={() => start("strategy").then(ok => { if (ok) toRun(); })} data-testid="gen-review-first">Review strategy first</Button>
                        <label className="mt-3 flex items-start gap-2"><Switch checked={privacySafe} onCheckedChange={setPrivacySafe} aria-label="Privacy-safe" /><span>Remove identifying details. Client AI permission is still required.</span></label>
                      </details>
                    </>
                  )}
                </>
              ) : undefined}
              sending={busy}
              onSend={() => void sendDirection()}
            />
            </div></details>


            {/* 5. Generate, review, assign */}
            <section ref={generateRef} className="scroll-mt-20 space-y-3" data-workflow-section="generate">
              {stage !== "setup" && <Card className="min-w-0 space-y-2 p-3 sm:p-4" data-testid="gen-actions">
                <h2 className="text-base font-semibold">{stage === "review" ? "Review your program" : "Program progress"}</h2>
                <ol className="grid grid-cols-4 gap-1" aria-label="Steps" data-generate-steps>
                  {STEPS.map(([k, label], i) => (
                    <li key={k} className="min-w-0">
                      <div className={cn("h-1 rounded-full", i < stepAt ? "bg-success" : i === stepAt ? "bg-foreground" : "bg-muted")} />
                      <div className={cn("mt-1 truncate text-[11px]", i === stepAt ? "font-semibold text-foreground" : "text-muted-foreground")}>{label}</div>
                    </li>
                  ))}
                </ol>
              </Card>}

              {activeGenerate && (running(activeGenerate) || activeGenerate.status === "error") && (
                <PipelineProgress job={activeGenerate} busy={busy} onRetry={() => run(() => retry({ data: { jobId: activeGenerate.id } }), "Picking up where it stopped")} onDiscard={() => run(() => discard({ data: { jobId: activeGenerate.id } }), "Discarded")} />
              )}
              {activeGenerate?.status === "ready" && (
                <DraftView
                  job={activeGenerate}
                  records={records.data}
                  today={intel.ctx.today}
                  busy={busy}
                  onInspect={canInspect ? () => setInspecting(activeGenerate) : undefined}
                  plan={assignPlan} onAssign={(startDate, ack, allowOverlap) => run(() => assign({ data: { jobId: activeGenerate.id, startDate, acknowledgeAudit: ack, allowOverlap } }), "Assigned to the client")}
                  onDiscard={() => run(() => discard({ data: { jobId: activeGenerate.id } }), "Draft discarded")}
                  onRename={renameProgram(activeGenerate.id)}
                  onImproveDraft={(blockId,title)=>setDraftAdjust({blockId,title})}
                />
              )}
              {activeStrategy && (running(activeStrategy) || activeStrategy.status === "error") && (
                <PipelineProgress job={activeStrategy} busy={busy} onRetry={() => run(() => retry({ data: { jobId: activeStrategy.id } }), "Picking up where it stopped")} onDiscard={() => run(() => discard({ data: { jobId: activeStrategy.id } }), "Discarded")} />
              )}
              {activeStrategy?.status === "ready" && activeStrategy.result?.strategy && (
                strategyCtx.isLoading ? (
                  <Skeleton className="h-40 rounded-2xl" />
                ) : (
                  <StrategyReview
                    strategy={activeStrategy.result.strategy}
                    busy={busy}
                    onApprove={(s) => start("generate", { strategy: s, strategyJobId: activeStrategy.id, setup: strategyCtx.data?.setup ?? setup, edited: strategyCtx.data?.edited ?? [...edited] })}
                    onRegenerate={() => void rewriteStrategy(strategyStale ? "Rewriting the strategy with your instructions" : "Writing a new strategy")}
                    onDiscard={() => run(() => discard({ data: { jobId: activeStrategy.id } }), "Strategy discarded")}
                    staleInstructions={strategyStale}
                  />
                )
              )}
              {earlier.length > 0 && (
                <details className="rounded-2xl border border-border bg-card px-4 py-3 text-sm" data-testid="gen-earlier">
                  <summary className="cursor-pointer select-none font-medium">Earlier programs generated ({earlier.length})</summary>
                  <div className="mt-3 space-y-2">
                    {earlier.map((j) => (
                      <DraftView key={j.id} job={j} records={records.data} today={intel.ctx.today} busy={busy} onInspect={canInspect ? () => setInspecting(j) : undefined} plan={assignPlan} onAssign={(startDate, ack, allowOverlap) => run(() => assign({ data: { jobId: j.id, startDate, acknowledgeAudit: ack, allowOverlap } }), "Assigned to the client")} onDiscard={() => run(() => discard({ data: { jobId: j.id } }), "Draft discarded")} onRename={renameProgram(j.id)} onImproveDraft={(blockId,title)=>setDraftAdjust({blockId,title})} />
                    ))}
                  </div>
                </details>
              )}
            </section>



            <AthleteSnapshot intel={intel} />
            <InsightList insights={insights} onAdd={addToNotes} onReviewCurrent={openCurrentEdit} notes={setup.coachNotes} extra={<OutcomesCard clientId={clientId} outcomes={outcomes} recordedKeys={recordedKeys} />} />

            {/* Evidence: the detailed reads and the full report, mounted only when opened */}
            <section className="rounded-2xl border border-border bg-card" data-workflow-section="evidence">
              <button type="button" onClick={() => setReportOpen((v) => !v)} aria-expanded={reportOpen} className="flex min-h-[52px] w-full items-center gap-2 px-4 py-2 text-left" data-evidence-toggle>
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-semibold">Evidence and full report</span>
                  <span className="block text-xs text-muted-foreground">Full analytics, program history and supporting evidence</span>
                </span>
                <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", reportOpen && "rotate-180")} />
              </button>
              {reportOpen && (
                <div className="space-y-3 border-t border-border p-3">
                  {!intel.firstProgram && <DevelopmentCard intel={intel} clientId={clientId} />}
                  <ProgramReviewCard intel={intel} />
                  <DataQualityCard intel={intel} />
                  <PatternsCard intel={intel} />
                  <FullReport
                    clientId={clientId}
                    search={reportSearch ?? REPORT_DEFAULT}
                    onSearch={reportSearch ? (next) => void navigate({ to: "/admin/client-programs/$clientId/intelligence", params: { clientId }, search: next as any, replace: true }) : undefined}
                  />
                </div>
              )}
            </section>

            {!actionVisible && !typing && !setupOpen && !equipmentOpen && adjust == null && !draftAdjust && !inspecting && (
              <div data-viewport-pinned data-program-mobile-action className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--mobile-bar-top)+8px)] z-40 px-3 md:hidden">
                <Button className="pointer-events-auto mx-auto flex min-h-12 w-full max-w-md shadow-lg" variant="default" disabled={stage === "setup" && buildDisabled} onClick={() => { if (stage === "setup") buildNext(); else generateRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }}>
                  {stage !== "setup" ? "View program progress" : useHistory ? "Generate internal draft" : intel.firstProgram ? "Generate first program" : "Generate next program"}{stage !== "setup" && <ChevronDown className="ml-2 h-4 w-4 shrink-0" />}
                </Button>
              </div>
            )}
            <SetupSheet open={setupOpen} onOpenChange={setSetupOpen}>
              <SetupCard intel={intel} setup={setup} edited={edited} onChange={change} onBrain={setBrain} onReset={resetSetup} redistribution={red} onEditEquipment={() => setEquipmentOpen(true)} onSaveGoal={async (g) => { await saveGoal.mutateAsync(g); }} />
              <AdvancedControls intel={intel} setup={setup} edited={edited} onChange={change} />
              <ConflictsCard conflicts={conflicts} />
            </SetupSheet>
            {adjust != null && (
              <EditWithAiSheet key={adjust.blockId} open onOpenChange={(o) => { if (!o) setAdjust(null); }} target={{ kind: "client", clientId, focusBlockId: adjust.blockId }} title={name ? name + " · assigned program" : "Current program"} initialText={adjust.text} onApplied={refresh} />
            )}
            {draftAdjust && (
              <EditWithAiSheet key={draftAdjust.blockId} open onOpenChange={(o)=>{if(!o)setDraftAdjust(null);}} target={{kind:"client",clientId,focusBlockId:draftAdjust.blockId}} title={draftAdjust.title+" · unassigned draft"} initialText="" onApplied={refresh} />
            )}
            {equipmentOpen && <EquipmentSheet open={equipmentOpen} onOpenChange={setEquipmentOpen} intel={intel} saving={saveEquipment.isPending} onSave={(p) => saveEquipment.mutateAsync(p)} />}
            {canInspect && <ContextInspector open={!!inspecting} onOpenChange={(v) => !v && setInspecting(null)} job={inspecting} />}
          </>
        )}
      </div>
    </>
  );
}
