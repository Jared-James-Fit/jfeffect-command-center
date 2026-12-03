/**
 * CLIENT TRAINING PROGRAM — schedule-first board.
 *
 * Replaces the old "pile of cards" (Current Blocks / Previous Blocks /
 * Recent Assignments) with a real program scheduler:
 *   Schedule  — current block, up next, block timeline, gaps/overlaps
 *   Calendar  — month/week grid of real scheduled workouts + block spans
 *   History   — finished blocks, collapsed away from the working view
 *
 * Every status shown here comes from the canonical model in
 * `@/lib/block-schedule-model`, so a finished block can never render "Active".
 */
import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { format, parseISO } from "date-fns";
import {
  CalendarDays, CalendarRange, History, Layers, Plus, ChevronRight, ChevronLeft,
  AlertTriangle, MoreVertical, Pencil, FlagOff, ArrowRightLeft, Loader2, Dot,
} from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { TrainingDateCalendar, type TrainingCalendarTarget } from "@/components/schedule/TrainingDateCalendar";
import { AssignmentTrainingCalendar } from "@/components/schedule/AssignmentTrainingCalendar";
import { ScheduleWorkoutSheet } from "@/components/schedule/ScheduleWorkoutSheet";
import { MoveWorkoutSheet } from "@/components/schedule/MoveWorkoutSheet";
import { invalidateScheduleQueries } from "@/lib/schedule-invalidate";
import { getClientSchedule } from "@/lib/schedule-bulk.functions";
import { AssignProgramDialog } from "@/components/clients/assign-program-dialog";
import {
  useClientTrainingSchedule, clientTrainingScheduleKey, type CalendarWorkout,
} from "@/lib/use-client-training-schedule";
import {
  currentBlock as pickCurrent, upcomingBlocks, draftBlocks, historyBlocks,
  findOverlaps, gapDays, suggestedNextStart, bestNextStart, defaultStartFor, todayISO, addDaysISO,
  blockGap, blockCoverEnd, blockCoverStart, nextEligibleTrainingDate, mondayOnOrAfter, planSmartProgramDates, savedBlockDateOverride, savedProgramScheduleMode, smartProgramStart, futureProgramSequence, type BlockDateOverride,
  formatRange, durationLabel, STATUS_LABEL, type ScheduleBlock,
} from "@/lib/block-schedule-model";
import {
  previewEndBlockEarlyFn, endBlockEarlyFn, setBlockScheduleFn, rescheduleFutureProgramFn,
} from "@/lib/block-lifecycle.functions";
import { assignIntelDraftFn } from "@/lib/program-intel/intel.functions";
import { supabase } from "@/integrations/supabase/client";

type View = "schedule" | "calendar" | "history";

function statusTone(s: string) {
  switch (s) {
    case "Active": return "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400";
    case "Upcoming": return "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400";
    case "Completed": return "border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-400";
    case "EndedEarly": return "border-foreground/30 bg-foreground/[0.06] text-foreground/80";
    default: return "border-muted-foreground/30 bg-muted/30 text-muted-foreground";
  }
}

export function StatusBadge({ status }: { status: string }) {
  return (
    <Badge variant="outline" className={cn("text-[10px] shrink-0", statusTone(status))}>
      {STATUS_LABEL[status as keyof typeof STATUS_LABEL] ?? status}
    </Badge>
  );
}

function pretty(iso?: string | null) {
  if (!iso) return "—";
  try { return format(parseISO(iso), "MMM d, yyyy"); } catch { return iso; }
}

