/**
 * Log a workout that isn't on a program: one tap makes a dated, empty workout
 * (startLoggedWorkout, in the sessions block every program surface leaves out)
 * and opens it in the logger, where Add exercise is the first thing on screen.
 * One a day: a workout already logged that day is opened again, never a second one.
 */
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { startLoggedWorkout } from "@/lib/at-home-backup.functions";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { cn } from "@/lib/utils";

function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Only today or a day that's passed: a workout is logged once it's done or under way. */
export function canLogWorkoutOn(date: Date, today: Date = new Date()): boolean {
  return isoDay(date) <= isoDay(today);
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
  const navigate = useNavigate();
  const qc = useQueryClient();
  const start = useServerFn(startLoggedWorkout);
  const { run, pending } = useSingleFlight(async () => {
    try {
      const res = await start({ data: { clientId, date: isoDay(date) } });
      void qc.invalidateQueries({ queryKey: ["my-workouts", clientId] });
      await navigate({
        to: "/portal/workouts/$dayId",
        params: { dayId: res.dayId },
        search: (res.scheduledWorkoutId ? { instance: res.scheduledWorkoutId } : {}) as any,
      });
    } catch (e: any) {
      toast.error(e?.message || "Couldn't start the workout");
    }
  });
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
          <span className="font-semibold text-foreground">Log a workout</span> · off your program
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
      Log a workout
    </Button>
  );
}
