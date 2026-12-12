/**
 * A one-workout program (pasted, uploaded or built with one day): its main
 * action puts the workout on a day (Dec 12 2026). Today by default; another
 * day is one date pick away. Today or a past day it's logged, a day ahead it's
 * planned. It lands in their own workout for that day (one a day: a day that
 * already has one gets these exercises added) and opens in the logger.
 */
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { addProgramWorkoutToDay } from "@/lib/at-home-backup.functions";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { dayWords, isPlannedDay } from "@/components/workouts/log-workout";

function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function fromIso(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** "Do it today", "Log it · Yesterday", "Plan it · Tue, Dec 15". */
export function putOnDayLabel(date: Date, today: Date = new Date()): string {
  const words = dayWords(date, today);
  if (words === "Today") return "Do it today";
  return `${isPlannedDay(date, today) ? "Plan it" : "Log it"} · ${words}`;
}

export function PutWorkoutOnDay({
  clientId,
  programId,
  disabled = false,
}: {
  clientId: string;
  programId: string;
  disabled?: boolean;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const add = useServerFn(addProgramWorkoutToDay);
  const [day, setDay] = useState(() => isoDay(new Date()));
  const date = fromIso(day);
  const flight = useSingleFlight(async () => {
    try {
      const res = await add({ data: { clientId, programId, date: day } });
      void qc.invalidateQueries({ queryKey: ["my-workouts", clientId] });
      if (res.reused) toast.message(`Added to your workout · ${dayWords(date)}`, { description: "One workout of your own a day." });
      await navigate({
        to: "/portal/workouts/$dayId",
        params: { dayId: res.dayId },
        search: (res.scheduledWorkoutId ? { instance: res.scheduledWorkoutId } : {}) as any,
      });
    } catch (e: any) {
      toast.error(e?.message || "Couldn't add the workout");
    }
  });
  return (
    <div className="space-y-2" data-put-on-day>
      <Button
        className="h-12 w-full text-[16px]"
        loading={flight.pending}
        disabled={disabled}
        onClick={() => void flight.run()}
        data-put-on-day-go
      >
        <Play className="mr-2 h-4 w-4" aria-hidden />
        {putOnDayLabel(date)}
      </Button>
      <label className="flex min-h-11 items-center justify-between gap-3 rounded-xl px-1 text-[14px] text-muted-foreground">
        <span>Another day</span>
        <input
          type="date"
          value={day}
          onChange={(e) => e.target.value && setDay(e.target.value)}
          disabled={disabled || flight.pending}
          className="h-10 rounded-lg border border-border bg-card px-2 text-[14px] text-foreground"
          aria-label="Day for this workout"
          data-put-on-day-date
        />
      </label>
    </div>
  );
}
