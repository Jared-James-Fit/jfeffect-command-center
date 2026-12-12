/**
 * A workout of their own, on any date: one tap makes a dated, empty workout
 * (startLoggedWorkout, in the sessions block every program surface leaves out)
 * and opens it in the logger, where Add exercise is the first thing on screen.
 * Today or a day that's passed it's logged; a day ahead it's planned (built now,
 * logged on the day). One a day: a workout already on that day is opened again,
 * never a second one, and the app says so.
 */
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Info, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { startLoggedWorkout } from "@/lib/at-home-backup.functions";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { cn } from "@/lib/utils";

function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** A day ahead of today: the workout is planned there, not logged (Dec 12 2026). */
export function isPlannedDay(date: Date, today: Date = new Date()): boolean {
  return isoDay(date) > isoDay(today);
}

/** "Log a workout" on today or a past day, "Plan a workout" on a day ahead. */
export function logWorkoutLabel(date: Date, today: Date = new Date()): string {
  return isPlannedDay(date, today) ? "Plan a workout" : "Log a workout";
}

/** The day already has its one workout of their own: say so where the button was. */
export const LOGGED_WORKOUT_LIMIT = "One workout of your own a day · add exercises to it";

export function LoggedWorkoutLimitRow({ className }: { className?: string }) {
  return (
    <p
      className={cn("mt-3 flex min-h-11 items-center gap-2.5 border-t border-border pt-3 text-[13px] text-muted-foreground", className)}
      data-log-workout-limit
    >
      <Info className="h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{LOGGED_WORKOUT_LIMIT}</span>
    </p>
  );
}

/** Today / Yesterday / Tomorrow, else "Tue, Dec 9": the day a Log or Plan is for. */
export function dayWords(date: Date, today: Date = new Date()): string {
  const d = isoDay(date);
  const shift = (n: number) => {
    const t = new Date(today.getFullYear(), today.getMonth(), today.getDate() + n);
    return isoDay(t);
  };
  if (d === shift(0)) return "Today";
  if (d === shift(-1)) return "Yesterday";
  if (d === shift(1)) return "Tomorrow";
  return date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

/**
 * Start (or reopen) the athlete's own workout on a date and open it in the logger: the
 * one path for the day card's row and the Workouts page's Add menu. The server keeps it
 * to one a day; a day that already has one opens it again and the app says so.
 */
export function useStartOwnWorkout(clientId: string) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const start = useServerFn(startLoggedWorkout);
  const flight = useSingleFlight(async (date: Date) => {
    try {
      const res = await start({ data: { clientId, date: isoDay(date) } });
      void qc.invalidateQueries({ queryKey: ["my-workouts", clientId] });
      if (res.reused) toast.message("Opened that day's workout", { description: "One workout of your own a day. Add exercises to it." });
      await navigate({
        to: "/portal/workouts/$dayId",
        params: { dayId: res.dayId },
        search: (res.scheduledWorkoutId ? { instance: res.scheduledWorkoutId } : {}) as any,
      });
    } catch (e: any) {
      toast.error(e?.message || "Couldn't start the workout");
    }
  });
  return flight;
}

export function LogWorkoutButton({
  clientId,
  date = new Date(),
  className,
  variant = "outline",
}: {
  clientId: string;
  date?: Date;
  className?: string;
  /** "row": the last row of the day's card (under its workout, cardio or rest day, the cardio row's style), never a section of its own. */
  variant?: "outline" | "ghost" | "default" | "row";
}) {
  const planned = isPlannedDay(date);
  const label = logWorkoutLabel(date);
  const startOwn = useStartOwnWorkout(clientId);
  const run = () => startOwn.run(date);
  const pending = startOwn.pending;
  if (variant === "row") {
    return (
      <button
        type="button"
        onClick={() => void run()}
        disabled={pending}
        aria-busy={pending || undefined}
        className={cn(
          "mt-3 flex min-h-11 w-full items-center gap-2.5 border-t border-border pt-3 text-left text-sm text-muted-foreground transition hover:text-foreground active:opacity-70 disabled:opacity-70",
          className,
        )}
        data-log-workout
      >
        {pending ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden /> : <Plus className="h-4 w-4 shrink-0" aria-hidden />}
        <span className="min-w-0 flex-1 truncate">
          <span className="font-semibold text-foreground">{label}</span>
          {planned ? " · build it now" : ""}
        </span>
        <ChevronRight className="h-4 w-4 shrink-0" aria-hidden />
      </button>
    );
  }
  return (
    <Button
      type="button"
      variant={variant}
      loading={pending}
      onClick={() => void run()}
      className={cn("min-h-11 w-full gap-2", className)}
      data-log-workout
    >
      <Plus className="h-4 w-4" aria-hidden />
      {label}
    </Button>
  );
}
