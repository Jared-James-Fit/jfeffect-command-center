import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { addDays, addMonths, endOfMonth, endOfWeek, format, isSameMonth, parseISO, startOfMonth, startOfWeek } from "date-fns";
import { CalendarPlus, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WorkoutStatusMark } from "@/components/workouts/workout-status-mark";
import { buildScheduleChips } from "@/lib/schedule-calendar-chips";
import { coachMark, coachStatus, STATUS_WORD, workoutName } from "@/lib/coach-schedule";
import { addDaysISO, blockCoverEnd, blockCoverStart, formatRange, todayISO, mondayOnOrAfter, planSmartProgramDates, savedBlockDateOverride, type BlockDateOverride, type ScheduleBlock } from "@/lib/block-schedule-model";
import { useClientTrainingSchedule } from "@/lib/use-client-training-schedule";
import { getClientSchedule } from "@/lib/schedule-bulk.functions";
import { cn } from "@/lib/utils";
import { normalizeCommittedDays, planCommittedRealign, todayInTimeZone } from "@/lib/committed-schedule-realign";

export type TrainingCalendarTarget = { dayId: string; instanceId: string | null; date: string };

type Props = {
  clientId: string;
  selected: string;
  onSelect: (date: string) => void;
  editing?: { blockId: string; start: string; end: string };
  incoming?: { blockIds: readonly string[]; start: string; programName?: string | null; generated?: boolean; sequential?: boolean; mode?: "smart" | "custom"; overrides?: readonly BlockDateOverride[] };
  onAdd?: (date: string) => void;
  onMove?: (target: TrainingCalendarTarget) => void;
};

/** Calendar dates are local ISO days. Workout colours are status marks;
 * block colours are the existing coach-defined block type palette. */
