/**
 * Log a workout that isn't on a program: one tap makes a dated, empty workout
 * (startLoggedWorkout, in the sessions block every program surface leaves out)
 * and opens it in the logger, where Add exercise is the first thing on screen.
 * An empty one already on that day is opened again, never a second one.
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
  /** "row": a section of the day, laid out like the rest day's row (a + in a circle, what
   *  it is, why), so it reads as part of the day instead of a floating button. */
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
          "flex min-h-[60px] w-full items-center gap-3 rounded-2xl border border-dashed border-border px-4 py-3 text-left transition active:bg-muted/40 disabled:opacity-70",
          className,
        )}
        data-log-workout
        data-section
      >
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-foreground" aria-hidden>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold leading-snug">Log a workout</span>
          <span className="mt-0.5 block truncate text-[13px] text-muted-foreground">Trained off your program? Add it here</span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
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
