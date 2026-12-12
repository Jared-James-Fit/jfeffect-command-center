/**
 * The client's Training tab (admin / coach): one place to build, assign and
 * adjust their training, nothing else.
 *
 *   Program   what's running (week, next workout, done so far), what needs
 *             the coach (workouts with no date, ending with nothing after,
 *             gaps, overlaps), Edit program and one Add (library program,
 *             new block, a built block onto the calendar), the roadmap of
 *             blocks, and the program's tools in its ⋯.
 *   Schedule  the calendar (ScheduleManagerShell, coach).
 *   Setup     training days, maxes and warm-up as rows that open a sheet.
 *   Notes     what they wrote after workouts, pain first.
 *
 * Reads the same canonical schedule as the client's own calendar
 * (useClientTrainingSchedule), so a finished block never shows as running.
 *
 * Plan quality follows the current program and performance (the same strip as Nutrition and Cardio: the program's
 * design score, how it's followed, Optimize with Cleo), and Cleo docks beside the
 * tab (Adjust program's engine: proposals with a tick per change, nothing applied
 * until the coach applies it), so the coach never leaves the tab to change it.
 */
import { PlanEventTimeline } from "@/components/clients/plan-event-timeline";
import { plansOnDate } from "@/lib/plan-event-timeline";
import { useCleoHandoff } from "@/lib/cleo-handoff";
import { EquipmentManager, equipmentSummaryLine } from "@/components/equipment/equipment-manager";
import { useAthleteEquipment } from "@/lib/equipment/equipment-queries";
import { Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import {
  AlertTriangle, Archive, Trash2, BookOpen, CalendarDays, CalendarPlus, ChevronDown, ChevronRight,
  Download, Dumbbell, Flame, FlagOff, HeartPulse, FilePlus2, Layers, LineChart, Loader2, Medal, MoreHorizontal, Pencil, PenLine, Plus, SlidersHorizontal, Trophy, Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { createBlock } from "@/lib/pl-programs";
import { listClientMaxes } from "@/lib/pl-maxes";
import { supabase } from "@/integrations/supabase/client";
import { blockNameParts } from "@/lib/training-roadmap";
import { todayISO, formatRange, type ScheduleBlock } from "@/lib/block-schedule-model";
import { useClientTrainingSchedule, clientTrainingScheduleKey, type ClientTrainingSchedule } from "@/lib/use-client-training-schedule";
import { trainingRoadmap, trainingAlerts, type TrainingAlert } from "@/lib/training-tab";
import { gapParts } from "@/lib/program-gaps";
import { useProgramGaps } from "@/components/program-gaps/use-program-gaps";
import { WEEK_DAYS, SHORT_DAY, type WeekDay } from "@/lib/training-schedule";
import { TrainingReportSheet } from "@/components/workouts/training-report-sheet";
import { CleoDock, useCleoDock, type CleoDockHandle } from "@/components/program-ai/cleo-dock";
import { PlanIntelligence, pendingReminder } from "@/components/plan-quality/plan-intelligence";
import { useCleoAccess } from "@/hooks/use-cleo-access";
import { getProgramQualityFn } from "@/lib/program-quality.functions";
import { AssignProgramDialog } from "@/components/clients/assign-program-dialog";
import { WorkoutArchiveDialog } from "@/components/clients/workout-archive-dialog";
import { DeleteProgramDialog } from "@/components/clients/delete-program-dialog";
import {
  AddNextBlockDialog, ChangeBlockDatesDialog, ChangeProgramDatesDialog, EndBlockEarlyDialog,
} from "@/components/clients/training-schedule-board";
import { TrainingScheduleCard } from "@/components/training-schedule-card";
import { useEnterClientPov, scheduledWorkoutHref } from "@/components/clients/use-enter-client-pov";
import { useServerFn } from "@tanstack/react-start";
import { getClientSchedule, rescheduleFromCommittedDays } from "@/lib/schedule-bulk.functions";
import { monthWorkoutsDone } from "@/lib/workout-peek";
import { ClientNotesCard } from "@/components/messages/client-notes-log";
import { FilmingAccountabilityCard } from "@/components/clients/filming-accountability-card";
import { GoalSummary } from "@/components/goals/goal-summary";
import { HealthCard, useHealthProfile } from "@/components/health/HealthCard";
import { CompetitionProfileEditor, profileSummary, useCompetes, useCompetitionProfile } from "@/components/athlete/competition-profile";
import { healthSummary } from "@/lib/health/health-profile";
import { useOpenIpfStatus } from "@/lib/openipf.queries";
import { openIpfSummary } from "@/lib/openipf";
import { lazyWithRetry } from "@/lib/lazy-chunk";

const ScheduleManagerShell = lazyWithRetry(() =>
  import("@/components/schedule/ScheduleManagerShell").then((m) => ({ default: m.ScheduleManagerShell })),
);
const ClientMaxesPanel = lazyWithRetry(() => import("@/components/client-maxes-panel").then((m) => ({ default: m.ClientMaxesPanel })));
const RecoveryPerformanceSection = lazyWithRetry(() => import("@/components/workouts/recovery-performance").then((m) => ({ default: m.RecoveryPerformanceSection })));
const PerformanceCard = lazyWithRetry(() => import("@/components/performance-card").then((m) => ({ default: m.PerformanceCard })));
const ClientWarmupCard = lazyWithRetry(() => import("@/components/client-warmup-card").then((m) => ({ default: m.ClientWarmupCard })));
const OpenIpfPanel = lazyWithRetry(() => import("@/components/openipf/openipf-panel").then((m) => ({ default: m.OpenIpfPanel })));

type ClientRow = {
  id: string;
  full_name?: string | null;
  committed_training_frequency?: number | null;
  committed_training_days?: string[] | null;
  [k: string]: unknown;
};

/** Element id of the schedule card; /admin/clients/$id/schedule lands here. */
export const TRAINING_SCHEDULE_ANCHOR = "schedule";
/** Element id of the client's Performance card (their training analytics, one tap away). */
export const TRAINING_ANALYTICS_ANCHOR = "analytics";
/** Element id of Athlete setup (training days, maxes): "Place them" goes there when no days are set. */
export const ATHLETE_SETUP_ANCHOR = "athlete-setup";
const TRAINING_AVAILABILITY_ANCHOR = "training-availability";

export function ClientTrainingTab({ clientId, client }: { clientId: string; client: ClientRow | null }) {
  const name = (client?.full_name as string | null) ?? null;
  const hash = useRouterState({ select: (r) => r.location.hash });
  // "Manage Schedule" and old /schedule links open the tab on the calendar;
  // Missing program data's "Add maxes" / "Set days" open it on Athlete setup.
  useEffect(() => {
    const id = hash.replace(/^#/, "");
    if (id !== TRAINING_SCHEDULE_ANCHOR && id !== ATHLETE_SETUP_ANCHOR && id !== TRAINING_AVAILABILITY_ANCHOR && id !== TRAINING_ANALYTICS_ANCHOR) return;
    const t = window.setTimeout(() => {
      document.getElementById(id)?.scrollIntoView({ block: "start" });
    }, 400);
    return () => window.clearTimeout(t);
  }, [hash]);
  const dock = useCleoDock();
  // a meeting's approved change lands in this dock's box (cleo-handoff.ts)
  useCleoHandoff(clientId, "training", dock.ask);
  const qc = useQueryClient();
  // the block Adjust program centres on: the one the program card shows (running, else next)
  const [focusId, setFocusId] = useState<string | null>(null);
  const schedule = useClientTrainingSchedule(clientId);
  const afterApply = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: programQualityKey(clientId) }),
      qc.invalidateQueries({ queryKey: clientTrainingScheduleKey(clientId) }),
      qc.invalidateQueries({ queryKey: ["client-schedule", clientId] }),
      qc.invalidateQueries({ queryKey: ["pl-blocks", clientId] }),
    ]);
  };
  return (
    <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(300px,0.65fr)] lg:items-start lg:gap-5" data-builder-page>
      <ProgramQualityStrip clientId={clientId} dock={dock} hasProgram={!!focusId} className="lg:col-span-2" />
      <ProgramCard clientId={clientId} clientName={name} hasLogin={!!client?.user_id} trainingDays={client?.committed_training_days ?? null} onFocus={setFocusId} />
      <div className="min-w-0 space-y-4">
        <TrainingAvailability client={client} />
        <div className="scroll-mt-24" id={TRAINING_ANALYTICS_ANCHOR}>
          <ClientPerformance clientId={clientId} client={client} />
        </div>
      </div>
      <section id={TRAINING_SCHEDULE_ANCHOR} aria-label="Schedule" className="min-w-0 scroll-mt-24">
        <Suspense fallback={<Card className="p-6 text-sm text-muted-foreground">Loading schedule…</Card>}>
          <ScheduleManagerShell clientId={clientId} mode="coach" />
        </Suspense>
      </section>
      <div className="min-w-0 space-y-4">
        <ClientBodyAnalytics clientId={clientId} client={client} schedule={schedule.data} />
        <GoalSummary clientId={clientId} compact hideWhenEmpty />
        <AthleteSetupCard clientId={clientId} client={client} />
        <FilmingAccountabilityCard clientId={clientId} />
        <ClientNotesCard clientId={clientId} name={name} />
      </div>
      <div className="min-w-0 space-y-4 lg:col-span-2">
        <PlanEventTimeline clientId={clientId} renderMilestone={(m) => {
          const matches = plansOnDate((schedule.data?.blocks ?? []).filter((b) => b.status_derived !== "Draft"), m.date, (b) => ({ start: b.effective_start, end: b.effective_end }));
          return schedule.isLoading ? <p>Reading program…</p> : schedule.isError ? <p>Program unavailable.</p> : matches.length ? <div className="space-y-2">{matches.map((b) => <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-2"><span>{b.name ?? "Training block"} · {b.status_derived}</span><Link to="/admin/blocks/$blockId" params={{ blockId: b.id }} className="font-medium underline">Open block</Link></div>)}<Button variant="outline" size="sm" className="w-full" onClick={() => dock.ask("Review the training for " + m.event.name + " (" + m.label + ", " + m.date + ") using the recorded blocks: " + matches.map((b) => (b.name ?? "Block") + " (block ID " + b.id + ")").join(", ") + ". Identify what is known and propose changes for review, without applying them.")}>Ask Cleo</Button></div> : <p className="text-muted-foreground">No dated block covers this milestone.</p>;
        }} />
        {schedule.data && <TrainingBlockComparison key={clientId} schedule={schedule.data} onAsk={(text) => dock.ask(text)} />}
      </div>
      {/* Cleo, docked beside the tab: Adjust program's engine on their whole program. Its one way in is
          the strip's Optimize / Ask Cleo; once that's scrolled away the closed dock shows its handle. */}
      <CleoDock
        dock={dock}
        target={{ kind: "client", clientId, focusBlockId: focusId }}
        title={name ?? "Their program"}
        onApplied={afterApply}
        scopes={["program"]}
        handle={focusId ? TRAINING_CLEO_ANCHOR : null}
      />
    </div>
  );
}

