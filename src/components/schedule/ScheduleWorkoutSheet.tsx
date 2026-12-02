import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useNavigate } from "@tanstack/react-router";
import { getClientSchedule } from "@/lib/schedule-bulk.functions";
import { useClientTrainingSchedule } from "@/lib/use-client-training-schedule";
import { blockCoverStart, blockCoverEnd } from "@/lib/block-schedule-model";
import { focusBlockEditorWeek } from "@/lib/block-editor-focus";
import { AddExtraDayDialog } from "@/components/add-extra-day-dialog";
import { TrainingDateCalendar } from "./TrainingDateCalendar";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerDescription,
  DrawerFooter,
} from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CalendarIcon,
  Loader2,
  Search,
  Dumbbell,
  ChevronLeft,
  Check,
} from "lucide-react";
import {
  getSchedulableWorkouts,
  scheduleWorkouts,
  listScheduledWorkouts,
} from "@/lib/scheduled-workouts.functions";

function toYMD(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export interface ScheduleWorkoutSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clientId: string;
  clientName?: string | null;
  /** Optional pre-selected date (from a calendar-cell "+" tap). */
  initialDate?: Date | null;
}

type Step = "date" | "block" | "workouts" | "confirm" | "create";

export function ScheduleWorkoutSheet({
  open,
  onOpenChange,
  clientId,
  clientName,
  initialDate,
}: ScheduleWorkoutSheetProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const readClientSchedule = useServerFn(getClientSchedule);
  const clientSchedule = useQuery({ queryKey: ["client-schedule", clientId], queryFn: () => readClientSchedule({ data: { clientId } }), enabled: open });
  const scheduleData = clientSchedule.data as any;
  const [createWeek, setCreateWeek] = useState<{ id: string; week_index: number; block_id: string } | null>(null);
  const [weekChoice, setWeekChoice] = useState("");
  const fetchBlocks = useServerFn(getSchedulableWorkouts);
  const fetchScheduled = useServerFn(listScheduledWorkouts);
  const schedule = useServerFn(scheduleWorkouts);

  const [step, setStep] = useState<Step>("date");
  const [date, setDate] = useState<Date | null>(initialDate ?? new Date());
  const [blockId, setBlockId] = useState<string | null>(null);
  const [selectedDayIds, setSelectedDayIds] = useState<string[]>([]);
  const [time, setTime] = useState<string>("");
  const [search, setSearch] = useState("");
  const initialISO = initialDate ? toYMD(initialDate) : null;
  const roadmap = useClientTrainingSchedule(open ? clientId : "");

  useEffect(() => {
    if (!open) return;
    setStep(initialISO ? "block" : "date");
    setDate(initialISO ? parseISO(initialISO) : new Date());
    setCreateWeek(null);
    setWeekChoice("");
    setBlockId(null);
    setSelectedDayIds([]);
    setTime("");
    setSearch("");
  }, [open, initialISO]);

  const blocksQ = useQuery({
    queryKey: ["schedulable-workouts", clientId],
    enabled: open,
    queryFn: () =>
      fetchBlocks({ data: { clientId, includeArchived: false } }),
  });

  const existingQ = useQuery({
    queryKey: ["scheduled-workouts-date", clientId, date ? toYMD(date) : null],
    enabled: open && !!date,
    queryFn: () =>
      fetchScheduled({
        data: {
          clientId,
          from: toYMD(date!),
          to: toYMD(date!),
        },
      }),
  });

  const iso = date ? toYMD(date) : "";
  const visibleBlocks = new Map((roadmap.data?.blocks ?? []).filter(b => b.client_visible !== false && !b.archived && ["Active", "Upcoming"].includes(b.status_derived)).map(b => [b.id, b]));
  const coversDate = (id: string) => { const b = visibleBlocks.get(id); const start = b && blockCoverStart(b); const end = b && blockCoverEnd(b); return !!start && !!end && start <= iso && iso <= end; };
  const blocks = (blocksQ.data?.blocks ?? []).filter((b: any) => visibleBlocks.has(b.id)).sort((a: any, b: any) => Number(coversDate(b.id)) - Number(coversDate(a.id)));
  const selectedBlock = blocks.find((b: any) => b.id === blockId) ?? null;
  const eligibleWeeks = (scheduleData?.weeks ?? []).filter((w: any) => w.block_id === blockId);
  const placedIds = useMemo(() => new Set<string>([...(scheduleData?.scheduledInstances ?? []).map((i: any) => i.source_day_id), ...(scheduleData?.days ?? []).filter((d: any) => d.scheduled_date).map((d: any) => d.id), ...(scheduleData?.completions ?? []).filter((c: any) => c.completed_at || c.started_at || c.in_progress_at).map((c: any) => c.day_id)]), [scheduleData]);
  const chosenWeek = eligibleWeeks.find((w: any) => w.id === weekChoice) ?? null;

  const filteredDays = useMemo(() => {
    if (!selectedBlock) return [];
    const q = search.trim().toLowerCase();
    return (selectedBlock.days ?? []).filter((d: any) => {
      if (placedIds.has(d.id)) return false;
      if (!q) return true;
      const label = `${d.title ?? ""} ${d.focus ?? ""} day ${d.day_index}`.toLowerCase();
      return label.includes(q);
    });
  }, [selectedBlock, search, placedIds]);

  const scheduleMutation = useMutation({
    mutationFn: () =>
      schedule({
        data: {
          clientId,
          sourceDayIds: selectedDayIds,
          date: toYMD(date!),
          time: time ? `${time}:00` : null,
        },
      }),
    onSuccess: () => {
      toast.success(
        selectedDayIds.length > 1
          ? `${selectedDayIds.length} workouts scheduled.`
          : "Workout scheduled.",
      );
      void queryClient.invalidateQueries();
      onOpenChange(false);
    },
    onError: (e: any) =>
      toast.error(e?.message ?? "Could not schedule workout."),
  });

  const toggleDay = (id: string) => {
    if (placedIds.has(id)) return;
    setSelectedDayIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const goNext = () => {
    if (step === "date" && date) setStep("block");
    else if (step === "block" && blockId) setStep("workouts");
    else if (step === "workouts" && selectedDayIds.length) setStep("confirm");
  };
  const goBack = () => {
    if (step === "create") setStep("workouts");
    else if (step === "confirm") setStep("workouts");
    else if (step === "workouts") setStep("block");
    else if (step === "block") setStep("date");
  };

  const existingCount = (existingQ.data?.length ?? 0) + (scheduleData?.days ?? []).filter((d: any) => d.scheduled_date === iso && !(scheduleData?.scheduledInstances ?? []).some((i: any) => i.source_day_id === d.id)).length;
  const scheduleReady = clientSchedule.isSuccess && roadmap.isSuccess && blocksQ.isSuccess;

  return (
    <>
    <Drawer open={open && !createWeek} onOpenChange={onOpenChange}>
      <DrawerContent className="px-2 pb-[max(env(safe-area-inset-bottom),1rem)] sm:max-w-md sm:left-1/2 sm:-translate-x-1/2">
        <DrawerHeader className="text-left">
          <DrawerTitle className="flex items-center gap-2">
            <CalendarIcon className="h-5 w-5" /> Schedule workout
          </DrawerTitle>
          <DrawerDescription>
            {clientName ? `For ${clientName}` : "Manual scheduling"} · Step{" "}
            {step === "date" ? 1 : step === "block" ? 2 : step === "workouts" || step === "create" ? 3 : 4} of 4
          </DrawerDescription>
        </DrawerHeader>

        <div className="px-4 space-y-4 max-h-[62vh] overflow-y-auto">
          {step === "date" && (
            <div className="space-y-3">
              <div className="text-sm font-medium">Choose a date</div>
              <div className="rounded-lg border border-border bg-card">
                <TrainingDateCalendar clientId={clientId} selected={toYMD(date ?? new Date())} onSelect={iso => setDate(parseISO(iso))} />
              </div>
              {date && existingCount > 0 && (
                <div className="rounded-md bg-secondary/40 p-3 text-xs">
                  {format(date, "EEE, MMM d")} already has{" "}
                  <span className="font-semibold">{existingCount}</span> workout
                  {existingCount === 1 ? "" : "s"} scheduled. New workouts will
                  be added, not overwritten.
                </div>
              )}
            </div>
          )}

          {step === "block" && (
            <div className="space-y-3">
              <div className="text-sm font-medium">Choose a program / block · {date ? format(date, "EEE, MMM d") : ""}</div>
              {existingCount > 0 && <p className="text-xs text-warning">{existingCount} workout(s) already scheduled on this date. Additional workouts will not replace them.</p>}
              {(clientSchedule.isError || roadmap.isError || blocksQ.isError) && <p role="alert" className="text-xs text-destructive">Could not load the schedule. <button className="underline" onClick={() => { void clientSchedule.refetch(); void roadmap.refetch(); void blocksQ.refetch(); }}>Retry</button></p>}
              {(blocksQ.isLoading || roadmap.isLoading || clientSchedule.isLoading) && (
                <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading assigned programs…
                </div>
              )}
              {scheduleReady && !blocks.length && (
                <div className="rounded-md border border-border bg-secondary/40 p-4 text-sm text-muted-foreground">
                  This client has no active or upcoming training block. Assign or create a block first.
                </div>
              )}
              <div className="space-y-2">
                {blocks.map((b: any) => (
                  <button
                    key={b.id}
                    onClick={() => {
                      setBlockId(b.id);
                      setSelectedDayIds([]);
                      setSearch("");
                      setStep("workouts");
                    }}
                    disabled={!scheduleReady}
                    className={`w-full text-left rounded-lg border p-3 transition ${
                      blockId === b.id
                        ? "border-primary bg-primary/10"
                        : "border-border bg-card hover:bg-secondary/40"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-medium text-sm">
                        {b.name || "Untitled block"}
                      </div>
                      {b.status === "active" && (
                        <Badge variant="outline" className="text-xs">Active</Badge>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground mt-1">
                      {(() => { const block = visibleBlocks.get(b.id); const program = roadmap.data?.preps.find((p: any) => p.id === block?.prep_id); return program?.title ? `${program.title} · ` : ""; })()}
                      {coversDate(b.id) ? "Covers selected date · " : ""}
                      {b.days?.length ?? 0} workouts
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === "workouts" && selectedBlock && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2"><div className="text-sm font-medium">Choose unscheduled workout(s)</div>
                <Button type="button" size="sm" variant="outline" disabled={!scheduleReady || !eligibleWeeks.length} onClick={() => {
                  const iso = date ? toYMD(date) : "";
                  const exact = eligibleWeeks.find((w: any) => w.start_date && w.end_date && w.start_date <= iso && iso <= w.end_date);
                  setWeekChoice(exact?.id ?? (eligibleWeeks.length === 1 ? eligibleWeeks[0].id : ""));
                  setStep("create");
                }}>Create workout</Button>
              </div>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search workouts…"
                  className="pl-9 h-11"
                />
              </div>
              <ScrollArea className="h-[38vh] rounded-md border border-border">
                <div className="p-2 space-y-1">
                  {filteredDays.map((d: any) => {
                    const checked = selectedDayIds.includes(d.id);
                    return (
                      <label
                        key={d.id}
                        className={`flex items-start gap-3 rounded-md p-3 cursor-pointer transition ${
                          checked ? "bg-primary/10" : "hover:bg-secondary/40"
                        }`}
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={() => toggleDay(d.id)}
                          className="mt-0.5"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <Dumbbell className="h-3.5 w-3.5 text-muted-foreground" />
                            <span className="text-sm font-medium truncate">
                              {d.title || `Day ${d.day_index}`}
                            </span>
                          </div>
                          <div className="text-xs text-muted-foreground mt-0.5">
                            Week {d.week_index} · Day {d.day_index}
                            {d.focus ? ` · ${d.focus}` : ""}
                            {d.duration_estimate_min
                              ? ` · ~${d.duration_estimate_min}m`
                              : ""}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                  {!filteredDays.length && (
                    <div className="p-4 text-center text-xs text-muted-foreground">
                      No unscheduled workouts match. Use Create workout to add a new one, or move a scheduled workout from the calendar.
                    </div>
                  )}
                </div>
              </ScrollArea>
              {selectedDayIds.length > 0 && (
                <div className="text-xs text-muted-foreground">
                  {selectedDayIds.length} selected
                </div>
              )}
            </div>
          )}

          {step === "create" && date && selectedBlock && (
            <div className="space-y-3">
              <div className="text-sm font-medium">Create a single workout · {format(date, "EEE, MMM d")}</div>
              <p className="text-xs text-muted-foreground">Choose its owning week. The existing workout editor will open so you can add exercises and prescriptions. Other days are not copied or changed.</p>
              {clientSchedule.isLoading ? <p className="text-xs text-muted-foreground">Loading weeks…</p> : <Select value={weekChoice} onValueChange={setWeekChoice}>
                <SelectTrigger><SelectValue placeholder="Choose week" /></SelectTrigger>
                <SelectContent>{eligibleWeeks.map((w: any) => <SelectItem key={w.id} value={w.id}>Week {w.week_index}{w.start_date ? " · " + format(parseISO(w.start_date), "MMM d") : ""}</SelectItem>)}</SelectContent>
              </Select>}
              {chosenWeek && chosenWeek.start_date && chosenWeek.end_date && (toYMD(date) < chosenWeek.start_date || toYMD(date) > chosenWeek.end_date) && <p className="text-xs text-warning">This workout will be placed outside its owning week’s dates.</p>}
              {existingCount > 0 && <p className="text-xs text-warning">This date already has {existingCount} workout(s). The new workout will be added, not replace them.</p>}
            </div>
          )}
          {step === "confirm" && date && (
            <div className="space-y-4">
              <div className="rounded-lg border border-border bg-card p-4 space-y-2">
                <div className="text-xs text-muted-foreground">Scheduling for</div>
                <div className="font-semibold">
                  {format(date, "EEEE, MMM d, yyyy")}
                </div>
                {existingCount > 0 && (
                  <div className="text-xs">
                    {existingCount} workout{existingCount === 1 ? "" : "s"} already
                    on this date · adding as workout{" "}
                    {existingCount + 1}
                    {selectedDayIds.length > 1
                      ? `–${existingCount + selectedDayIds.length}`
                      : ""}
                  </div>
                )}
              </div>
              <div className="space-y-2">
                <div className="text-xs text-muted-foreground uppercase tracking-wide">
                  {selectedDayIds.length} workout
                  {selectedDayIds.length === 1 ? "" : "s"}
                </div>
                {selectedDayIds.map((id) => {
                  const d = (selectedBlock?.days ?? []).find(
                    (x: any) => x.id === id,
                  );
                  if (!d) return null;
                  return (
                    <div
                      key={id}
                      className="flex items-center gap-2 rounded-md border border-border bg-secondary/30 p-2 text-sm"
                    >
                      <Check className="h-4 w-4 text-primary" />
                      <div className="flex-1 min-w-0">
                        <div className="truncate">
                          {d.title || `Day ${d.day_index}`}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          Week {d.week_index} · Day {d.day_index}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="space-y-2">
                <label className="text-xs font-medium">
                  Optional start time
                </label>
                <Input
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  className="h-11"
                />
              </div>
            </div>
          )}
        </div>

        <DrawerFooter className="flex flex-row gap-2 pt-2">
          {step !== "date" ? (
            <Button
              variant="outline"
              className="flex-1"
              onClick={goBack}
              disabled={scheduleMutation.isPending}
            >
              <ChevronLeft className="mr-1 h-4 w-4" /> Back
            </Button>
          ) : (
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
          )}
          {step === "create" ? (
            <Button className="flex-1" disabled={!chosenWeek || !date} onClick={() => setCreateWeek(chosenWeek)}>Create workout</Button>
          ) : step !== "confirm" ? (
            <Button
              className="flex-1"
              onClick={goNext}
              disabled={
                (step === "date" && !date) ||
                (step === "block" && !blockId) ||
                (step === "workouts" && !selectedDayIds.length)
              }
            >
              Next
            </Button>
          ) : (
            <Button
              className="flex-1"
              onClick={() => scheduleMutation.mutate()}
              disabled={scheduleMutation.isPending || !scheduleReady || !selectedDayIds.length || selectedDayIds.some(id => placedIds.has(id))}
            >
              {scheduleMutation.isPending ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" />
              ) : (
                <CalendarIcon className="mr-1 h-4 w-4" />
              )}
              Schedule
            </Button>
          )}
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
    {createWeek && date && <AddExtraDayDialog open onOpenChange={v => { if (!v) setCreateWeek(null); }} clientId={clientId} blockId={createWeek.block_id} weekId={createWeek.id} initialDate={toYMD(date)} existingDayCount={(scheduleData?.days ?? []).filter((d: any) => d.week_id === createWeek.id).length} nextDayIndex={Math.max(0, ...(scheduleData?.days ?? []).filter((d: any) => d.week_id === createWeek.id).map((d: any) => Number(d.day_index) || 0)) + 1} onAdded={() => {
      focusBlockEditorWeek(createWeek.week_index);
      onOpenChange(false);
      void navigate({ to: "/admin/blocks/$blockId", params: { blockId: createWeek.block_id } });
    }} />}
    </>
  );
}