export function TrainingScheduleBoard({
  clientId,
  clientName,
}: {
  clientId: string;
  clientName?: string | null;
}) {
  const qc = useQueryClient();

  const { data, isLoading } = useClientTrainingSchedule(clientId);
  const [view, setView] = useState<View>("schedule");
  const [assignOpen, setAssignOpen] = useState(false);
  const [endEarlyFor, setEndEarlyFor] = useState<ScheduleBlock | null>(null);
  const [datesFor, setDatesFor] = useState<ScheduleBlock | null>(null);
  const [addNextOpen, setAddNextOpen] = useState(false);

  const blocks = data?.blocks ?? [];
  const workouts = data?.workouts ?? [];
  const current = pickCurrent(blocks);
  // Up next stays inside the client's CURRENT assignment — blocks from a
  // different (older or parallel) assignment are never flattened into it.
  const assignmentId = data?.currentAssignmentId ?? null;
  const upcoming = upcomingBlocks(blocks).filter(
    (b) => !assignmentId || !b.prep_id || b.prep_id === assignmentId,
  );

  const drafts = draftBlocks(blocks);
  const history = historyBlocks(blocks);
  const overlaps = findOverlaps(blocks);

  const prepById = useMemo(() => {
    const map = new Map<string, any>();
    for (const p of data?.preps ?? []) map.set(p.id, p);
    return map;
  }, [data?.preps]);

  const currentProgram = current?.prep_id ? prepById.get(current.prep_id) : null;
  const nextBlock = upcoming[0] ?? null;
  const gap = blockGap(blockCoverEnd(current), blockCoverStart(nextBlock), undefined, nextBlock ? savedBlockDateOverride(nextBlock).breakBefore : null).days;

  const blockWorkouts = useMemo(
    () => workouts.filter((w) => w.blockId === current?.id),
    [workouts, current?.id],
  );
  const doneCount = blockWorkouts.filter((w) => w.completed).length;
  const nextWorkout = data?.nextWorkout ?? null;


  const refresh = () => {
    qc.invalidateQueries({ queryKey: clientTrainingScheduleKey(clientId) });
    qc.invalidateQueries({ queryKey: ["assigned-blocks"] });
    qc.invalidateQueries({ queryKey: ["pl-blocks", clientId] });
    qc.invalidateQueries({ queryKey: ["block-summary"] });
    qc.invalidateQueries({ queryKey: ["client-schedule", clientId] });
    qc.invalidateQueries({ queryKey: ["my-workouts"] });
  };

  return (
    <section aria-label="Training schedule" className="w-full min-w-0 space-y-4">
      {/* Top bar: views + the only actions that matter day to day */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-between">
        <div className="flex min-w-0 gap-1 overflow-x-auto rounded-lg border border-border bg-muted/30 p-1">
          {([
            ["schedule", "Schedule", CalendarRange],
            ["calendar", "Calendar", CalendarDays],
            ["history", "History", History],
          ] as const).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setView(key)}
              className={cn(
                "inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-md px-3 text-xs font-semibold",
                view === key ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className="min-h-[40px]" onClick={() => setAddNextOpen(true)}>
            <Plus className="mr-1 h-4 w-4" /> Add Next Block
          </Button>
          <Button size="sm" variant="outline" className="min-h-[40px]" onClick={() => setAssignOpen(true)}>
            <Layers className="mr-1 h-4 w-4" /> Assign from Library
          </Button>
        </div>
      </div>

      {isLoading ? (
        <Card className="p-6 text-sm text-muted-foreground">Loading training schedule…</Card>
      ) : view === "schedule" ? (
        <div className="space-y-4">
          {overlaps.length > 0 && (
            <Card className="border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0">
                  <div className="font-semibold">Schedule overlap detected</div>
                  {overlaps.map(({ a, b }, i) => (
                    <div key={i} className="mt-0.5">
                      {a.name} ({formatRange(a.effective_start, a.effective_end)}) overlaps {b.name} ({formatRange(b.effective_start, b.effective_end)})
                    </div>
                  ))}
                </div>
              </div>
            </Card>
          )}

          {/* CURRENT */}
          <Card className="min-w-0 border-primary/30 bg-card p-4 sm:p-5">
            <div className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">Current</div>
            {current ? (
              <>
                <div className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                  <div className="min-w-0">
                    {currentProgram?.title && (
                      <div className="truncate text-xs text-muted-foreground">{currentProgram.title}</div>
                    )}
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="truncate text-lg font-bold">{current.name}</span>
                      <StatusBadge status={current.status_derived} />
                    </div>
                    <div className="mt-1 text-sm text-muted-foreground">
                      {formatRange(current.effective_start, current.effective_end)}
                      {durationLabel(current) ? ` · ${durationLabel(current)}` : ""}
                    </div>
                  </div>
                  <BlockMenu
                    block={current}
                    onEndEarly={() => setEndEarlyFor(current)}
                    onEditDates={() => setDatesFor(current)}
                  />
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                  <Stat label="Started" value={pretty(current.effective_start)} />
                  <Stat label="Ends" value={pretty(current.effective_end)} />
                  <Stat
                    label="Today"
                    value={current.week_of ? `Week ${current.week_of} of ${current.total_weeks ?? "?"}` : "—"}
                  />
                  <Stat
                    label="Next workout"
                    value={nextWorkout ? `${format(parseISO(nextWorkout.date), "EEE MMM d")} — ${nextWorkout.title}` : "Not scheduled"}
                  />
                </div>

                {blockWorkouts.length > 0 && (
                  <div className="mt-3 space-y-1">
                    <Progress value={Math.round((doneCount / blockWorkouts.length) * 100)} className="h-1.5" />
                    <div className="text-[11px] text-muted-foreground">
                      {doneCount} of {blockWorkouts.length} workouts completed
                    </div>
                  </div>
                )}

                <div className="mt-4 flex flex-wrap gap-2">
                  <Link to="/admin/blocks/$blockId" params={{ blockId: current.id }}>
                    <Button size="sm" className="min-h-[40px]">Open Block</Button>
                  </Link>
                  <Button size="sm" variant="outline" className="min-h-[40px]" onClick={() => setEndEarlyFor(current)}>
                    <FlagOff className="mr-1 h-4 w-4" /> End Block Early
                  </Button>
                  <Button size="sm" variant="outline" className="min-h-[40px]" onClick={() => setAddNextOpen(true)}>
                    <Plus className="mr-1 h-4 w-4" /> Add Next Block
                  </Button>
                  <Button size="sm" variant="ghost" className="min-h-[40px]" onClick={() => setDatesFor(current)}>
                    <Pencil className="mr-1 h-4 w-4" /> Change Dates
                  </Button>
                </div>
              </>
            ) : (
              <div className="mt-2 space-y-3">
                <p className="text-sm text-muted-foreground">
                  No block is running today for {clientName ?? "this client"}.
                  {drafts.length > 0 && " There are undated blocks ready to start."}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" className="min-h-[40px]" onClick={() => setAddNextOpen(true)}>
                    <Plus className="mr-1 h-4 w-4" /> Start a block
                  </Button>
                  <Button size="sm" variant="outline" className="min-h-[40px]" onClick={() => setAssignOpen(true)}>
                    <Layers className="mr-1 h-4 w-4" /> Assign from Library
                  </Button>
                </div>
              </div>
            )}
          </Card>

          {/* UP NEXT */}
          {nextBlock && (
            <Card className="min-w-0 p-4">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                <div className="min-w-0">
                  <div className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">Up next</div>
                  <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate font-bold">{nextBlock.name}</span>
                    <StatusBadge status={nextBlock.status_derived} />
                  </div>
                  <div className="mt-0.5 text-sm text-muted-foreground">
                    Starts {pretty(nextBlock.effective_start)} · Ends {pretty(nextBlock.effective_end)}
                    {durationLabel(nextBlock) ? ` · ${durationLabel(nextBlock)}` : ""}
                  </div>
                  {gap > 0 && (
                    <div className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                      {gap} day{gap === 1 ? "" : "s"} with nothing planned after the current block
                    </div>
                  )}
                </div>
                <BlockMenu block={nextBlock} onEditDates={() => setDatesFor(nextBlock)} />
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link to="/admin/blocks/$blockId" params={{ blockId: nextBlock.id }}>
                  <Button size="sm" variant="outline" className="min-h-[40px]">Open</Button>
                </Link>
                <Button size="sm" variant="ghost" className="min-h-[40px]" onClick={() => setDatesFor(nextBlock)}>
                  <Pencil className="mr-1 h-4 w-4" /> Edit Dates
                </Button>
              </div>
            </Card>
          )}

          <BlockTimeline blocks={blocks} />
        </div>
      ) : view === "calendar" ? (
        <ScheduleCalendarView blocks={blocks} workouts={workouts} />
      ) : (
        <HistoryList blocks={history} />
      )}

      <AssignProgramDialog open={assignOpen} onOpenChange={setAssignOpen} clientId={clientId} clientName={clientName} />

      {endEarlyFor && (
        <EndBlockEarlyDialog
          block={endEarlyFor}
          blocks={blocks}
          open
          onOpenChange={(v) => !v && setEndEarlyFor(null)}
          onDone={() => { setEndEarlyFor(null); refresh(); }}
        />
      )}
      {datesFor && (
        <ChangeBlockDatesDialog
          clientId={clientId}
          block={datesFor}
          open
          onOpenChange={(v) => !v && setDatesFor(null)}
          onDone={() => { setDatesFor(null); refresh(); }}
        />
      )}
      <AddNextBlockDialog
        open={addNextOpen}
        onOpenChange={setAddNextOpen}
        clientId={clientId}
        clientName={clientName}
        blocks={blocks}
        current={current}
        onDone={() => { setAddNextOpen(false); refresh(); }}
        onAssignLibrary={() => { setAddNextOpen(false); setAssignOpen(true); }}
      />
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-md border border-border bg-secondary/20 p-2">
      <div className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className="truncate text-sm font-semibold">{value}</div>
    </div>
  );
}

function BlockMenu({
  block,
  onEndEarly,
  onEditDates,
}: {
  block: ScheduleBlock;
  onEndEarly?: () => void;
  onEditDates?: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon" variant="ghost" className="h-10 w-10 shrink-0" aria-label="Block actions">
          <MoreVertical className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {onEditDates && (
          <DropdownMenuItem onClick={onEditDates}><Pencil className="mr-2 h-4 w-4" /> Edit dates</DropdownMenuItem>
        )}
        {onEndEarly && block.status_derived === "Active" && (
          <DropdownMenuItem onClick={onEndEarly}><FlagOff className="mr-2 h-4 w-4" /> End early</DropdownMenuItem>
        )}
        <DropdownMenuItem asChild>
          <Link to="/admin/blocks/$blockId" params={{ blockId: block.id }}>
            <ChevronRight className="mr-2 h-4 w-4" /> Open block
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function BlockTimeline({ blocks }: { blocks: ScheduleBlock[] }) {
  const ordered = blocks.filter((b) => b.status_derived !== "Archived" && b.effective_start);
  if (!ordered.length) return null;
  return (
    <Card className="min-w-0 p-3">
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">Block timeline</div>
      <div className="flex min-w-0 gap-2 overflow-x-auto pb-1">
        {ordered.map((b) => (
          <div
            key={b.id}
            className={cn(
              "w-44 shrink-0 rounded-md border p-2",
              b.status_derived === "Active" ? "border-primary/50 bg-primary/5" : "border-border bg-secondary/20",
            )}
          >
            <div className="truncate text-xs font-semibold">{b.name}</div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">{formatRange(b.effective_start, b.effective_end)}</div>
            <div className="mt-1"><StatusBadge status={b.status_derived} /></div>
          </div>
        ))}
      </div>
    </Card>
  );
}

function HistoryList({ blocks }: { blocks: ScheduleBlock[] }) {
  if (!blocks.length) return <Card className="p-6 text-sm text-muted-foreground">No past training blocks yet.</Card>;
  return (
    <Card className="divide-y divide-border">
      {blocks.map((b) => (
        <div key={b.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 p-3">
          <div className="min-w-0">
            <Link to="/admin/blocks/$blockId" params={{ blockId: b.id }} className="truncate text-sm font-semibold hover:underline">
              {b.name}
            </Link>
            <div className="text-xs text-muted-foreground">
              {formatRange(b.effective_start, b.effective_end)}
              {durationLabel(b) ? ` · ${durationLabel(b)}` : ""}
              {b.status_derived === "EndedEarly" && b.original_end
                ? ` · originally ended ${pretty(b.original_end)}`
                : ""}
            </div>
          </div>
          <StatusBadge status={b.status_derived} />
        </div>
      ))}
    </Card>
  );
}

/* ───────────────────────── Calendar ───────────────────────── */

function ScheduleCalendarView({
  blocks,
  workouts,
}: {
  blocks: ScheduleBlock[];
  workouts: CalendarWorkout[];
}) {
  const today = todayISO();
  const [mode, setMode] = useState<"month" | "week">("month");
  const [cursor, setCursor] = useState(today.slice(0, 7));
  const [weekStart, setWeekStart] = useState(() => {
    const d = parseISO(today);
    return addDaysISO(today, -d.getDay());
  });

  const byDate = useMemo(() => {
    const m = new Map<string, CalendarWorkout[]>();
    for (const w of workouts) {
      if (!m.has(w.date)) m.set(w.date, []);
      m.get(w.date)!.push(w);
    }
    return m;
  }, [workouts]);

  const spans = blocks.filter((b) => b.effective_start && b.status_derived !== "Archived");

  const [y, m] = cursor.split("-").map(Number);
  const firstWeekday = new Date(y, m - 1, 1).getDay();
  const daysInMonth = new Date(y, m, 0).getDate();
  const cells: (string | null)[] = [];
  for (let i = 0; i < firstWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(`${cursor}-${String(d).padStart(2, "0")}`);

  const shiftMonth = (delta: number) => {
    const d = new Date(y, m - 1 + delta, 1);
    setCursor(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  };

  const weekDays = Array.from({ length: 7 }, (_, i) => addDaysISO(weekStart, i));

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <div className="flex min-w-0 items-center gap-1">
          <Button size="icon" variant="ghost" className="h-9 w-9" onClick={() => (mode === "month" ? shiftMonth(-1) : setWeekStart(addDaysISO(weekStart, -7)))}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0 truncate text-sm font-semibold">
            {mode === "month"
              ? new Date(y, m - 1).toLocaleDateString(undefined, { month: "long", year: "numeric" })
              : `${pretty(weekStart)} – ${pretty(addDaysISO(weekStart, 6))}`}
          </div>
          <Button size="icon" variant="ghost" className="h-9 w-9" onClick={() => (mode === "month" ? shiftMonth(1) : setWeekStart(addDaysISO(weekStart, 7)))}>
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex gap-1 rounded-lg border border-border bg-muted/30 p-1">
          {(["month", "week"] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setMode(k)}
              className={cn(
                "min-h-[36px] rounded-md px-3 text-xs font-semibold capitalize",
                mode === k ? "bg-background shadow-sm" : "text-muted-foreground",
              )}
            >
              {k}
            </button>
          ))}
        </div>
      </div>

      {/* Block spans make transitions obvious */}
      {spans.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[11px]">
          {spans.map((b) => (
            <span
              key={b.id}
              className={cn(
                "inline-flex min-w-0 items-center gap-1 rounded-full border px-2 py-1",
                statusTone(b.status_derived),
              )}
            >
              <Dot className="h-3 w-3 shrink-0" />
              <span className="truncate">{b.name}</span>
              <span className="shrink-0 opacity-70">{formatRange(b.effective_start, b.effective_end)}</span>
            </span>
          ))}
        </div>
      )}

      {mode === "month" ? (
        <Card className="overflow-hidden p-0">
          <div className="grid grid-cols-7 gap-px bg-border text-[10px]">
            {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
              <div key={i} className="bg-muted/40 px-1 py-1 text-center font-semibold uppercase">{d}</div>
            ))}
            {cells.map((iso, i) => (
              <div key={i} className={cn("min-h-[64px] bg-background p-1", iso === today && "ring-1 ring-inset ring-primary")}>
                {iso && (
                  <>
                    <div className={cn("text-[10px] font-semibold", iso === today && "text-primary")}>
                      {Number(iso.slice(8))}
                    </div>
                    {(byDate.get(iso) ?? []).map((w) => (
                      <div
                        key={w.id}
                        title={`${w.blockName ?? ""} · ${w.title}`}
                        className={cn(
                          "mt-0.5 truncate rounded px-1 text-[9px]",
                          w.completed
                            ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
                            : iso < today
                              ? "bg-rose-500/20 text-rose-700 dark:text-rose-300"
                              : "bg-secondary/70 text-foreground",
                        )}
                      >
                        {w.title}
                      </div>
                    ))}
                  </>
                )}
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-border p-2 text-[10px] text-muted-foreground">
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded bg-emerald-500/60" /> Completed</span>
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded bg-secondary" /> Scheduled</span>
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded bg-rose-500/50" /> Missed</span>
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded ring-1 ring-primary" /> Today</span>
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-[repeat(7,minmax(0,1fr))]">
          {weekDays.map((iso) => (
            <Card key={iso} className={cn("min-w-0 p-2", iso === today && "border-primary/50")}>
              <div className="text-[10px] font-semibold uppercase text-muted-foreground">
                {format(parseISO(iso), "EEE d")}
                {iso === today && <span className="ml-1 text-primary">Today</span>}
              </div>
              <div className="mt-1 space-y-1">
                {(byDate.get(iso) ?? []).map((w) => (
                  <div
                    key={w.id}
                    className={cn(
                      "truncate rounded px-1.5 py-1 text-[11px]",
                      w.completed ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-secondary/60",
                    )}
                  >
                    {w.title}
                  </div>
                ))}
                {!(byDate.get(iso) ?? []).length && <div className="text-[11px] text-muted-foreground">Rest</div>}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

/* ───────────────────────── Dialogs ───────────────────────── */

const DIALOG_CLASS =
  "max-h-[calc(100dvh-1.5rem)] w-[calc(100vw-1.5rem)] gap-3 overflow-y-auto sm:max-w-lg " +
  "pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]";

export function EndBlockEarlyDialog({
  block, blocks, open, onOpenChange, onDone, trainingDays,
}: {
  block: ScheduleBlock;
  blocks: ScheduleBlock[];
  trainingDays?: readonly string[] | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone: () => void;
}) {
  const today = todayISO();
  const preview = useServerFn(previewEndBlockEarlyFn);
  const endEarly = useServerFn(endBlockEarlyFn);
  const setSchedule = useServerFn(setBlockScheduleFn);
  const [newEnd, setNewEnd] = useState(block.effective_end && block.effective_end > today ? today : block.effective_end ?? today);
  const [info, setInfo] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const candidates = blocks.filter((b) => !!block.prep_id && b.prep_id === block.prep_id && b.id !== block.id && b.client_visible !== false && b.status_derived === "Upcoming" && !!b.effective_start && b.effective_start > (block.effective_start ?? today)).sort((a, b) => String(a.effective_start).localeCompare(String(b.effective_start)));
  const [startNext, setStartNext] = useState(candidates.length === 1);
  const [nextId, setNextId] = useState(candidates[0]?.id ?? "");
  const [nextStart, setNextStart] = useState(nextEligibleTrainingDate(addDaysISO(newEnd, 1), trainingDays));

  const loadPreview = async (date: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    try {
      setInfo(await preview({ data: { blockId: block.id, newEnd: date } }));
    } catch (e: any) {
      toast.error(e.message ?? "Could not preview this change");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={DIALOG_CLASS}>
        <DialogHeader>
          <DialogTitle>End block early</DialogTitle>
          <DialogDescription>
            Pick any date. Completed workouts, logged sets and history are never changed — only future
            sessions come off the calendar.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div>
            <Label htmlFor="new-end">New final date</Label>
            <Input
              id="new-end"
              type="date"
              min={today}
              max={block.effective_end ? addDaysISO(block.effective_end, -1) : undefined}
              className="min-h-[44px]"
              value={newEnd}
              onChange={(e) => {
                setNewEnd(e.target.value);
                if (e.target.value) setNextStart(nextEligibleTrainingDate(addDaysISO(e.target.value, 1), trainingDays));
                setInfo(null);
                void loadPreview(e.target.value);
              }}
              onBlur={() => void loadPreview(newEnd)}
            />
            <p className="mt-1 text-[11px] text-muted-foreground">
              Currently ends {pretty(block.effective_end)}
            </p>
          </div>

          <Button type="button" size="sm" variant="outline" className="min-h-[40px]" onClick={() => void loadPreview(newEnd)}>
            Preview changes
          </Button>

          {info && (
            <div className="rounded-md border border-border bg-secondary/20 p-3 text-xs">
              <div>Current end: <span className="font-semibold">{pretty(info.currentEnd)}</span></div>
              <div>New end: <span className="font-semibold">{pretty(info.newEnd)}</span></div>
              <div className="mt-1">
                Future workouts affected: <span className="font-semibold">{info.affectedCount}</span>
              </div>
              <div>Completed workouts: <span className="font-semibold">preserved</span></div>
              {info.affected?.length > 0 && (
                <ul className="mt-1 list-disc pl-4 text-muted-foreground">
                  {info.affected.map((a: any) => (
                    <li key={a.id}>{pretty(a.date)} — {a.title}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {candidates.length > 0 && (
            <div className="rounded-md border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-xs">Advance the next block</Label>
                <Switch checked={startNext} onCheckedChange={setStartNext} />
              </div>
              {startNext && (
                <div className="mt-3 space-y-2">
                  <Select value={nextId} onValueChange={setNextId}>
                    <SelectTrigger className="min-h-[44px]"><SelectValue placeholder="Choose block" /></SelectTrigger>
                    <SelectContent>
                      {candidates.map((b) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <div>
                    <Label htmlFor="next-start" className="text-xs">Next block starts</Label>
                    <Input id="next-start" type="date" className="min-h-[44px]" value={nextStart} onChange={(e) => setNextStart(e.target.value)} />
                    {blockGap(newEnd, nextStart, trainingDays).days > 0 && (
                      <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                        {blockGap(newEnd, nextStart, trainingDays).days}-day training gap (allowed)
                      </p>
                    )}
                    {nextStart <= newEnd && (
                      <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                        Overlaps the block you are ending.
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" className="min-h-[44px]" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            className="min-h-[44px]"
            disabled={busy || !newEnd || newEnd < today || (!!block.effective_start && newEnd < block.effective_start) || (!!block.effective_end && newEnd >= block.effective_end) || (startNext && (!nextId || !nextStart || nextStart <= newEnd))}
            onClick={async () => {
              setBusy(true);
              try {
                await endEarly({ data: { blockId: block.id, newEnd } });
                if (startNext && nextId) {
                  // the next block is starting: visible, its workouts on their training days
                  await setSchedule({ data: { blockId: nextId, startDate: nextStart, start: true } });
                }
                toast.success(`Block ends ${pretty(newEnd)}`);
                onDone();
              } catch (e: any) {
                toast.error(e.message ?? "Could not end this block");
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            {startNext ? "Confirm schedule change" : `End block ${newEnd ? format(parseISO(newEnd), "MMM d") : ""}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Individual future block editing uses the same atomic program scheduler. */
export function ChangeBlockDatesDialog(props: {
  clientId: string; block: ScheduleBlock; open: boolean; onOpenChange: (v: boolean) => void; onDone: () => void; initialStart?: string | null;
}) {
  const roster = useClientTrainingSchedule(props.clientId);
  const read = useServerFn(getClientSchedule);
  const schedule = useQuery({ queryKey: ["client-schedule", props.clientId], queryFn: () => read({ data: { clientId: props.clientId } }), enabled: props.open });
  const eligible = props.block.status_derived === "Upcoming" && !!props.block.prep_id && props.block.client_visible === true && !!props.block.start_date && props.block.start_date >= todayISO();
  const sequence = futureProgramSequence(roster.data?.blocks ?? [], props.block, todayISO());
  if (eligible && roster.isLoading) return <Dialog open={props.open} onOpenChange={props.onOpenChange}><DialogContent className={DIALOG_CLASS}><DialogHeader><DialogTitle>Block schedule</DialogTitle><DialogDescription>Loading program dates…</DialogDescription></DialogHeader></DialogContent></Dialog>;
  if (eligible && sequence.length) return <ChangeProgramDatesDialog clientId={props.clientId} blocks={sequence} trainingDays={(schedule.data as any)?.client?.committed_training_days ?? null} open={props.open} onOpenChange={props.onOpenChange} onDone={props.onDone} individual initialStart={props.initialStart} />;
  return <ActiveBlockDatesDialog {...props}/>;
}

function ActiveBlockDatesDialog({
  clientId, block, open, onOpenChange, onDone, initialStart,
}: {
  clientId: string;
  block: ScheduleBlock;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone: () => void;
  /** Fix dates on a gap: open on the day after the block before it ends */
  initialStart?: string | null;
}) {
  const setSchedule = useServerFn(setBlockScheduleFn);
  const originalStart = blockCoverStart(block) ?? todayISO();
  const originalEnd = blockCoverEnd(block) ?? "";
  const [start, setStart] = useState(initialStart ?? originalStart);
  const [end, setEnd] = useState(originalEnd);
  const [endTouched, setEndTouched] = useState(false);
  const [manualEnd, setManualEnd] = useState(false);
  const [dateTarget, setDateTarget] = useState<"start" | "end" | "inspect">("inspect");
  const [shift, setShift] = useState(true);
  const [busy, setBusy] = useState(false);

  const dur = Number(block.week_duration_days ?? 7) || 7;
  const computedEnd = start === originalStart && originalEnd >= start ? originalEnd : block.weeks && start ? addDaysISO(start, Number(block.weeks) * dur - 1) : "";
  const effectiveEnd = endTouched ? end : computedEnd;
  const [selected, setSelected] = useState(initialStart ?? originalStart);
  const [addDate, setAddDate] = useState<string | null>(null);
  const [moveTarget, setMoveTarget] = useState<TrainingCalendarTarget | null>(null);
  const qc = useQueryClient();
  const refreshCalendar = () => {
    invalidateScheduleQueries(qc, { clientId });
    void qc.invalidateQueries({ queryKey: clientTrainingScheduleKey(clientId) });
  };
  const chooseStart = (date: string) => { if (!date) return; if (date !== start) { setEndTouched(false); setManualEnd(false); setEnd(""); } setStart(date); };
  const selectDate = (date: string) => { setSelected(date); if (dateTarget === "start") { chooseStart(date); setDateTarget("inspect"); } else if (dateTarget === "end" && date >= start) { setEnd(date); setEndTouched(true); setManualEnd(true); setDateTarget("inspect"); } };

  return (<>
    <Dialog open={open && !addDate && !moveTarget} onOpenChange={onOpenChange}>
      <DialogContent className={cn(DIALOG_CLASS, "sm:max-w-xl")}>
        <DialogHeader>
          <DialogTitle>Block schedule</DialogTitle>
          <DialogDescription>{block.name ?? "Training block"} · {block.weeks ?? "—"} weeks</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" disabled={originalStart < todayISO()} variant={dateTarget === "start" ? "default" : "outline"} className="h-auto min-h-[52px] flex-col items-start gap-0 p-3" onClick={() => setDateTarget("start")}>
            <span className="text-xs opacity-80">{originalStart < todayISO() ? "Start · history" : "Start · tap to change"}</span><span>{pretty(start)}</span>
          </Button>
          <Button type="button" variant={dateTarget === "end" ? "default" : "outline"} className="h-auto min-h-[52px] flex-col items-start gap-0 p-3" onClick={() => setDateTarget("end")}>
            <span className="text-xs opacity-80">End · tap to change</span><span>{pretty(effectiveEnd)}</span>
          </Button>
        </div>
        {dateTarget !== "inspect" && <p className="text-xs font-medium" role="status">Select the {dateTarget} date on the calendar.</p>}
        <TrainingDateCalendar clientId={clientId} selected={selected} onSelect={selectDate} editing={{ blockId: block.id, start, end: effectiveEnd }} onAdd={setAddDate} onMove={setMoveTarget} />
        {manualEnd && <Button type="button" variant="ghost" size="sm" onClick={() => { setManualEnd(false); setEndTouched(false); }}>Restore automatic end date</Button>}
        {effectiveEnd && (effectiveEnd < start || effectiveEnd < computedEnd) && <p role="alert" className="text-xs text-destructive">Use End block early to shorten a block safely.</p>}
        <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">Scheduling options</summary>
          <div className="mt-2 flex items-center justify-between gap-2"><Label>Move upcoming workouts</Label><Switch checked={shift} onCheckedChange={setShift} /></div>
        </details>
        <p className="text-xs text-muted-foreground">Past and started workouts stay unchanged.</p>
        <DialogFooter className="sticky bottom-0 z-10 gap-2 border-t border-border bg-card py-2">
          <Button variant="outline" className="min-h-[44px]" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            className="min-h-[44px]"
            disabled={busy || !start || !effectiveEnd || effectiveEnd < start || effectiveEnd < computedEnd || (start === originalStart && effectiveEnd === originalEnd)}
            onClick={async () => {
              setBusy(true);
              try {
                const res: any = await setSchedule({
                  data: {
                    blockId: block.id,
                    startDate: start,
                    endDate: (endTouched ? end : computedEnd) || null,
                    shiftWorkouts: shift,
                  },
                });
                toast.success("Dates saved", {
                  description: res?.placedOnTrainingDays
                    ? "Its workouts are on their training days."
                    : res?.movedWorkouts ? `${res.movedWorkouts} workouts moved` : undefined,
                });
                onDone();
              } catch (e: any) {
                toast.error(e.message ?? "Could not save dates");
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save dates
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {addDate && <ScheduleWorkoutSheet key={addDate} open clientId={clientId} initialDate={parseISO(addDate)} onOpenChange={v => { if (!v) { setAddDate(null); refreshCalendar(); } }} />}
    {moveTarget && <MoveWorkoutSheet open dayId={moveTarget.dayId} scheduledWorkoutId={moveTarget.instanceId} clientId={clientId} coachControls currentScheduledDate={parseISO(moveTarget.date)} onOpenChange={v => { if (!v) { setMoveTarget(null); refreshCalendar(); } }} />}
  </>);
}

export function AddNextBlockDialog({
  open, onOpenChange, clientId, blocks, current, onDone, onAssignLibrary, initialBlockId, trainingDays,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  clientId: string;
  clientName?: string | null;
  blocks: ScheduleBlock[];
  current: ScheduleBlock | null;
  onDone: () => void;
  onAssignLibrary: () => void;
  /** Pre-picks this block (the Training tab's Schedule on a draft). */
  initialBlockId?: string | null;
  /** the client's training days: a gap is only a day they'd train on */
  trainingDays?: readonly string[] | null;
}) {
  const setSchedule = useServerFn(setBlockScheduleFn);
  const assignDraft = useServerFn(assignIntelDraftFn);
  // Built blocks not on the calendar, upcoming ones, and any dated block the client can't see yet
  // (dated by hand but never started: Devin's Nov 9 program).
  const candidates = blocks.filter((b) => {
    const s = b.status_derived;
    if (b.client_visible === false) return s === "Draft" || s === "Upcoming" || s === "Active";
    return b.id !== current?.id && (s === "Draft" || s === "Upcoming");
  });
  const [blockId, setBlockId] = useState(
    (initialBlockId && candidates.some((b) => b.id === initialBlockId) ? initialBlockId : null) ?? candidates[0]?.id ?? "",
  );
  // A program written with Generate Next Program goes on whole (its blocks back to back), through
  // the same Assign as its own page: visible to the client, workouts on their training days.
  const drafts = useQuery({
    queryKey: ["intel-ready-drafts", clientId],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("program_intel_jobs")
        .select("id, result, options")
        .eq("client_id", clientId)
        .eq("kind", "generate")
        .eq("status", "ready");
      if (error) throw new Error(error.message);
      return ((data ?? []) as Array<{ id: string; result: any; options: any }>).map((j) => ({
        id: j.id,
        blockIds: ((j.result?.blockIds ?? []) as string[]).filter(Boolean),
        failed: j.result?.audit?.overall === "failed" || j.result?.draftEdited === true,
        programName: typeof j.result?.program?.program_name === "string" ? j.result.program.program_name : null,
        explicitStart: Array.isArray(j.options?.edited) && j.options.edited.includes("startDate") ? j.result?.setup?.startDate ?? null : null,
      }));
    },
  });
  const draft = (drafts.data ?? []).find((d) => d.blockIds.includes(blockId)) ?? null;
  const draftBlocks = draft ? draft.blockIds.map((id) => blocks.find((b) => b.id === id)).filter((b): b is ScheduleBlock => !!b) : [];
  const exclude = useMemo(() => new Set(draft ? draft.blockIds : [blockId]), [draft, blockId]);
  const best = useMemo(() => bestNextStart(blocks, todayISO(), exclude), [blocks, exclude]);
  const [picked, setPicked] = useState<string | null>(null);
  const chosenStart = draft ? draft.explicitStart : blocks.find((b) => b.id === blockId)?.start_date ?? null;
  const start = picked ?? defaultStartFor(chosenStart, best.date);
  const [ack, setAck] = useState(false);
  const [overlapAck, setOverlapAck] = useState(false);
  const changeStart = (date: string) => {
    setPicked(date || null);
    setOverlapAck(false);
  };
  const [busy, setBusy] = useState(false);

  const chosen = candidates.find((b) => b.id === blockId) ?? null;
  const dur = Number(chosen?.week_duration_days ?? 7) || 7;
  const totalWeeks = draft ? draftBlocks.reduce((n, b) => n + (Number(b.weeks) || 0), 0) : Number(chosen?.weeks ?? 0);
  const expectedEnd = totalWeeks ? addDaysISO(start, totalWeeks * dur - 1) : null;
  const before = best.after;
  const gap = blockGap(blockCoverEnd(before), start, trainingDays).days;
  const coveredEnd = blockCoverEnd(before);
  const overlaps = !!coveredEnd && start <= coveredEnd;

  const run = async () => {
    if (!drafts.data || drafts.isError || (overlaps && !overlapAck)) return;
    setBusy(true);
    try {
      if (draft) {
        const r: any = await assignDraft({ data: { jobId: draft.id, startDate: start, acknowledgeAudit: ack, allowOverlap: overlaps && overlapAck } });
        toast.success(`Program starts ${pretty(start)}`, { description: r?.placedOnTrainingDays ? "Its workouts are on their training days." : undefined });
      } else {
        const r: any = await setSchedule({ data: { blockId, startDate: start, start: true } });
        toast.success(`Block starts ${pretty(start)}`, { description: r?.placedOnTrainingDays ? "Its workouts are on their training days." : undefined });
      }
      onDone();
    } catch (e: any) {
      toast.error(e.message ?? "Could not start this block");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={DIALOG_CLASS}>
        <DialogHeader>
          <DialogTitle>{chosen?.client_visible === false ? "Start program" : "Add next block"}</DialogTitle>
          <DialogDescription>
            {chosen?.client_visible === false
              ? "They can't see it yet. Starting it shows it to them and puts its workouts on their training days."
              : "Start one of this client's programmed blocks, or assign a new one from the library."}
          </DialogDescription>
        </DialogHeader>

        {candidates.length === 0 ? (
          <div className="space-y-3 text-sm text-muted-foreground">
            <p>No programmed block is waiting. Assign one from the program library.</p>
            <Button className="min-h-[44px]" onClick={onAssignLibrary}>
              <Layers className="mr-1 h-4 w-4" /> Assign from Library
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <Label>Block</Label>
              <Select value={blockId} onValueChange={(v) => { setBlockId(v); setPicked(null); setAck(false); setOverlapAck(false); }}>
                <SelectTrigger className="min-h-[44px]"><SelectValue placeholder="Choose block" /></SelectTrigger>
                <SelectContent>
                  {candidates.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}{b.weeks ? ` · ${b.weeks} weeks` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {draft && draftBlocks.length > 1 && (
                <p className="mt-1 text-[12px] text-muted-foreground" data-generated-draft>
                  All {draftBlocks.length} blocks ({totalWeeks} weeks) will be scheduled consecutively with this one action.
                </p>
              )}
            </div>
            <div>
              <Label htmlFor="next-block-start">Start date</Label>
              <Input id="next-block-start" type="date" className="min-h-[44px]" value={start} onChange={(e) => changeStart(e.target.value)} />
              {open && blockId && <AssignmentTrainingCalendar clientId={clientId} start={start} onStartChange={changeStart} blockIds={draft ? draft.blockIds : [blockId]} programName={draft?.programName} generated={!!draft} />}
              <div className="mt-1 flex items-center justify-between gap-2 text-[12px] text-muted-foreground" data-best-start>
                <span>Best start: {pretty(best.date)}, {best.why}{before?.effective_end ? ` (${pretty(before.effective_end)})` : ""}.</span>
                {start !== best.date && (
                  <Button size="sm" variant="ghost" className="h-8 shrink-0 px-2 text-[12px]" onClick={() => changeStart(best.date)}>
                    Use it
                  </Button>
                )}
              </div>
            </div>
            <div className="rounded-md border border-border bg-secondary/20 p-3 text-xs">
              <div>Start: <span className="font-semibold">{pretty(start)}</span></div>
              <div>Expected end: <span className="font-semibold">{pretty(expectedEnd)}</span></div>
              {gap > 0 && <div className="mt-1 text-amber-600 dark:text-amber-400">{gap} training day{gap === 1 ? "" : "s"} with nothing planned after {before?.name ?? "the last block"} (allowed)</div>}
              {overlaps && (
                <div className="mt-1 inline-flex items-start gap-1 text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  Overlaps {before?.name ?? "the last block"} ({formatRange(before?.effective_start, before?.effective_end)}).
                </div>
              )}
              {draft && draftBlocks.length > 1 && <div className="mt-2 space-y-1 border-t border-border pt-2">{draftBlocks.map((b,i)=>{const offset=draftBlocks.slice(0,i).reduce((n,x)=>n+(Number(x.weeks)||0)*7,0);return <div key={b.id} className="flex justify-between gap-2"><span>Block {i+1}</span><span>{pretty(addDaysISO(start,offset))} – {pretty(addDaysISO(start,offset+(Number(b.weeks)||1)*7-1))}</span></div>;})}</div>}
              <div className="mt-1 text-muted-foreground">They\'ll see it, with its workouts on their training days.</div>
            </div>
            {drafts.isError && <p className="text-xs text-destructive">Could not load the full program. <button type="button" className="underline" onClick={()=>void drafts.refetch()}>Retry</button></p>}
            {overlaps && <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={overlapAck} onChange={e=>setOverlapAck(e.target.checked)} /><span>I have reviewed the overlapping dates.</span></label>}
            {draft?.failed && (
              <label className="flex items-start gap-2 text-[12px]">
                <input type="checkbox" className="mt-0.5 h-4 w-4" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                <span>Its quality check failed. Start it anyway (you've reviewed it).</span>
              </label>
            )}
            <Button variant="ghost" size="sm" className="min-h-[40px]" onClick={onAssignLibrary}>
              <ArrowRightLeft className="mr-1 h-4 w-4" /> Use a library program instead
            </Button>
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button variant="outline" className="min-h-[44px]" onClick={() => onOpenChange(false)}>Cancel</Button>
          {candidates.length > 0 && (
            <Button className="min-h-[44px]" disabled={busy || !drafts.data || drafts.isError || !blockId || !start || (!!draft?.failed && !ack) || (overlaps && !overlapAck)} onClick={run}>
              {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} {draft && draftBlocks.length > 1 ? "Schedule all blocks" : "Start block"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


/** One date for the unstarted remainder of the assigned program. */
export function ChangeProgramDatesDialog({ clientId, blocks, trainingDays, open, onOpenChange, onDone, individual = false, initialStart }: {
  clientId: string;
  blocks: ScheduleBlock[];
  trainingDays: readonly string[] | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
  individual?: boolean;
  initialStart?: string | null;
}) {
  const save = useServerFn(rescheduleFutureProgramFn);
  const today = todayISO();
  const roster = useClientTrainingSchedule(clientId);
  const [start, setStart] = useState(() => initialStart ?? (blocks[0] ? smartProgramStart(blocks[0], roster.data?.blocks ?? [], today) : mondayOnOrAfter(today)));
  const [scope, setScope] = useState<"following" | "single">("following");
  const scoped = scope === "single" ? blocks.slice(0,1) : blocks;
  const [selected, setSelected] = useState(start);
  const [mode, setMode] = useState<"smart" | "custom">(() => savedProgramScheduleMode(blocks[0]));
  const [overrides, setOverrides] = useState<BlockDateOverride[]>(() => blocks.map(savedBlockDateOverride));
  const [editingId, setEditingId] = useState<string | null>(individual ? blocks[0]?.id ?? null : null);
  const [addDate, setAddDate] = useState<string | null>(null);
  const [moveTarget, setMoveTarget] = useState<TrainingCalendarTarget | null>(null);
  const qc = useQueryClient();
  const refreshCalendar = () => invalidateScheduleQueries(qc, { clientId });
  const [busy, setBusy] = useState(false);
  const edit = (id: string, patch: Partial<BlockDateOverride>) => setOverrides(prev => [...prev.filter(o => o.blockId !== id), { ...prev.find(o => o.blockId === id), blockId: id, ...patch }]);
  let preview: ReturnType<typeof planSmartProgramDates> = [];
  let issue = !trainingDays?.length ? "Set committed training days first." : start < today ? "Choose today or a later start." : "";
  if (!issue) { try { preview = planSmartProgramDates(scoped, start, { mode, overrides }); } catch (e: any) { issue = e.message; } }
  const run = async () => {
    if (issue || busy || !preview.length) return;
    setBusy(true);
    try {
      const result = await save({ data: { anchorId: blocks[0].id, startDate: start, blockIds: scoped.map(b => b.id), mode, scope, overrides: overrides.filter(o => scoped.some(b => b.id === o.blockId)) } });
      toast.success("Program dates saved", { description: `${result.changed} blocks rescheduled.` });
      onDone();
    } catch (e: any) { toast.error(e.message ?? "Could not move the program."); }
    finally { setBusy(false); }
  };
  return <><Dialog open={open && !addDate && !moveTarget} onOpenChange={v => { if (!busy) onOpenChange(v); }}>
    <DialogContent className={cn(DIALOG_CLASS, "sm:max-w-2xl")}>
      <DialogHeader><DialogTitle>{individual ? "Block schedule" : "Program schedule"}</DialogTitle><DialogDescription>Adjust upcoming blocks. Training history stays unchanged.</DialogDescription></DialogHeader>
      {individual && blocks.length > 1 && <div className="grid grid-cols-2 gap-2"><Button type="button" variant={scope === "following" ? "default" : "outline"} onClick={() => setScope("following")}>This + following</Button><Button type="button" variant={scope === "single" ? "default" : "outline"} onClick={() => setScope("single")}>This block only</Button></div>}
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant={mode === "smart" ? "default" : "outline"} onClick={() => setMode("smart")}>Smart Schedule</Button>
        <Button type="button" variant={mode === "custom" ? "default" : "outline"} onClick={() => setMode("custom")}>Custom</Button>
      </div>
      <div className="flex items-center gap-3"><Label htmlFor="program-start" className="shrink-0">{individual ? "Block start" : "Program start"}</Label><Input id="program-start" type="date" min={today} value={start} onChange={e => { setStart(e.target.value); if(e.target.value) setSelected(e.target.value); }} /></div>
      <p className="text-xs text-muted-foreground">{mode === "smart" ? "Monday starts · consecutive blocks · committed workout days" : "Exact start dates · subsequent blocks follow automatically"}</p>
      <TrainingDateCalendar clientId={clientId} selected={selected} onSelect={setSelected} incoming={{ blockIds: scoped.map(b => b.id), start, sequential: true, mode, overrides }} onAdd={setAddDate} onMove={setMoveTarget} />
      <Button variant="outline" size="sm" type="button" className="w-full" onClick={() => setStart(selected)} disabled={selected < today || selected === start}>Use selected date as start</Button>
      <div className="space-y-1">
        <p className="text-sm font-semibold">{individual && scope === "single" ? "Block dates" : "Upcoming blocks"}</p>
        {scoped.map((block, i) => {
          const p = preview.find(x => x.blockId === block.id);
          const o = overrides.find(x => x.blockId === block.id);
          const gap = o?.breakBefore;
          return <div key={block.id} className="border-t border-border py-2 space-y-2">
            <button type="button" className="flex w-full items-center justify-between gap-2 text-left" onClick={() => setEditingId(editingId === block.id ? null : block.id)}>
              <span className="min-w-0"><span className="block truncate text-sm font-medium">{block.name ?? `Block ${i+1}`}</span><span className="block text-xs text-muted-foreground">{p ? `${pretty(p.start)} – ${pretty(p.end)}` : "Review dates"} · {block.weeks} weeks</span>{gap && <span className="block text-xs text-muted-foreground">Vacation / Break · {formatRange(gap.start, gap.end)}</span>}</span>
              <Pencil className="h-4 w-4 shrink-0 text-muted-foreground"/>
            </button>
            {editingId === block.id && <div className="space-y-2 rounded-md bg-muted/30 p-3">
              <Label>Custom block start</Label>
              <div className="flex gap-2"><Input type="date" value={o?.start ?? ""} min={today} onChange={e => edit(block.id, { start: e.target.value || undefined })}/><Button variant="outline" size="sm" type="button" onClick={() => edit(block.id,{start:undefined})}>Auto</Button></div>
              <Label>Custom block end</Label>
              <div className="flex gap-2"><Input type="date" value={o?.end ?? ""} min={p?.end ?? today} onChange={e => edit(block.id, { end: e.target.value || undefined })}/><Button variant="outline" size="sm" type="button" onClick={() => edit(block.id,{end:undefined})}>Auto</Button></div>
              {gap ? <><div className="grid grid-cols-2 gap-2"><div><Label>Break start</Label><Input type="date" value={gap.start} onChange={e => edit(block.id,{breakBefore:{...gap,start:e.target.value}})}/></div><div><Label>Break end</Label><Input type="date" min={gap.start} value={gap.end} onChange={e => edit(block.id,{breakBefore:{...gap,end:e.target.value}})}/></div></div><Button type="button" size="sm" variant="ghost" onClick={() => edit(block.id,{breakBefore:null})}>Remove vacation / break</Button></> : <Button variant="outline" size="sm" type="button" onClick={() => { const from = i === 0 ? start : addDaysISO(preview[i-1]?.end ?? start, 1); edit(block.id,{breakBefore:{start:from,end:addDaysISO(from,6)}}); }}>+ Vacation / Break</Button>}
              <p className="text-xs text-muted-foreground">Breaks pause training before this block. The next block adjusts automatically.</p>
            </div>}
          </div>;
        })}
      </div>
      {issue && <p role="alert" className="text-xs text-destructive">{issue}</p>}
      <DialogFooter className="sticky bottom-0 z-10 gap-2 border-t border-border bg-card py-2"><Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={!!issue || busy || !preview.length} onClick={run}>{busy && <Loader2 className="mr-1 h-4 w-4 animate-spin"/>} Save schedule</Button></DialogFooter>
    </DialogContent>
  </Dialog>
  {addDate && <ScheduleWorkoutSheet key={addDate} open clientId={clientId} initialDate={parseISO(addDate)} onOpenChange={v => { if (!v) { setAddDate(null); refreshCalendar(); } }} />}
  {moveTarget && <MoveWorkoutSheet open dayId={moveTarget.dayId} scheduledWorkoutId={moveTarget.instanceId} clientId={clientId} coachControls currentScheduledDate={parseISO(moveTarget.date)} onOpenChange={v => { if (!v) { setMoveTarget(null); refreshCalendar(); } }} />}
  </>;
}
