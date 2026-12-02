import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CalendarPlus, Plus } from "lucide-react";
import { parseISO } from "date-fns";
import { Button } from "@/components/ui/button";
import { getClientSchedule } from "@/lib/schedule-bulk.functions";
import { reorderScheduledWorkouts } from "@/lib/scheduled-workouts.functions";
import { scheduleQueryKeys } from "@/lib/workout-move";
import { normalizeCommittedDays, planCommittedRealign, todayInTimeZone } from "@/lib/committed-schedule-realign";
import { draftBlockDates } from "@/lib/program-intel/next-program";
import { useClientTrainingSchedule } from "@/lib/use-client-training-schedule";
import { ScheduleCalendar, type ScheduleBlock, type ScheduleDay, type ScheduleWeek, type ScheduleCompletion, type ScheduledInstance } from "./ScheduleCalendar";
import { ScheduleWorkoutSheet } from "./ScheduleWorkoutSheet";
import { MoveWorkoutSheet } from "./MoveWorkoutSheet";
import { toast } from "sonner";

/** Assignment is still confirmed by the caller. Calendar edits use the same
 * instance-aware sheets and server functions as the existing Schedule Manager. */
export function AssignmentTrainingCalendar({ clientId, start, onStartChange, blockIds, programName }: {
  clientId: string;
  start: string;
  onStartChange: (date: string) => void;
  blockIds: readonly string[];
  programName?: string | null;
}) {
  const fetchSchedule = useServerFn(getClientSchedule);
  const reorder = useServerFn(reorderScheduledWorkouts);
  const qc = useQueryClient();
  const schedule = useQuery({
    queryKey: ["client-schedule", clientId],
    queryFn: () => fetchSchedule({ data: { clientId } }),
    enabled: !!clientId,
  });
  const timeline = useClientTrainingSchedule(clientId);
  const [addDate, setAddDate] = useState<string | null>(null);
  const [move, setMove] = useState<{ dayId: string; instanceId: string | null; target?: Date } | null>(null);
  const data = schedule.data as unknown as {
    client: { full_name?: string | null; timezone?: string | null; committed_training_days?: string[] | null };
    blocks: (ScheduleBlock & { client_visible?: boolean | null })[];
    weeks: ScheduleWeek[];
    days: ScheduleDay[];
    completions: ScheduleCompletion[];
    scheduledInstances?: ScheduledInstance[];
  } | undefined;
  const selectedBlocks = new Set(blockIds);
  const initialAddDate = useMemo(() => addDate ? parseISO(addDate) : null, [addDate]);
  const preview = useMemo(() => {
    const spans: { id: string; label: string; start: string; end: string; preview?: boolean }[] = [];
    const dates = new Map<string, string[]>();
    if (!data || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !Number.isFinite(parseISO(start).getTime())) return { spans, dates, unplaced: 0 };
    const blocks = blockIds.map(id => data.blocks.find(b => b.id === id)).filter((b): b is NonNullable<typeof b> => !!b);
    const weeks = data.weeks.filter(w => blocks.some(b => b.id === w.block_id));
    const weekIds = new Set(weeks.map(w => w.id));
    const days = data.days.filter(d => weekIds.has(d.week_id));
    const ranges = draftBlockDates(start, blocks.map(b => Math.max(1, weeks.filter(w => w.block_id === b.id).length)));
    const shiftedBlocks = blocks.map((b, i) => ({ ...b, start_date: ranges[i].start, week_duration_days: 7 }));
    blocks.forEach((b, i) => spans.push({ id: b.id, label: [programName, b.name].filter(Boolean).join(" · ") || "New block", start: ranges[i].start, end: ranges[i].end, preview: true }));
    const committed = normalizeCommittedDays(data.client?.committed_training_days);
    const result = planCommittedRealign({
      committed, blocks: shiftedBlocks, weeks, days,
      instances: (data.scheduledInstances ?? []).map(i => ({ ...i, schedule_source: i.schedule_source ?? null })),
      touchedDayIds: new Set(data.completions.filter(c => c.completed_at || c.started_at || c.in_progress_at).map(c => c.day_id)),
      todayISO: todayInTimeZone(data.client?.timezone), role: "coach", includePinned: false,
    });
    const dayDates = new Map(result.moves.map(m => [m.dayId, m.next]));
    for (const d of days) {
      const existing = (data.scheduledInstances ?? []).filter(i => i.source_day_id === d.id).map(i => i.scheduled_date).sort()[0] ?? d.scheduled_date;
      const date = dayDates.get(d.id) ?? existing;
      if (!date || !ranges.some(range => date >= range.start && date <= range.end)) continue;
      const labels = dates.get(date) ?? [];
      labels.push(d.title ?? "Workout");
      dates.set(date, labels);
    }
    return { spans, dates, unplaced: committed.length ? result.unplaced : days.length };
  }, [data, start, blockIds, programName]);

  if (schedule.isLoading || timeline.isLoading) return <p className="text-xs text-muted-foreground">Loading training calendar…</p>;
  if (schedule.isError || timeline.isError || !data) return <div className="space-y-1 text-xs text-muted-foreground">Could not load the training calendar.<Button size="sm" variant="outline" onClick={() => { void schedule.refetch(); void timeline.refetch(); }}>Retry</Button></div>;
  const blocks = data.blocks.filter(b => !selectedBlocks.has(b.id) && b.client_visible !== false && !/^draft$/i.test(b.status ?? ""));
  const visibleBlockIds = new Set(blocks.map(b => b.id));
  const weeks = data.weeks.filter(w => visibleBlockIds.has(w.block_id));
  const visibleWeekIds = new Set(weeks.map(w => w.id));
  const days = data.days.filter(d => visibleWeekIds.has(d.week_id));
  const dayIds = new Set(days.map(d => d.id));
  const instances = (data.scheduledInstances ?? []).filter(i => dayIds.has(i.source_day_id));
  const preps = new Map<string, string | null>((timeline.data?.preps ?? []).map(p => [p.id, p.title]));
  const spans = (timeline.data?.blocks ?? []).flatMap(b => {
    if (!visibleBlockIds.has(b.id) || !b.effective_start || !b.effective_end) return [];
    const label = [b.prep_id ? preps.get(b.prep_id) : null, b.name].filter(Boolean).join(" · ") || "Block";
    return [{ id: b.id, label, start: b.effective_start, end: b.effective_end }];
  });
  const refresh = () => { for (const key of scheduleQueryKeys(clientId)) void qc.invalidateQueries({ queryKey: key }); void timeline.refetch(); };
  const add = (date: string) => setAddDate(date);
  return <div className="min-w-0 space-y-2" data-assignment-training-calendar>
    <ScheduleCalendar days={days} weeks={weeks} blocks={blocks} completions={data.completions.filter(c => dayIds.has(c.day_id))}
      scheduledInstances={instances} canEdit view="month" initialDate={start || undefined}
      blockSpans={[...spans, ...preview.spans]} previewDates={preview.dates}
      onMoveDay={(target, targetDate) => setMove({ ...target, target: targetDate })}
      onSelectDay={target => setMove(target)}
      onReorder={(date, orderedInstanceIds) => { void reorder({ data: { clientId, date, orderedInstanceIds } }).then(refresh).catch(e => toast.error(e.message ?? "Could not reorder workouts")); }}
      renderDateActions={date => <div className="flex flex-wrap gap-1.5 pt-1">
        <Button type="button" size="sm" variant="outline" onClick={() => add(date)}><Plus className="mr-1 h-4 w-4" /> Add workout</Button>
        <Button type="button" size="sm" variant={date === start ? "secondary" : "default"} disabled={date === start} onClick={() => onStartChange(date)}><CalendarPlus className="mr-1 h-4 w-4" />{date === start ? "Selected start" : "Start program here"}</Button>
      </div>}
    />
    <p className="text-[11px] text-muted-foreground">Dashed bars and outlined dots are the new program preview. Existing workout changes save separately from program assignment.{preview.unplaced > 0 ? " Some preview workouts have no committed training slot; review the training days." : ""}</p>
    {addDate && <ScheduleWorkoutSheet open clientId={clientId} clientName={data.client?.full_name} initialDate={initialAddDate} onOpenChange={open => { if (!open) { setAddDate(null); refresh(); } }} />}
    {move && <MoveWorkoutSheet open clientId={clientId} dayId={move.dayId} scheduledWorkoutId={move.instanceId} coachControls initialTargetDate={move.target} onOpenChange={open => { if (!open) { setMove(null); refresh(); } }} />}
  </div>;
}