/* ─────────────────────────── Performance ─────────────────────────── */

/**
 * Their training analytics at a glance, one tap from the rest: the athlete's own Performance card
 * (the last 12 weeks, the main lift's estimated max, this month's planned workouts, the latest
 * record), opening the coach's analytics page. The month reads the Schedule's own feed and cache.
 */
function ClientBodyAnalytics({ clientId, client, schedule }: { clientId: string; client: ClientRow | null; schedule?: ClientTrainingSchedule }) {
  const navigate = useNavigate();
  const dayIds = (schedule?.workouts ?? []).filter(w => w.date === todayISO()).map(w => w.dayId);
  return (
    <Suspense fallback={<Card className="h-64 jf-skeleton bg-muted/30" aria-hidden />}>
      <RecoveryPerformanceSection clientId={clientId} accountUnit={client?.preferred_weight_unit === "kg" ? "kg" : "lb"} dayIds={dayIds} week={null}
        analyticsClientId={clientId} onOpenRecovery={() => void navigate({ to: "/admin/client-programs/$clientId/analytics", params: { clientId }, search: { view: "recovery" } as any })} />
    </Suspense>
  );
}

function ClientPerformance({ clientId, client }: { clientId: string; client: ClientRow | null }) {
  const scheduleFn = useServerFn(getClientSchedule);
  const schedule = useQuery({
    queryKey: ["client-schedule", clientId],
    enabled: !!clientId,
    staleTime: 60_000,
    queryFn: () => scheduleFn({ data: { clientId } }),
  });
  const today = todayISO();
  const month = useMemo(() => monthWorkoutsDone(schedule.data as any, today), [schedule.data, today]);
  const first = ((client?.full_name as string | null) ?? "").split(" ")[0] || null;
  return (
    <Suspense fallback={<Card className="h-[176px] jf-skeleton bg-muted/30" aria-hidden />}>
      <PerformanceCard
        clientId={clientId}
        unit={(client as any)?.preferred_weight_unit === "kg" ? "kg" : "lb"}
        month={month}
        analytics={{ to: "/admin/client-programs/$clientId/analytics", params: { clientId } }}
        emptyText={`Fills in after ${first ?? "their"}${first ? "'s" : ""} first logged workout.`}
      />
    </Suspense>
  );
}

/* ─────────────────────────── Plan quality ─────────────────────────── */

export const programQualityKey = (clientId: string) => ["program-quality", clientId] as const;
/** The strip's Cleo buttons (or the strip while it loads): the tab's one way into Cleo. */
const TRAINING_CLEO_ANCHOR = "[data-plan-intelligence='training'] [data-quality-actions], [data-plan-intelligence='training'][aria-busy]";

