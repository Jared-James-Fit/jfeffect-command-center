import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { addDays, addMonths, endOfMonth, endOfWeek, format, isSameMonth, parseISO, startOfMonth, startOfWeek } from "date-fns";
import { CalendarPlus, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WorkoutStatusMark } from "@/components/workouts/workout-status-mark";
import { buildScheduleChips } from "@/lib/schedule-calendar-chips";
import { coachMark, coachStatus, STATUS_WORD, workoutName } from "@/lib/coach-schedule";
import { addDaysISO, blockCoverEnd, blockCoverStart, formatRange, todayISO, nextEligibleTrainingDate, type ScheduleBlock } from "@/lib/block-schedule-model";
import { useClientTrainingSchedule } from "@/lib/use-client-training-schedule";
import { getClientSchedule } from "@/lib/schedule-bulk.functions";
import { colorClass, resolveBlockType } from "@/lib/block-types";
import { useBlockTypeLibrary } from "@/lib/block-types-queries";
import { cn } from "@/lib/utils";
import { normalizeCommittedDays, planCommittedRealign, todayInTimeZone } from "@/lib/committed-schedule-realign";

export type TrainingCalendarTarget = { dayId: string; instanceId: string | null; date: string };

type Props = {
  clientId: string;
  selected: string;
  onSelect: (date: string) => void;
  editing?: { blockId: string; start: string; end: string };
  incoming?: { blockIds: readonly string[]; start: string; programName?: string | null; generated?: boolean; sequential?: boolean };
  onAdd?: (date: string) => void;
  onMove?: (target: TrainingCalendarTarget) => void;
};

/** Calendar dates are local ISO days. Workout colours are status marks;
 * block colours are the existing coach-defined block type palette. */
