import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { parseISO } from "date-fns";
import { Button } from "@/components/ui/button";
import { todayISO } from "@/lib/block-schedule-model";
import { invalidateScheduleQueries } from "@/lib/schedule-invalidate";
import { TrainingDateCalendar, type TrainingCalendarTarget } from "./TrainingDateCalendar";
import { ScheduleWorkoutSheet } from "./ScheduleWorkoutSheet";
import { MoveWorkoutSheet } from "./MoveWorkoutSheet";

/** Reuse the same contextual calendar and workout actions as Change block dates. */
export function AssignmentTrainingCalendar({ clientId, start, onStartChange, blockIds, programName, generated = true }: {
  clientId: string; start: string; onStartChange: (date: string) => void;
  blockIds: readonly string[]; programName?: string | null; generated?: boolean;
}) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState(start || todayISO());
  const [addDate, setAddDate] = useState<string | null>(null);
  const [moveTarget, setMoveTarget] = useState<TrainingCalendarTarget | null>(null);
  useEffect(() => { if (start) setSelected(start); }, [start]);
  const refresh = () => invalidateScheduleQueries(qc, { clientId });
  return <div className="min-w-0 space-y-2" data-assignment-training-calendar>
    <TrainingDateCalendar clientId={clientId} selected={selected} onSelect={setSelected}
      incoming={{ blockIds, start, programName, generated }} onAdd={setAddDate} onMove={setMoveTarget} />
    <Button type="button" size="sm" className="w-full" disabled={selected === start} onClick={() => onStartChange(selected)}>
      {selected === start ? "Selected start date" : "Use selected date as program start"}
    </Button>
    <p className="text-[11px] text-muted-foreground">Workout changes save separately from assigning the new program.</p>
    {addDate && <ScheduleWorkoutSheet key={addDate} open clientId={clientId} initialDate={parseISO(addDate)} onOpenChange={v => { if (!v) { setAddDate(null); refresh(); } }} />}
    {moveTarget && <MoveWorkoutSheet open clientId={clientId} dayId={moveTarget.dayId} scheduledWorkoutId={moveTarget.instanceId} coachControls currentScheduledDate={parseISO(moveTarget.date)} onOpenChange={v => { if (!v) { setMoveTarget(null); refresh(); } }} />}
  </div>;
}