/** The program's design score and verdict, with Optimize and Ask opening Cleo docked beside the tab (the tab's one way in). */
function ProgramQualityStrip({ clientId, dock, hasProgram, className }: { clientId: string; dock: CleoDockHandle; hasProgram: boolean; className?: string }) {
  const read = useServerFn(getProgramQualityFn);
  const cleo = useCleoAccess();
  const q = useQuery({ queryKey: programQualityKey(clientId), queryFn: () => read({ data: { clientId } }), staleTime: 60_000 });
  const quality = q.data?.quality ?? null;
  return (
    <PlanIntelligence
      domain="training"
      clientKey={clientId}
      title="Program quality"
      quality={quality}
      loading={q.isLoading}
      error={q.error ? String((q.error as any)?.message ?? q.error) : null}
      onRetry={() => void q.refetch()}
      cleo={cleo}
      className={className}
      onOptimize={hasProgram ? (x) => dock.optimize({ domain: "training", what: "training program", quality: x }) : undefined}
      onAskCleo={hasProgram ? () => dock.ask() : undefined}
      messageClientId={clientId}
      pending={q.data?.pending ? pendingReminder("program", q.data.pending.at, { count: q.data.pending.count, cleo, onOpen: () => dock.ask() }) : null}
    />
  );
}

/* ───────────────────────────── Program ───────────────────────────── */