export function TrainingDateCalendar({ clientId, selected, onSelect, editing, incoming, onAdd, onMove }: Props) {
  const read = useServerFn(getClientSchedule);
  const schedule = useQuery({ queryKey: ["client-schedule", clientId], queryFn: () => read({ data: { clientId } }), enabled: !!clientId });
  const roadmap = useClientTrainingSchedule(clientId);
  const { library } = useBlockTypeLibrary();
  const today = todayISO();
  const [month, setMonth] = useState(() => startOfMonth(parseISO(selected || today)));
  useEffect(() => { if (selected) setMonth(startOfMonth(parseISO(selected))); }, [selected]);
  const data = schedule.data as any;
  const incomingIds = new Set(incoming?.blockIds ?? []);
  const blocks = (roadmap.data?.blocks ?? []).filter(b => !incomingIds.has(b.id) && (b.id === editing?.blockId || (b.client_visible !== false && b.status_derived !== "Draft" && b.status_derived !== "Archived")));
  const preps = new Map<string, string>((roadmap.data?.preps ?? []).map((p: any) => [p.id, p.title ?? "Training program"] as [string, string]));
  type Span = { block: ScheduleBlock; start: string; end: string; color: ReturnType<typeof colorClass>; preview?: boolean };
  const spans: Span[] = blocks.flatMap(b => {
    const start = b.effective_start ?? blockCoverStart(b), end = b.effective_end ?? blockCoverEnd(b);
    return start && end ? [{ block: b, start, end, color: colorClass(resolveBlockType(b, library).type) }] : [];
  });
  const previewDates = new Map<string, string[]>();
  let previewUnplaced = 0;
  if (incoming?.start && /^\d{4}-\d{2}-\d{2}$/.test(incoming.start) && Number.isFinite(parseISO(incoming.start).getTime()) && data) {
    let cursor = incoming.start;
    const plannedBlocks = incoming.blockIds.map(id => (roadmap.data?.blocks ?? []).find(b => b.id === id)).filter((b): b is ScheduleBlock => !!b);
    const weeks = (data.weeks ?? []).filter((w: any) => incomingIds.has(w.block_id) && !w.archived && !w.deleted_at);
    const weekIds = new Set(weeks.map((w: any) => w.id));
    const days = (data.days ?? []).filter((d: any) => weekIds.has(d.week_id) && !d.archived && !d.deleted_at);
    const committed = normalizeCommittedDays(data.client?.committed_training_days);
    const shifted = plannedBlocks.map(b => {
      const dur = incoming.generated ? 7 : Number(b.week_duration_days ?? 7) || 7;
      const count = incoming.generated ? Math.max(1, weeks.filter((w: any) => w.block_id === b.id).length) : Math.max(1, Number(b.weeks ?? 1));
      const start = incoming.sequential ? nextEligibleTrainingDate(cursor, committed) : cursor;
      const end = addDaysISO(start, count * dur - 1);
      cursor = addDaysISO(end, 1);
      spans.push({ block: b, start, end, color: colorClass(resolveBlockType(b, library).type), preview: true });
      return { id: b.id, start_date: start, week_duration_days: dur };
    });
    const instances = data.scheduledInstances ?? [];
    const result = planCommittedRealign({ committed, blocks: shifted, weeks, days, instances, touchedDayIds: new Set<string>((data.completions ?? []).filter((c: any) => c.completed_at || c.started_at || c.in_progress_at).map((c: any) => c.day_id)), todayISO: todayInTimeZone(data.client?.timezone), role: "coach", includePinned: false });
    const moves = new Map(result.moves.map(m => [m.dayId, m.next]));
    for (const d of days) {
      const date = moves.get(d.id) ?? instances.filter((i: any) => i.source_day_id === d.id).map((i: any) => i.scheduled_date as string).sort()[0] ?? d.scheduled_date;
      const week = weeks.find((w: any) => w.id === d.week_id);
      const span = spans.find(s => s.preview && s.block.id === week?.block_id);
      if (!date || !span || date < span.start || date > span.end) { previewUnplaced++; continue; }
      const list = previewDates.get(date) ?? [];
      list.push(workoutName(d));
      previewDates.set(date, list);
    }
  }
  const blockLabel = (b: ScheduleBlock) => (incomingIds.has(b.id) && incoming?.programName) || preps.get(b.prep_id ?? "") || "Training program";
  const byDate = useMemo(() => {
    const days = new Map<string, any>((data?.days ?? []).map((d: any) => [d.id, d]));
    const weeks = new Map<string, any>((data?.weeks ?? []).map((w: any) => [w.id, w]));
    const map = new Map<string, Array<{ dayId: string; instanceId: string | null; date: string; blockId: string | null; name: string; status: ReturnType<typeof coachStatus>; week: number | null }>>();
    const chips = buildScheduleChips({ days: data?.days ?? [], instances: data?.scheduledInstances ?? [], completions: data?.completions ?? [] });
    for (const chip of chips) {
      const day = days.get(chip.dayId);
      if (!day) continue;
      const week = weeks.get(day.week_id);
      const date = chip.scheduledDate.slice(0, 10);
      const list = map.get(date) ?? [];
      list.push({ dayId: chip.dayId, instanceId: chip.instanceId, date, blockId: week?.block_id ?? null, name: workoutName(day), week: week?.week_index ?? null, status: coachStatus({ date, completion: chip.completion, optional: day.is_optional, todayISO: today }) });
      map.set(date, list);
    }
    return map;
  }, [data, today]);

  const first = startOfMonth(month), last = endOfMonth(month);
  const firstISO = format(first, "yyyy-MM-dd"), lastISO = format(last, "yyyy-MM-dd");
  const monthSpans = spans.filter(b => b.start <= lastISO && b.end >= firstISO);
  const cells: Date[] = [];
  for (let day = startOfWeek(first, { weekStartsOn: 1 }); day <= endOfWeek(last, { weekStartsOn: 1 }); day = addDays(day, 1)) cells.push(day);
  const selectedWorkouts = (byDate.get(selected) ?? []).filter(w => blocks.some(b => b.id === w.blockId));
  const selectedSpans = spans.filter(b => b.start <= selected && selected <= b.end);
  const overlap = editing?.start && editing?.end ? spans.filter(s => s.block.id !== editing.blockId && s.start <= editing.end && s.end >= editing.start) : [];
  const prior = editing ? spans.filter(s => s.block.id !== editing.blockId && s.end < editing.start).sort((a, b) => b.end.localeCompare(a.end))[0] : null;
  const nextStart = prior ? addDaysISO(prior.end, 1) : null;
  const isLoading = schedule.isLoading || roadmap.isLoading;
  const failed = schedule.isError || roadmap.isError;

  return <div className="min-w-0 space-y-3 rounded-lg border border-border p-2.5 sm:p-3" data-training-date-calendar>
    <div className="flex items-center justify-between gap-1">
      <Button type="button" variant="ghost" size="icon" className="h-9 w-9" aria-label="Previous month" onClick={() => setMonth(m => addMonths(m, -1))}><ChevronLeft className="h-4 w-4" /></Button>
      <div className="text-sm font-semibold">{format(month, "MMMM yyyy")}</div>
      <Button type="button" variant="ghost" size="icon" className="h-9 w-9" aria-label="Next month" onClick={() => setMonth(m => addMonths(m, 1))}><ChevronRight className="h-4 w-4" /></Button>
    </div>
    <div className="grid grid-cols-7 gap-1 text-center">
      {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => <span key={i} className="py-1 text-[10px] font-medium text-muted-foreground">{d}</span>)}
      {cells.map(day => {
        const date = format(day, "yyyy-MM-dd");
        const covering = spans.filter(s => s.start <= date && date <= s.end);
        const workouts = (byDate.get(date) ?? []).filter(w => blocks.some(b => b.id === w.blockId));
        const preview = covering.some(s => s.preview) || (!!editing?.start && !!editing?.end && date >= editing.start && date <= editing.end);
        return <button key={date} type="button" aria-pressed={date === selected} aria-label={format(day, "EEEE, MMMM d, yyyy") + ", " + workouts.length + " workouts"}
          onClick={() => { onSelect(date); if (!isSameMonth(day, month)) setMonth(startOfMonth(day)); }}
          className={cn("relative flex min-h-[44px] sm:min-h-[52px] min-w-0 flex-col items-center justify-center gap-1 rounded-md border border-transparent px-0.5 py-1 text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring", !isSameMonth(day, month) && "text-muted-foreground opacity-60", date === today && "font-bold text-primary", preview && "border-primary/30", date === selected && "border-primary bg-primary/10 ring-1 ring-primary")}>
          <span className="tabular-nums">{format(day, "d")}</span>
          <span className="flex h-2.5 items-center justify-center gap-0.5">
            {workouts.slice(0, 3).map(w => <WorkoutStatusMark key={w.instanceId ?? w.dayId} mark={coachMark(w.status)} />)}
            {workouts.length > 3 && <span className="text-[8px]">+{workouts.length - 3}</span>}
            {(previewDates.get(date) ?? []).slice(0, 3).map((name, i) => <span key={i} title={name + " · Preview"} className="h-1.5 w-1.5 rounded-full border border-muted-foreground" />)}
          </span>
          {covering.length > 0 && <span className="absolute inset-x-0.5 bottom-0 flex h-[3px] gap-px overflow-hidden rounded-full">
            {covering.map(s => <span key={s.block.id} className={cn("flex-1", s.color.bar, s.preview && "opacity-50")} />)}
          </span>}
        </button>;
      })}
    </div>
    {isLoading && <p className="text-xs text-muted-foreground" role="status">Loading training schedule…</p>}
    {failed && <p className="text-xs text-destructive" role="alert">Could not load the full schedule. <button type="button" className="underline" onClick={() => { void schedule.refetch(); void roadmap.refetch(); }}>Retry</button></p>}
    {monthSpans.length > 0 && <div className="max-h-36 space-y-2 overflow-y-auto border-t border-border pt-2">
      {monthSpans.map(s => <div key={s.block.id} className="flex items-start gap-2 text-[11px]">
        <span className={cn("mt-1 h-2 w-2 shrink-0 rounded-full", s.color.dot)} />
        <span className="min-w-0 flex-1"><span className="block truncate font-medium" title={s.block.name ?? "Block"}>{s.block.name ?? "Block"}</span><span className="block truncate text-muted-foreground">{blockLabel(s.block)}{s.preview ? " · Preview" : ""}</span></span>
        <span className="shrink-0 text-muted-foreground">{formatRange(s.start, s.end)}</span>
      </div>)}
    </div>}
    <div className="space-y-1.5 border-t border-border pt-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold">{format(parseISO(selected || today), "EEE, MMM d")}</span>
        {onAdd && !isLoading && !failed && <Button type="button" variant="ghost" size="sm" className="h-8 gap-1 px-2 text-xs text-primary" onClick={() => onAdd(selected)}><CalendarPlus className="h-3.5 w-3.5" /> Add workout</Button>}
      </div>
      {selectedSpans.map(s => <div key={s.block.id} className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", s.color.dot)} />{blockLabel(s.block)} · {s.block.name ?? "Block"}{s.preview ? " · Preview" : ""}</div>)}
      {(previewDates.get(selected) ?? []).map((name, i) => <div key={i} className="rounded-md border border-dashed border-border px-2 py-1 text-xs text-muted-foreground">{name} · Preview</div>)}
      {!isLoading && !failed && !selectedWorkouts.length && !previewDates.get(selected)?.length && <p className="text-xs text-muted-foreground">{selectedSpans.length ? "No workouts scheduled" : "Outside scheduled blocks"}</p>}
      {selectedWorkouts.map(w => {
        const b = blocks.find(b => b.id === w.blockId);
        return <div key={w.instanceId ?? w.dayId} className="flex items-center gap-2 rounded-md bg-muted/30 px-2 py-1.5">
          <WorkoutStatusMark mark={coachMark(w.status)} />
          <span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium">{w.name}</span><span className="block truncate text-[10px] text-muted-foreground">{b ? blockLabel(b) + " · " + (b.name ?? "Block") : "Block"}{w.week != null ? " · Week " + w.week : ""}{STATUS_WORD[w.status] ? " · " + STATUS_WORD[w.status] : ""}</span></span>
          {onMove && w.status !== "done" && <Button type="button" size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={() => onMove(w)}>Move</Button>}
        </div>;
      })}
    </div>
    {incoming && <p className="text-[11px] text-muted-foreground">Outlined dates and hollow dots preview the new program on the client’s committed training days. {previewUnplaced > 0 ? `${previewUnplaced} workouts have no preview date; check the training schedule.` : ""}</p>}
    {editing && <p className="text-[11px] text-muted-foreground">Block bars show the same first and last scheduled dates as the roadmap; outlines show the proposed range.</p>}
    {nextStart && editing && nextStart !== editing.start && <button type="button" className="text-left text-xs font-medium text-primary hover:underline" onClick={() => onSelect(nextStart)}>Previous block ends {format(parseISO(prior!.end), "MMM d")} · Select {format(parseISO(nextStart), "MMM d")} as the next available start</button>}
    {overlap.length > 0 && <p role="alert" className="text-xs text-warning">Proposed dates overlap {overlap.map(s => s.block.name ?? "another block").join(", ")}.</p>}
  </div>;
}