export function TrainingDateCalendar({ clientId, selected, onSelect, editing, incoming, onAdd, onMove }: Props) {
  const read = useServerFn(getClientSchedule);
  const schedule = useQuery({ queryKey: ["client-schedule", clientId], queryFn: () => read({ data: { clientId } }), enabled: !!clientId });
  const roadmap = useClientTrainingSchedule(clientId);
  const today = todayISO();
  const [month, setMonth] = useState(() => startOfMonth(parseISO(selected || today)));
  useEffect(() => { if (selected) setMonth(startOfMonth(parseISO(selected))); }, [selected]);
  const data = schedule.data as any;
  const incomingIds = new Set(incoming?.blockIds ?? []);
  const blocks = (roadmap.data?.blocks ?? []).filter(b => !incomingIds.has(b.id) && (b.id === editing?.blockId || (b.client_visible !== false && b.status_derived !== "Draft" && b.status_derived !== "Archived")));
  const preps = new Map<string, string>((roadmap.data?.preps ?? []).map((p: any) => [p.id, p.title ?? "Training program"] as [string, string]));
  type Span = { block: ScheduleBlock; start: string; end: string; preview?: boolean };
  const spans: Span[] = blocks.flatMap(b => {
    const start = b.id === editing?.blockId ? editing.start : blockCoverStart(b), end = b.id === editing?.blockId ? editing.end : blockCoverEnd(b);
    return start && end ? [{ block: b, start, end, preview: b.id === editing?.blockId && (start !== blockCoverStart(b) || end !== blockCoverEnd(b)) }] : [];
  });
  const breaks = blocks.flatMap(b => { const gap = savedBlockDateOverride(b).breakBefore; return gap ? [{ ...gap, blockId: b.id }] : []; });
  const previewDates = new Map<string, string[]>();
  let previewUnplaced = 0;
  if (incoming?.start && /^\d{4}-\d{2}-\d{2}$/.test(incoming.start) && Number.isFinite(parseISO(incoming.start).getTime()) && data) {
    let cursor = incoming.start;
    const plannedBlocks = incoming.blockIds.map(id => (roadmap.data?.blocks ?? []).find(b => b.id === id)).filter((b): b is ScheduleBlock => !!b);
    const weeks = (data.weeks ?? []).filter((w: any) => incomingIds.has(w.block_id) && !w.archived && !w.deleted_at);
    const weekIds = new Set(weeks.map((w: any) => w.id));
    const days = (data.days ?? []).filter((d: any) => weekIds.has(d.week_id) && !d.archived && !d.deleted_at);
    const committed = normalizeCommittedDays(data.client?.committed_training_days);
    let smartDates: ReturnType<typeof planSmartProgramDates> = [];
    if (incoming.sequential) { try { smartDates = planSmartProgramDates(plannedBlocks, incoming.start, { mode: incoming.mode ?? "smart", overrides: incoming.overrides }); } catch { /* invalid draft: show no proposed dates */ } }
    const shifted = (incoming.sequential && !smartDates.length ? [] : plannedBlocks).map(b => {
      const dur = incoming.generated ? 7 : Number(b.week_duration_days ?? 7) || 7;
      const count = incoming.generated ? Math.max(1, weeks.filter((w: any) => w.block_id === b.id).length) : Math.max(1, Number(b.weeks ?? 1));
      const planned = smartDates.find(p => p.blockId === b.id);
      const start = planned?.start ?? cursor;
      const end = planned?.end ?? addDaysISO(start, count * dur - 1);
      if (planned?.breakBefore) breaks.push({ ...planned.breakBefore, blockId: b.id });
      cursor = addDaysISO(end, 1);
      spans.push({ block: b, start, end, preview: true });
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
  const visibleWorkout = (w: { blockId: string | null }) => blocks.some(b => b.id === w.blockId) || (!!incoming?.sequential && !!w.blockId && incomingIds.has(w.blockId));
  const selectedWorkouts = (byDate.get(selected) ?? []).filter(visibleWorkout);
  const selectedSpans = spans.filter(b => b.start <= selected && selected <= b.end);
  const overlap = editing?.start && editing?.end ? spans.filter(s => s.block.id !== editing.blockId && s.start <= editing.end && s.end >= editing.start) : [];
  const prior = editing ? spans.filter(s => s.block.id !== editing.blockId && s.end < editing.start).sort((a, b) => b.end.localeCompare(a.end))[0] : null;
  const nextStart = prior ? mondayOnOrAfter(addDaysISO(prior.end, 1)) : null;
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
        const boundaries = spans.flatMap(s => [ ...(s.start === date ? [{ label: "Start", name: s.block.name }] : []), ...(s.end === date ? [{ label: "End", name: s.block.name }] : []) ]);
        const breakMarkers = breaks.flatMap(b => [...(b.start === date ? ["Break start"] : []), ...(b.end === date ? ["Break end"] : [])]);
        const workouts = (byDate.get(date) ?? []).filter(visibleWorkout);
        return <button key={date} type="button" aria-pressed={date === selected} aria-label={format(day, "EEEE, MMMM d, yyyy") + ", " + workouts.length + " workouts" + [...boundaries.map(b => `${b.name ?? "Block"} ${b.label}`), ...breakMarkers].map(s => `, ${s}`).join("")}
          onClick={() => { onSelect(date); if (!isSameMonth(day, month)) setMonth(startOfMonth(day)); }}
          className={cn("relative flex min-h-[54px] sm:min-h-[60px] min-w-0 flex-col items-center justify-center gap-1 rounded-md border border-transparent px-0.5 py-1 text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring", !isSameMonth(day, month) && "text-muted-foreground opacity-60", date === today && "font-bold text-primary", date === selected && "border-primary bg-primary/10 ring-1 ring-primary")}>
          <span className="tabular-nums">{format(day, "d")}</span>
          <span className="flex h-2.5 items-center justify-center gap-0.5">
            {workouts.slice(0, 3).map(w => <WorkoutStatusMark key={w.instanceId ?? w.dayId} mark={coachMark(w.status)} />)}
            {workouts.length > 3 && <span className="text-[8px]">+{workouts.length - 3}</span>}
            {(previewDates.get(date) ?? []).filter(name => !workouts.some(w => w.name === name)).slice(0, 3).map((name, i) => <span key={i} title={name + " · Preview"} className="h-1.5 w-1.5 rounded-full border border-muted-foreground" />)}
          </span>
          <span className="flex min-h-3 max-w-full flex-wrap justify-center gap-x-1 text-[9px] font-semibold leading-tight text-muted-foreground">
            {boundaries.map((b, i) => <span key={i} title={(b.name ?? "Block") + " " + b.label}>{b.label}</span>)}
            {breakMarkers.map((label, i) => <span key={i}>{label}</span>)}
          </span>
        </button>;
      })}
    </div>
    {isLoading && <p className="text-xs text-muted-foreground" role="status">Loading training schedule…</p>}
    {failed && <p className="text-xs text-destructive" role="alert">Could not load the full schedule. <button type="button" className="underline" onClick={() => { void schedule.refetch(); void roadmap.refetch(); }}>Retry</button></p>}
    {monthSpans.length > 0 && <details className="border-t border-border pt-2"><summary className="cursor-pointer text-xs text-muted-foreground">Blocks in this month ({monthSpans.length})</summary><div className="mt-2 max-h-36 space-y-2 overflow-y-auto">
      {monthSpans.map(s => <div key={s.block.id} className="flex items-start gap-2 text-[11px]">
        <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground" />
        <span className="min-w-0 flex-1"><span className="block truncate font-medium" title={s.block.name ?? "Block"}>{s.block.name ?? "Block"}</span><span className="block truncate text-muted-foreground">{blockLabel(s.block)}{s.preview ? " · Preview" : ""}</span></span>
        <span className="shrink-0 text-muted-foreground">{formatRange(s.start, s.end)}</span>
      </div>)}
    </div></details>}
    <div className="space-y-1.5 border-t border-border pt-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold">{format(parseISO(selected || today), "EEE, MMM d")}</span>
        {onAdd && !isLoading && !failed && <Button type="button" variant="ghost" size="sm" className="h-8 gap-1 px-2 text-xs text-primary" onClick={() => onAdd(selected)}><CalendarPlus className="h-3.5 w-3.5" /> Add workout</Button>}
      </div>
      {selectedSpans.map(s => <div key={s.block.id} className="flex items-center gap-1.5 text-[11px] text-muted-foreground">{blockLabel(s.block)} · {s.block.name ?? "Block"}{selected === s.start ? " · Block start" : selected === s.end ? " · Block end" : ""}{s.preview ? " · Preview" : ""}</div>)}
      {breaks.filter(b => b.start <= selected && selected <= b.end).map(b => <p key={b.blockId} className="text-xs text-muted-foreground">Vacation / Break · {formatRange(b.start, b.end)}</p>)}
      {(previewDates.get(selected) ?? []).filter(name => !selectedWorkouts.some(w => w.name === name)).map((name, i) => <div key={i} className="rounded-md border border-dashed border-border px-2 py-1 text-xs text-muted-foreground">{name} · Preview</div>)}
      {!isLoading && !failed && !selectedWorkouts.length && !previewDates.get(selected)?.length && <p className="text-xs text-muted-foreground">{selectedSpans.length ? "No workouts scheduled" : "Outside scheduled blocks"}</p>}
      {selectedWorkouts.map(w => {
        const b = (roadmap.data?.blocks ?? []).find(b => b.id === w.blockId);
        return <div key={w.instanceId ?? w.dayId} className="flex items-center gap-2 rounded-md bg-muted/30 px-2 py-1.5">
          <WorkoutStatusMark mark={coachMark(w.status)} />
          <span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium">{w.name}</span><span className="block truncate text-[10px] text-muted-foreground">{b ? blockLabel(b) + " · " + (b.name ?? "Block") : "Block"}{w.week != null ? " · Week " + w.week : ""}{STATUS_WORD[w.status] ? " · " + STATUS_WORD[w.status] : ""}</span></span>
          {onMove && w.status !== "done" && <Button type="button" size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={() => onMove(w)}>Move</Button>}
        </div>;
      })}
    </div>
    {incoming && <p className="text-[11px] text-muted-foreground">Hollow dots show proposed workouts. {previewUnplaced > 0 ? `${previewUnplaced} workouts have no preview date; check the training schedule.` : ""}</p>}
    {nextStart && editing && nextStart !== editing.start && <button type="button" className="text-left text-xs font-medium text-primary hover:underline" onClick={() => onSelect(nextStart)}>Previous block ends {format(parseISO(prior!.end), "MMM d")} · Select {format(parseISO(nextStart), "MMM d")} as the next available start</button>}
    {overlap.length > 0 && <p role="alert" className="text-xs text-warning">Proposed dates overlap {overlap.map(s => s.block.name ?? "another block").join(", ")}.</p>}
  </div>;
}