function ProgramCard({ clientId, clientName, hasLogin, trainingDays, onFocus }: { clientId: string; clientName: string | null; hasLogin: boolean; trainingDays: string[] | null; onFocus?: (blockId: string | null) => void }) {
  // Program Intelligence is the admin's; coaches build with the program builder
  const isAdmin = useAuth().role === "admin";
  const qc = useQueryClient();
  const placeWorkouts = useServerFn(rescheduleFromCommittedDays);
  const [placing, setPlacing] = useState(false);
  const first = clientName?.split(" ")[0] ?? null;
  const pov = useEnterClientPov();
  const { data, isLoading, isError, refetch } = useClientTrainingSchedule(clientId);
  const [addOpen, setAddOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [scheduleBlock, setScheduleBlock] = useState<{ id: string | null } | null>(null);
  const [datesFor, setDatesFor] = useState<ScheduleBlock | null>(null);
  const [datesStart, setDatesStart] = useState<string | null>(null);
  const [programDatesOpen, setProgramDatesOpen] = useState(false);
  const [endEarlyFor, setEndEarlyFor] = useState<ScheduleBlock | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [pastOpen, setPastOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [deleteFor, setDeleteFor] = useState<ScheduleBlock | null>(null);

  const blocks = useMemo(() => data?.blocks ?? [], [data?.blocks]);
  const assignmentId = data?.currentAssignmentId ?? null;
  const roadmap = useMemo(() => trainingRoadmap(blocks, assignmentId), [blocks, assignmentId]);
  const today = todayISO();
  const alerts = useMemo(
    () => trainingAlerts({ blocks, roadmap, unscheduled: data?.unscheduled ?? [], today, trainingDays }),
    [blocks, roadmap, data?.unscheduled, today, trainingDays],
  );
  // what their upcoming workouts are missing (Missing program data); dates and
  // training days are this card's own alerts and Athlete setup's
  const { byClient: gapsByClient } = useProgramGaps({ clientId });
  const gapLine = useMemo(() => {
    const g = gapsByClient.get(clientId);
    return g ? gapParts(g, { schedule: false }).join(" · ") : "";
  }, [gapsByClient, clientId]);
  const current = roadmap.current;
  const movableSequence = blocks.filter(b => b.prep_id && b.prep_id === assignmentId && b.client_visible === true && !b.archived && !b.completed_at && b.status !== 'Completed' && b.status !== 'Archived' && !!b.start_date && b.start_date >= today && (b.status_derived === 'Upcoming' || b.status_derived === 'Active'))
    .sort((a,b) => (a.sort_order ?? 2147483647) - (b.sort_order ?? 2147483647) || String(a.start_date).localeCompare(String(b.start_date)) || a.id.localeCompare(b.id));
  // What "Edit program" opens: the running block, else the next one, else a built one.
  const focus = current ?? roadmap.live[0] ?? roadmap.drafts[0] ?? null;
  const program = useMemo(() => {
    const prepId = focus?.prep_id ?? assignmentId;
    return prepId ? (data?.preps ?? []).find((p: any) => p.id === prepId) ?? null : null;
  }, [data?.preps, focus?.prep_id, assignmentId]);
  const focusWorkouts = (data?.workouts ?? []).filter((w) => w.blockId === focus?.id);
  const done = focusWorkouts.filter((w) => w.completed).length;
  const next = data?.nextWorkout ?? null;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: programQualityKey(clientId) });
    qc.invalidateQueries({ queryKey: clientTrainingScheduleKey(clientId) });
    qc.invalidateQueries({ queryKey: ["client-schedule", clientId] });
    qc.invalidateQueries({ queryKey: ["assigned-blocks", clientId] });
    qc.invalidateQueries({ queryKey: ["pl-blocks", clientId] });
    qc.invalidateQueries({ queryKey: ["my-workouts"] });
    qc.invalidateQueries({ queryKey: ["program-intel-jobs", clientId] });
  };

  const goTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  // One tap: every undated or off-schedule upcoming workout onto their training days (the same
  // engine as a schedule change; done, past and hand-placed workouts stay put).
  const placeOnTrainingDays = async () => {
    if (!(trainingDays ?? []).length) {
      toast.error(`Set ${first ?? "their"}${first ? "'s" : ""} training days first`, { description: "Their workouts go on the days you pick." });
      goTo(TRAINING_AVAILABILITY_ANCHOR);
      return;
    }
    setPlacing(true);
    try {
      const r: any = await placeWorkouts({ data: { clientId, includePinned: false } });
      refresh();
      if (r?.unplaced > 0) {
        toast.warning(`${r.unplaced} workout${r.unplaced === 1 ? "" : "s"} didn't fit`, {
          description: `A week has more workouts than ${first ?? "their"}${first ? "'s" : ""} ${(trainingDays ?? []).length} training days. Pick a date for ${r.unplaced === 1 ? "it" : "them"} in the schedule.`,
        });
        goTo(TRAINING_SCHEDULE_ANCHOR);
      } else {
        toast.success(r?.applied ? `${r.applied} workout${r.applied === 1 ? "" : "s"} on ${first ?? "their"}${first ? "'s" : ""} training days` : "Already on their training days");
      }
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't place the workouts");
    } finally {
      setPlacing(false);
    }
  };

  const alertAction = (a: TrainingAlert) => {
    if (a.kind === "hidden") return { label: "Start", run: () => setScheduleBlock({ id: a.blocks[0].id }) };
    if (a.kind === "unscheduled") return { label: placing ? "Placing…" : "Place them", run: placeOnTrainingDays };
    if (a.kind === "ends_soon") return { label: "Plan next", run: () => setAddOpen(true) };
    const target = a.kind === "gap" ? roadmap.live[1] : roadmap.live[1] ?? current;
    // a gap: the next block opens on the day after this one ends
    return target ? { label: "Fix dates", run: () => { setDatesStart(a.kind === "gap" ? a.suggestedStart : null); setDatesFor(target); } } : null;
  };

  const parts = blockNameParts(focus?.name);
  const empty = !isLoading && !focus;
  useEffect(() => {
    onFocus?.(focus?.id ?? null);
  }, [focus?.id, onFocus]);

  if (isError && !data) {
    return (
      <Card className="space-y-2 p-4" aria-label="Training program">
        <h3 className="font-semibold">Training program</h3>
        <p className="text-sm text-muted-foreground">Couldn’t load the program.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button>
      </Card>
    );
  }
  return (
    <Card className="min-w-0 overflow-hidden border-border bg-card" aria-label="Training program" data-training-program>
      <div className="p-4 sm:p-5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
              <Dumbbell className="h-3.5 w-3.5 text-primary" />
              <span className="truncate">{program?.title ?? "Training program"}</span>
            </div>
            {isLoading ? (
              <div className="mt-2 h-6 w-48 jf-skeleton rounded bg-muted" />
            ) : empty ? (
              <div className="mt-1 text-lg font-bold">Nothing assigned yet</div>
            ) : (
              <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                {parts?.tag && (
                  <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-bold text-primary">{parts.tag}</span>
                )}
                <span className="min-w-0 truncate text-lg font-bold leading-tight">{parts?.name ?? focus?.name}</span>
              </div>
            )}
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon" variant="ghost" className="h-10 w-10 shrink-0" aria-label="Program tools">
                <MoreHorizontal className="h-5 w-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {movableSequence.length > 0 && <DropdownMenuItem onClick={() => setProgramDatesOpen(true)}><CalendarDays className="mr-2 h-4 w-4" /> Program schedule</DropdownMenuItem>}
              {current && (
                <>
                  <DropdownMenuItem onClick={() => { setDatesStart(null); setDatesFor(current); }}><Pencil className="mr-2 h-4 w-4" /> Change block dates</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setEndEarlyFor(current)}><FlagOff className="mr-2 h-4 w-4" /> End block early</DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              {isAdmin && (
                <DropdownMenuItem asChild>
                  <Link to="/admin/client-programs/$clientId/intelligence" params={{ clientId }} search={{ scope: "program", from: "", to: "", tab: "summary" }}><LineChart className="mr-2 h-4 w-4" /> Program Intelligence</Link>
                </DropdownMenuItem>
              )}
              {/* The question-led generator is every coach's, the admin's included. */}
              <DropdownMenuItem asChild>
                <Link to="/admin/client-programs/$clientId/generator" params={{ clientId }}><FilePlus2 className="mr-2 h-4 w-4" /> Program generator</Link>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setArchiveOpen(true)}><Archive className="mr-2 h-4 w-4" /> Workout archive</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setReportOpen(true)}>
                <Download className="mr-2 h-4 w-4" /> Training PDF
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link to="/admin/client-programs/$clientId" params={{ clientId }}><Layers className="mr-2 h-4 w-4" /> All programs &amp; blocks</Link>
              </DropdownMenuItem>
              {focus && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={() => setDeleteFor(focus)} data-delete-program-menu>
                    <Trash2 className="mr-2 h-4 w-4" /> Delete this program
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {!isLoading && focus && (
          <>
            <div className="mt-1 text-sm text-muted-foreground">
              {current
                ? [current.week_of && current.total_weeks ? `Week ${current.week_of} of ${current.total_weeks}` : null,
                   current.effective_end ? `ends ${pretty(current.effective_end, "MMM d")}` : null].filter(Boolean).join(" · ")
                : focus.effective_start
                  ? `Starts ${pretty(focus.effective_start, "EEE, MMM d")}`
                  : "Built, not on the calendar yet"}
            </div>

            {focusWorkouts.length > 0 && (
              <div className="mt-3 space-y-1">
                <Progress value={Math.round((done / focusWorkouts.length) * 100)} className="h-1.5" />
                <div className="text-xs text-muted-foreground">{done} of {focusWorkouts.length} workouts done</div>
              </div>
            )}

            <div className="mt-3 flex items-center gap-2 rounded-lg bg-secondary/40 px-3 py-2.5 text-sm">
              <CalendarDays className="h-4 w-4 shrink-0 text-muted-foreground" />
              {next ? (
                <span className="min-w-0 truncate">
                  <span className="text-muted-foreground">Next </span>
                  <span className="font-semibold">{pretty(next.date, "EEE, MMM d")}</span>
                  <span className="text-muted-foreground"> · {next.title}</span>
                </span>
              ) : (
                <span className="text-amber-600 dark:text-amber-400">Nothing on the calendar ahead</span>
              )}
              {next && hasLogin && pov.canPov && (
                <Button size="sm" variant="ghost" className="ml-auto shrink-0 text-primary" disabled={pov.busy} onClick={() => void pov.enter(clientId, { mode: "view", fallbackName: clientName, to: scheduledWorkoutHref(next.dayId, next.instanceId, "view") })}>View</Button>
              )}
            </div>
          </>
        )}

        {empty ? (
          <div className="@container mt-3 space-y-3">
            <p className="text-sm text-muted-foreground">
              Give {clientName?.split(" ")[0] ?? "them"} a program from your library, have one written from their Goals & Setup and your notes, or build one from scratch.
            </p>
            <div className="grid grid-cols-1 gap-2 @md:grid-cols-2">
              <Button className="min-h-[48px]" onClick={() => setAssignOpen(true)}>
                <BookOpen className="mr-2 h-4 w-4" /> Assign from library
              </Button>
              <Button variant="outline" className="min-h-[48px]" onClick={() => setNewOpen(true)}>
                <PenLine className="mr-2 h-4 w-4" /> Build a program
              </Button>
              <Button asChild variant="outline" className="min-h-[48px]" data-testid="training-import">
                <Link to="/admin/client-programs/$clientId/import" params={{ clientId }}>
                  <Upload className="mr-2 h-4 w-4" /> Import a program
                </Link>
              </Button>
              <Button asChild variant="outline" className="min-h-[48px]" data-testid="training-generator">
                <Link to="/admin/client-programs/$clientId/generator" params={{ clientId }}>
                  <FilePlus2 className="mr-2 h-4 w-4" /> Generate a program
                </Link>
              </Button>
              {isAdmin && (
                <Button asChild variant="outline" className="min-h-[48px] @md:col-span-2" data-testid="training-write-with-ai">
                  <Link to="/admin/client-programs/$clientId/next-program" params={{ clientId }}>
                    <LineChart className="mr-2 h-4 w-4" /> Program Intelligence
                  </Link>
                </Button>
              )}
            </div>
          </div>
        ) : !isLoading && focus ? (
          <div className="mt-4 grid grid-cols-[minmax(0,1fr)_auto] gap-2">
            <Button asChild className="min-h-[48px]">
              <Link to="/admin/blocks/$blockId" params={{ blockId: focus.id }}>
                <Pencil className="mr-2 h-4 w-4" /> Edit program
              </Link>
            </Button>
            <Button variant="outline" className="min-h-[48px] px-4" onClick={() => setAddOpen(true)}>
              <Plus className="mr-1 h-4 w-4" /> Add
            </Button>
          </div>
        ) : null}

        {(alerts.length > 0 || gapLine) && (
          <ul className="mt-3 space-y-2" data-training-alerts>
            {gapLine && (
              <li className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-200" data-training-gaps>
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1">{gapLine}</span>
                <Button asChild size="sm" variant="outline" className="h-9 shrink-0 border-amber-500/50 bg-background/60 px-3 text-xs">
                  <Link to="/admin/program-gaps" search={{ client: clientId } as any}>Review</Link>
                </Button>
              </li>
            )}
            {alerts.map((a, i) => {
              const action = alertAction(a);
              return (
                <li key={i} className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1">{alertText(a, first)}</span>
                  {action && (
                    <Button size="sm" variant="outline" className="h-9 shrink-0 border-amber-500/50 bg-background/60 px-3 text-xs" disabled={placing && a.kind === "unscheduled"} onClick={action.run}>
                      {action.label}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {(roadmap.live.length + roadmap.drafts.length + roadmap.past.length) > 0 && (
        <details className="group border-t border-border px-4 sm:px-5" data-training-roadmap>
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
            Program blocks <ChevronDown className="h-4 w-4 text-muted-foreground group-open:rotate-180" aria-hidden />
          </summary>
          <ul className="divide-y divide-border/60">
            {roadmap.live.map((b, i) => (
              <RoadmapRow
                key={b.id}
                block={b}
                label={b.status_derived === "Active" ? "Now" : i === (current ? 1 : 0) ? "Next" : "Planned"}
                onDates={() => { setDatesStart(null); setDatesFor(b); }}
                onStart={b.client_visible === false ? () => setScheduleBlock({ id: b.id }) : undefined}
                onEndEarly={b.status_derived === "Active" && b.client_visible !== false ? () => setEndEarlyFor(b) : undefined}
                onDelete={() => setDeleteFor(b)}
              />
            ))}
            {roadmap.drafts.map((b) => (
              <RoadmapRow key={b.id} block={b} label="Not scheduled" onSchedule={() => setScheduleBlock({ id: b.id })} onDelete={() => setDeleteFor(b)} />
            ))}
          </ul>
          {roadmap.past.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => setPastOpen((v) => !v)}
                className="flex min-h-[44px] w-full items-center justify-between text-sm text-muted-foreground"
                aria-expanded={pastOpen}
              >
                <span>Finished blocks ({roadmap.past.length})</span>
                <ChevronDown className={cn("h-4 w-4 transition-transform", pastOpen && "rotate-180")} />
              </button>
              {pastOpen && (
                <ul className="divide-y divide-border/60 pb-1">
                  {roadmap.past.map((b) => (
                    <RoadmapRow key={b.id} block={b} label={b.status_derived === "EndedEarly" ? "Ended early" : b.status_derived === "Archived" ? "Archived" : "Done"} onDelete={() => setDeleteFor(b)} />
                  ))}
                </ul>
              )}
            </>
          )}
        </details>
      )}

      <AddTrainingSheet
        open={addOpen}
        onOpenChange={setAddOpen}
        hasDrafts={roadmap.drafts.length > 0}
        onLibrary={() => { setAddOpen(false); setAssignOpen(true); }}
        onNew={() => { setAddOpen(false); setNewOpen(true); }}
        onSchedule={() => { setAddOpen(false); setScheduleBlock({ id: null }); }}
        clientId={clientId}
        isAdmin={isAdmin}
      />
      <AssignProgramDialog open={assignOpen} onOpenChange={(v) => { setAssignOpen(v); if (!v) refresh(); }} clientId={clientId} clientName={clientName} />
      <NewBlockDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        clientId={clientId}
        prepId={program?.id ?? assignmentId}
        programTitle={program?.title ?? null}
      />
      {scheduleBlock && (
        <AddNextBlockDialog
          open
          onOpenChange={(v) => !v && setScheduleBlock(null)}
          clientId={clientId}
          clientName={clientName}
          blocks={blocks}
          current={current}
          initialBlockId={scheduleBlock.id}
          trainingDays={trainingDays}
          onDone={() => { setScheduleBlock(null); refresh(); }}
          onAssignLibrary={() => { setScheduleBlock(null); setAssignOpen(true); }}
        />
      )}
      {programDatesOpen && movableSequence.length > 0 && <ChangeProgramDatesDialog clientId={clientId} blocks={movableSequence} trainingDays={trainingDays} open onOpenChange={setProgramDatesOpen} onDone={() => { setProgramDatesOpen(false); refresh(); }} />}
      {datesFor && (
        <ChangeBlockDatesDialog
          clientId={clientId}
          block={datesFor}
          initialStart={datesStart}
          open
          onOpenChange={(v) => { if (!v) { setDatesFor(null); setDatesStart(null); } }}
          onDone={() => { setDatesFor(null); setDatesStart(null); refresh(); }}
        />
      )}
      {endEarlyFor && (
        <EndBlockEarlyDialog
          block={endEarlyFor}
          blocks={blocks}
          trainingDays={trainingDays}
          open
          onOpenChange={(v) => !v && setEndEarlyFor(null)}
          onDone={() => { setEndEarlyFor(null); refresh(); }}
        />
      )}
      <WorkoutArchiveDialog open={archiveOpen} onOpenChange={setArchiveOpen} clientId={clientId} clientName={clientName} />
      {deleteFor && (
        <DeleteProgramDialog
          block={deleteFor}
          firstName={clientName?.split(" ")[0] ?? null}
          open
          onOpenChange={(v) => !v && setDeleteFor(null)}
          onDone={() => { setDeleteFor(null); refresh(); }}
        />
      )}
      <TrainingReportSheet open={reportOpen} onOpenChange={setReportOpen} clientId={clientId} clientName={clientName} audience="coach" />
    </Card>
  );
}

function alertText(a: TrainingAlert, first: string | null): string {
  switch (a.kind) {
    case "hidden": {
      const who = first ?? "the client";
      if (a.blocks.length === 1) return `${blockNameParts(a.blocks[0].name)?.name ?? a.blocks[0].name ?? "A block"} is hidden from ${who}`;
      return `This program is hidden from ${who}`;
    }
    case "unscheduled":
      return `${a.count} workout${a.count === 1 ? "" : "s"} need${a.count === 1 ? "s" : ""} a date`;
    case "ends_soon":
      return a.daysLeft === 0
        ? "Block ends today, nothing planned after"
        : `Block ends ${pretty(a.end, "MMM d")}, nothing planned after`;
    case "gap":
      return `${a.days} training day${a.days === 1 ? "" : "s"} with nothing planned before the next block`;
    case "overlap":
      return `${a.a} overlaps ${a.b}`;
  }
}

function pretty(iso: string, fmt: string): string {
  try { return format(parseISO(iso), fmt); } catch { return iso; }
}

function RoadmapRow({
  block, label, onDates, onStart, onEndEarly, onSchedule, onDelete,
}: {
  block: ScheduleBlock;
  label: string;
  onDates?: () => void;
  /** a dated block the client can't see: start it (visible, workouts on their training days) */
  onStart?: () => void;
  onEndEarly?: () => void;
  onSchedule?: () => void;
  onDelete?: () => void;
}) {
  const parts = blockNameParts(block.name);
  const active = block.status_derived === "Active";
  const draft = block.status_derived === "Draft";
  const past = !active && !draft && block.status_derived !== "Upcoming";
  return (
    <li className="flex min-h-[56px] items-center gap-2 py-1.5" data-roadmap-row={block.status_derived}>
      <Link
        to="/admin/blocks/$blockId"
        params={{ blockId: block.id }}
        className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 rounded-md pr-1"
      >
        <span
          aria-hidden
          className={cn(
            "h-2.5 w-2.5 shrink-0 rounded-full",
            active ? "bg-emerald-500 ring-4 ring-emerald-500/20" : draft ? "border-2 border-dashed border-muted-foreground/60" : past ? "bg-muted-foreground/30" : "bg-primary/70",
          )}
        />
        <span className="min-w-0">
          <span className={cn("block truncate text-sm font-semibold", past && "font-medium text-muted-foreground")}>
            {parts?.name ?? block.name ?? "Block"}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {[parts?.tag, draft ? (block.weeks ? `${block.weeks} weeks` : null) : formatRange(block.effective_start, block.effective_end), !draft && block.client_visible === false ? "Hidden from client" : null]
              .filter(Boolean).join(" · ")}
          </span>
        </span>
      </Link>
      {onSchedule ? (
        <Button size="sm" variant="outline" className="h-9 shrink-0 px-3 text-xs" onClick={onSchedule}>
          <CalendarPlus className="mr-1 h-3.5 w-3.5" /> Schedule
        </Button>
      ) : (
        <span
          className={cn(
            "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold",
            active ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : past ? "text-muted-foreground" : "bg-secondary text-foreground/80",
          )}
        >
          {label}
        </span>
      )}
      {(onDates || onEndEarly || onDelete) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" className="h-9 w-9 shrink-0" aria-label={`${block.name ?? "Block"} options`}>
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem asChild>
              <Link to="/admin/blocks/$blockId" params={{ blockId: block.id }}><Pencil className="mr-2 h-4 w-4" /> Edit in builder</Link>
            </DropdownMenuItem>
            {onStart && <DropdownMenuItem onClick={onStart}><CalendarPlus className="mr-2 h-4 w-4" /> Start program</DropdownMenuItem>}
            {onDates && <DropdownMenuItem onClick={onDates}><CalendarDays className="mr-2 h-4 w-4" /> Change dates</DropdownMenuItem>}
            {onEndEarly && <DropdownMenuItem onClick={onEndEarly}><FlagOff className="mr-2 h-4 w-4" /> End early</DropdownMenuItem>}
            {onDelete && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-destructive focus:text-destructive" onClick={onDelete}>
                  <Trash2 className="mr-2 h-4 w-4" /> Delete program
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}

/** One Add: a library program, one written with AI (Generate Next Program), a new block, or a built block onto the calendar. */
function AddTrainingSheet({
  open, onOpenChange, hasDrafts, onLibrary, onNew, onSchedule, clientId, isAdmin,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  hasDrafts: boolean;
  onLibrary: () => void;
  onNew: () => void;
  onSchedule: () => void;
  clientId: string;
  isAdmin: boolean;
}) {
  const navigate = useNavigate();
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[90dvh] overflow-y-auto rounded-t-[24px] pb-[calc(env(safe-area-inset-bottom)+1rem)] sm:mx-auto sm:max-w-lg">
        <SheetHeader className="mb-2 text-left">
          <SheetTitle>Add training</SheetTitle>
          <SheetDescription>What do you want to give them next?</SheetDescription>
        </SheetHeader>
        <div className="space-y-2">
          <ChoiceRow icon={<BookOpen className="h-5 w-5" />} title="From your library" text="A ready-made program, placed on their training days." onClick={onLibrary} />
          <ChoiceRow icon={<FilePlus2 className="h-5 w-5" />} title="Generate a program" text="Answer a few questions: the days, which lifts, how many variations and accessories, the blocks. It writes every block from your library; swap anything before it's theirs." onClick={() => { onOpenChange(false); void navigate({ to: "/admin/client-programs/$clientId/generator", params: { clientId } }); }} />
          {isAdmin && (
            <ChoiceRow icon={<LineChart className="h-5 w-5" />} title="Program Intelligence" text="From their training so far, or their Goals & Setup when it's their first, plus your notes. You review it before they see it." onClick={() => { onOpenChange(false); void navigate({ to: "/admin/client-programs/$clientId/next-program", params: { clientId } }); }} />
          )}
          <ChoiceRow icon={<PenLine className="h-5 w-5" />} title="Build a program" text="Start blank and go straight into the program builder." onClick={onNew} />
          <ChoiceRow icon={<Upload className="h-5 w-5" />} title="Import a program" text="A spreadsheet, PDF, doc, screenshot or pasted text. Every week comes in as written, as a draft you check before scheduling." onClick={() => { onOpenChange(false); void navigate({ to: "/admin/client-programs/$clientId/import", params: { clientId } }); }} />
          {hasDrafts && (
            <ChoiceRow icon={<CalendarPlus className="h-5 w-5" />} title="Schedule a built block" text="Put a block you've already built onto the calendar." onClick={onSchedule} />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function ChoiceRow({ icon, title, text, onClick }: { icon: ReactNode; title: string; text: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-[64px] w-full items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-left transition hover:bg-secondary/40 active:scale-[0.99]"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold">{title}</span>
        <span className="block text-xs text-muted-foreground">{text}</span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

/** A blank block in the client's current program, opened straight in the builder. */
function NewBlockDialog({
  open, onOpenChange, clientId, prepId, programTitle,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  clientId: string;
  prepId: string | null;
  programTitle: string | null;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [weeks, setWeeks] = useState(4);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    const clean = name.trim();
    if (!clean) return toast.error("Give the block a name");
    setBusy(true);
    try {
      const block = await createBlock({ client_id: clientId, name: clean, weeks, prep_id: prepId, status: "Draft" });
      qc.invalidateQueries({ queryKey: clientTrainingScheduleKey(clientId) });
      toast.success("Block made. Build it, then tap Schedule on it to put it on the calendar.");
      onOpenChange(false);
      setName("");
      navigate({ to: "/admin/blocks/$blockId", params: { blockId: block.id } });
    } catch (e: any) {
      toast.error(e?.message ?? "Could not make the block");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Build a program</DialogTitle>
          <DialogDescription>
            {programTitle ? `Part of ${programTitle}. ` : ""}It opens in the program builder. It goes on the calendar when you schedule it.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label htmlFor="new-block-name">Name</Label>
            <Input
              id="new-block-name"
              className="mt-1 h-12 text-base"
              value={name}
              placeholder="e.g. Block 2 — Strength"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void create(); }}
            />
          </div>
          <div>
            <Label>Weeks</Label>
            <div className="mt-1 flex items-center gap-3">
              <Button type="button" variant="outline" className="h-12 w-12 text-lg" onClick={() => setWeeks((w) => Math.max(1, w - 1))} aria-label="One week fewer">−</Button>
              <div className="min-w-[4rem] text-center text-lg font-bold tabular-nums">{weeks}</div>
              <Button type="button" variant="outline" className="h-12 w-12 text-lg" onClick={() => setWeeks((w) => Math.min(16, w + 1))} aria-label="One week more">+</Button>
            </div>
          </div>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" className="min-h-[44px]" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button className="min-h-[44px]" disabled={busy || !name.trim()} onClick={create}>
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Make it and open the builder
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ───────────────────────────── Setup ───────────────────────────── */

type SetupSheet = "maxes" | "warmup" | "health" | "competition" | "equipment" | "openipf" | null;

/** Element id / hash that opens a client's OpenIPF (a push or the Messages sheet's Open client). */
export const OPENIPF_ANCHOR = "openipf";

function TrainingAvailability({ client }: { client: ClientRow | null }) {
  const [open, setOpen] = useState(false);
  const days = (client?.committed_training_days ?? [])
    .filter((d): d is WeekDay => (WEEK_DAYS as readonly string[]).includes(d))
    .slice()
    .sort((a, b) => WEEK_DAYS.indexOf(a) - WEEK_DAYS.indexOf(b));
  const daysValue = days.length
    ? `${days.length} a week · ${days.map((d) => SHORT_DAY[d]).join(" ")}`
    : null;

  return (
    <Card id={TRAINING_AVAILABILITY_ANCHOR} className="min-w-0 scroll-mt-24 space-y-3 border-border bg-card p-4" aria-label="Training availability">
      <div className="flex items-center justify-between gap-2">
        <div><h3 className="font-semibold">Training availability</h3><p className="text-xs text-muted-foreground">{daysValue ?? "Training days not set"}</p></div>
        <Button variant="outline" size="sm" disabled={!client} onClick={() => setOpen(true)}><Pencil className="mr-1 h-3.5 w-3.5" /> Edit</Button>
      </div>
      <div className="grid grid-cols-7 gap-1" aria-label="Committed training days">
        {WEEK_DAYS.map(d => <div key={d} aria-label={`${d}: ${days.includes(d) ? "Training day" : "Not scheduled"}`} className={cn("rounded-md py-2 text-center text-xs font-medium", days.includes(d) ? "bg-primary/15 text-primary ring-1 ring-primary/30" : "bg-muted/50 text-muted-foreground")}>{SHORT_DAY[d]}</div>)}
      </div>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="max-h-[90dvh] overflow-y-auto rounded-t-[24px] pb-[calc(env(safe-area-inset-bottom)+1rem)] sm:mx-auto sm:max-w-lg">
          <SheetHeader className="mb-3 text-left"><SheetTitle>Training availability</SheetTitle><SheetDescription>Their upcoming workouts move onto the days you pick.</SheetDescription></SheetHeader>
          {client && <TrainingScheduleCard key={JSON.stringify([client.committed_training_days, client.committed_training_frequency])} client={client as any} embedded defaultEditing coach onDone={() => setOpen(false)} />}
        </SheetContent>
      </Sheet>
    </Card>
  );
}

function AthleteSetupCard({ clientId, client }: { clientId: string; client: ClientRow | null }) {
  const [sheet, setSheet] = useState<SetupSheet>(null);
  // their OpenIPF link and meets (coaching clients only; a free member's is never looked up)
  const coaching = (client as any)?.service_tier === "coaching";
  const openipf = useOpenIpfStatus(clientId, coaching);
  const hash = useRouterState({ select: (r) => r.location.hash });
  useEffect(() => {
    if (coaching && hash.replace(/^#/, "") === OPENIPF_ANCHOR) setSheet("openipf");
  }, [hash, coaching]);
  const { data: maxes = [] } = useQuery({
    queryKey: ["pl-client-maxes", clientId],
    queryFn: () => listClientMaxes(clientId),
    enabled: !!clientId,
  });
  const { data: health } = useHealthProfile(clientId);
  // their racks and machines and how they set each one up (they see it on their workout cards)
  const { data: equipment } = useAthleteEquipment(clientId);
  const equipmentValue = equipmentSummaryLine(equipment);
  // the classes they compete in (their powerlifting forms start from it and write back to it)
  const competes = useCompetes(clientId);
  const { data: competition } = useCompetitionProfile(clientId);
  const { data: warmup } = useQuery({
    queryKey: ["client-warmup", clientId],
    queryFn: async () =>
      (await (supabase as any).from("clients").select("warmup_protocol_id").eq("id", clientId).maybeSingle()).data,
  });

  const activeMaxes = maxes.filter((m) => m.active);
  const maxesValue = activeMaxes.length
    ? activeMaxes.slice(0, 3).map((m) => `${shortLift(m.lift)} ${m.one_rm ?? m.training_max ?? "—"}`).join(" · ") + (activeMaxes.length > 3 ? ` +${activeMaxes.length - 3}` : "")
    : null;

  return (
    <Card id={ATHLETE_SETUP_ANCHOR} className="min-w-0 scroll-mt-24 border-border bg-card p-2" aria-label="Athlete setup" data-athlete-setup>
      <div className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Athlete setup</div>
      <SetupRow icon={<Dumbbell className="h-4 w-4" />} title="Maxes" value={maxesValue} empty="None yet: % loads can't be worked out" onClick={() => setSheet("maxes")} />
      <SetupRow icon={<Flame className="h-4 w-4" />} title="Warm-up" value={warmup?.warmup_protocol_id ? "Their own protocol" : "Program default"} onClick={() => setSheet("warmup")} />
      <SetupRow icon={<HeartPulse className="h-4 w-4" />} title="Health & injuries" value={health ? healthSummary(health) : null} empty="Nothing on file" onClick={() => setSheet("health")} />
      <SetupRow icon={<SlidersHorizontal className="h-4 w-4" />} title="Equipment & setups" value={equipmentValue ?? "None saved yet"} onClick={() => setSheet("equipment")} />
      {competes && (
        <SetupRow icon={<Trophy className="h-4 w-4" />} title="Competition" value={profileSummary(competition)} empty="Weight class and age classes not set" onClick={() => setSheet("competition")} />
      )}
      {coaching && openipf.data?.eligible && (
        <SetupRow icon={<Medal className="h-4 w-4" />} title="OpenIPF" value={openIpfSummary(openipf.data)} empty="Not linked" onClick={() => setSheet("openipf")} />
      )}

      <Sheet open={sheet !== null} onOpenChange={(v) => !v && setSheet(null)}>
        <SheetContent side="bottom" className="max-h-[90dvh] overflow-y-auto rounded-t-[24px] pb-[calc(env(safe-area-inset-bottom)+1rem)] sm:mx-auto sm:max-w-lg">
          <SheetHeader className="mb-3 text-left">
            <SheetTitle>{sheet === "maxes" ? "Maxes" : sheet === "health" ? "Health & injuries" : sheet === "competition" ? "Competition" : sheet === "equipment" ? "Equipment & setups" : sheet === "openipf" ? "OpenIPF" : "Warm-up"}</SheetTitle>
            <SheetDescription>
              {sheet === "maxes"
                  ? "1RMs and training maxes for this athlete."
                  : sheet === "health"
                    ? "Generate Next Program and Adjust program train around everything here."
                    : sheet === "competition"
                      ? "Their powerlifting forms start from this, and what they send updates it."
                      : sheet === "equipment"
                        ? "Their racks and machines and how they set each one up. A setup you add shows on their workout card."
                        : sheet === "openipf"
                          ? "Their meets from OpenIPF, kept up to date. They go in the Hall of Strength."
                          : "Which warm-up they get before each workout."}
            </SheetDescription>
          </SheetHeader>
          <Suspense fallback={<div className="py-6 text-sm text-muted-foreground">Loading…</div>}>
            {sheet === "maxes" && <ClientMaxesPanel clientId={clientId} embedded />}
            {sheet === "warmup" && <ClientWarmupCard clientId={clientId} embedded onSaved={() => setSheet(null)} />}
            {sheet === "health" && <HealthCard clientId={clientId} bare />}
            {sheet === "competition" && <CompetitionProfileEditor clientId={clientId} as="coach" />}
            {sheet === "openipf" && <OpenIpfPanel clientId={clientId} firstName={(client?.full_name as string | null)?.split(" ")[0] ?? null} />}
            {sheet === "equipment" && (
              <EquipmentManager clientId={clientId} coachView athleteFirstName={(client?.full_name as string | null)?.split(" ")[0] ?? null} />
            )}
          </Suspense>
        </SheetContent>
      </Sheet>
    </Card>
  );
}

function shortLift(lift: string): string {
  return lift.replace(/^competition\s+/i, "").replace(/\s+press$/i, "");
}

function SetupRow({
  icon, title, value, empty, onClick,
}: {
  icon: ReactNode;
  title: string;
  value: string | null;
  empty?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-[56px] w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition hover:bg-secondary/40"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary text-foreground/80">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold">{title}</span>
        <span className={cn("block truncate text-xs", value ? "text-muted-foreground" : "text-amber-600 dark:text-amber-400")}>
          {value ?? empty ?? "Not set"}
        </span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

/** Compare recorded block periods without treating completed workouts as prescriptions. */
function TrainingBlockComparison({ schedule, onAsk }: { schedule: ClientTrainingSchedule; onAsk: (text: string) => void }) {
  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  const blocks = schedule.blocks.filter((b) => b.status_derived !== "Draft" && b.effective_start).slice().sort((a, b) => String(b.effective_start).localeCompare(String(a.effective_start)));
  const current = blocks.find((b) => b.id === right) ?? blocks.find((b) => b.status_derived === "Active") ?? blocks[0];
  const choices = blocks.filter((b) => b.id !== current?.id);
  const reference = choices.find((b) => b.id === left) ?? choices.find((b) => b.status_derived === "Completed" || b.status_derived === "EndedEarly") ?? choices[0];
  if (!current || !reference) return null;
  const summary = (b: ScheduleBlock) => {
    const workouts = schedule.workouts.filter((w) => w.blockId === b.id);
    return { planned: workouts.length, done: workouts.filter((w) => w.completed).length, unscheduled: schedule.unscheduled.filter((w) => w.blockId === b.id).length };
  };
  const a = summary(reference), b = summary(current);
  return <details className="min-w-0 rounded-xl border border-border bg-card px-3 py-2 text-xs">
    <summary className="cursor-pointer py-1 font-medium">Compare training blocks <span className="font-normal text-muted-foreground">· {reference.name ?? "Previous block"}</span></summary>
    <div className="space-y-3 border-t border-border pt-2">
      <div className="grid gap-2 sm:grid-cols-2">
        {[{ title: "Reference", value: reference.id, items: choices, pick: setLeft }, { title: "Compare against", value: current.id, items: blocks, pick: setRight }].map((side) => <label key={side.title} className="min-w-0 text-muted-foreground">{side.title}<select className="mt-1 h-9 w-full rounded-md border border-border bg-background px-2 text-foreground" value={side.value} onChange={(e) => side.pick(e.target.value)}>{side.items.map((block) => <option key={block.id} value={block.id}>{block.name ?? "Block"} · {block.effective_start}</option>)}</select></label>)}
      </div>
      <div className="grid grid-cols-3 gap-2 tabular-nums">
        <span/><span className="text-right text-muted-foreground">Reference</span><span className="text-right text-muted-foreground">Selected</span>
        <span>Weeks prescribed</span><span className="text-right">{reference.total_weeks ?? "—"}</span><span className="text-right">{current.total_weeks ?? "—"}</span>
        <span>Scheduled workouts</span><span className="text-right">{a.planned}</span><span className="text-right">{b.planned}</span>
        <span>Completed workouts</span><span className="text-right">{a.done}</span><span className="text-right">{b.done}</span>
        <span>Unscheduled workouts</span><span className="text-right">{a.unscheduled}</span><span className="text-right">{b.unscheduled}</span>
      </div>
      <p className="text-muted-foreground">Recorded schedule and completion counts, not a measure of intensity or adherence across equal periods.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/admin/blocks/$blockId" params={{ blockId: reference.id }} className="rounded-md border border-border px-3 py-2">Open reference</Link>
        <Button type="button" variant="outline" size="sm" onClick={() => onAsk("Compare training block ID " + reference.id + " against block ID " + current.id + ". Compare their recorded exercises, volume and intensity; treat prescriptions separately from logged performance. Do not change either block unless I approve a proposal.")}>Ask Cleo</Button>
      </div>
    </div>
  </details>;
}
