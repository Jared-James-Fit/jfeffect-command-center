/**
 * The day's cardio on the Workouts tab: one quiet row under the day's workout
 * (and its "Log a workout"), and one tap opens a quick sheet over the screen
 * to log it: Done as planned, or the numbers off the watch or machine. It
 * closes on its own once it's saved, or with a swipe down.
 *
 * The sheet is CardioCompletionCard in its sheet layout, so a day off's
 * cardio and a training day's (the workout's own last row, `workoutRow`) log
 * exactly as they do everywhere else (cardio-row-log.ts).
 */
import { useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import { Activity, Check, ChevronRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cardioStatus, formatCardioLogLine } from "@/lib/cardio-plan";
import { resolveCardioActivity, formatSpeedRange } from "@/lib/cardio-activity";
import { cardioTargetsView } from "@/lib/analytics/analytics-areas";
import { resolveCardioTargets } from "@/lib/cardio-prescription";
import { useVisualViewportBox } from "@/hooks/use-touch-viewport";
import type { CardioRowRef } from "@/lib/workouts/cardio-row-log";
import { cn } from "@/lib/utils";
import { CardioCompletionCard, useCardioCompletion, type CardioTarget } from "./CardioCompletionCard";

type Props = {
  target: CardioTarget;
  clientId: string;
  date: Date;
  readonly?: boolean;
  /** A training day: the cardio is the workout's own last row, logged through it. */
  workoutRow?: CardioRowRef | null;
  /** "Today", "Sat, Nov 21". */
  dayLabel?: string;
  /** The day's main thing (no workout to start): its Log is the red one. Beside a workout it's quiet. */
  primary?: boolean;
};

/** What the row says under "Cardio": the session to do, or how it went. */
export function cardioRowLine(target: CardioTarget, completion: Record<string, any> | null | undefined, today: boolean): string {
  const status = cardioStatus(completion as any);
  if (status === "logged") {
    const line = formatCardioLogLine(completion as any);
    return line || (target.duration_minutes ? `${target.duration_minutes} min` : "");
  }
  if (status === "skipped") return "";
  const view = resolveCardioActivity(target);
  const smart = resolveCardioTargets(target);
  const main = cardioTargetsView({
    minutes: target.duration_minutes,
    steps: smart.steps,
    calories: smart.calories,
    showCalories: target.show_calories_to_client,
  }).primary;
  const incline = view.isTreadmill && Number(target.incline) > 0 ? `${Number(target.incline)}% incline` : null;
  const speed = view.isTreadmill ? formatSpeedRange(target.speed_min_mph, target.speed_max_mph) || null : null;
  return [main, incline, speed, today ? "any time today" : null].filter(Boolean).join(" · ");
}

export function DayCardioRow({ target, clientId, date, readonly = false, workoutRow = null, dayLabel, primary = false }: Props) {
  const [open, setOpen] = useState(false);
  const dateStr = format(date, "yyyy-MM-dd");
  const { data: completion } = useCardioCompletion(clientId, target.id, dateStr);
  const status = cardioStatus(completion as any);
  const done = status === "logged";
  const skipped = status === "skipped";
  const view = resolveCardioActivity(target);
  const kind = [view.activity, view.modeLabel].filter(Boolean).join(" · ");
  const today = format(new Date(), "yyyy-MM-dd") === dateStr;
  const line = cardioRowLine(target, completion, today && !done && !skipped);

  return (
    <>
      <Card className="p-0" data-section data-day-cardio={done ? "done" : skipped ? "skipped" : "open"}>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex min-h-[64px] w-full items-center gap-3 rounded-2xl px-4 py-3 text-left transition active:scale-[0.99] active:bg-muted/40"
          aria-haspopup="dialog"
          aria-label={`Cardio: ${kind}. ${done ? "Done" : skipped ? "Skipped" : readonly ? "Open" : "Log it"}`}
          data-day-cardio-open
        >
          <span
            className={cn(
              "grid h-9 w-9 shrink-0 place-items-center rounded-full",
              done ? "bg-success/15 text-success" : "bg-muted text-foreground/80",
            )}
            aria-hidden
          >
            {done ? <Check className="h-4 w-4" strokeWidth={3} /> : <Activity className="h-4 w-4" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-semibold leading-snug">
              Cardio {kind && <span className="font-normal text-muted-foreground">· {kind}</span>}
            </span>
            <span className="mt-0.5 block truncate text-[13px] text-muted-foreground">
              {done && <span className="font-medium text-success">Done{line ? " · " : ""}</span>}
              {skipped && <span className="font-medium text-foreground/80">Skipped</span>}
              {!skipped && line}
            </span>
          </span>
          {!done && !skipped && !readonly ? (
            <span
              className={cn(
                "inline-flex h-9 shrink-0 items-center rounded-full px-4 text-[13px] font-semibold",
                primary ? "bg-primary text-primary-foreground" : "bg-secondary text-foreground",
              )}
              data-day-cardio-log
            >
              Log
            </span>
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          )}
        </button>
      </Card>
      <CardioQuickSheet
        open={open}
        onOpenChange={setOpen}
        target={target}
        clientId={clientId}
        date={date}
        readonly={readonly}
        workoutRow={workoutRow}
        dayLabel={dayLabel}
      />
    </>
  );
}

export function CardioQuickSheet({
  open,
  onOpenChange,
  target,
  clientId,
  date,
  readonly = false,
  workoutRow = null,
  dayLabel,
}: Props & { open: boolean; onOpenChange: (open: boolean) => void }) {
  // Typing: the sheet is the screen above the keyboard, the box being typed in kept in view.
  const vv = useVisualViewportBox(open);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!vv?.keyboard) return;
    const el = document.activeElement as HTMLElement | null;
    if (el && bodyRef.current?.contains(el)) el.scrollIntoView({ block: "nearest" });
  }, [vv?.keyboard, vv?.height]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        hideCloseButton
        swipeToClose={!vv?.keyboard}
        className="flex max-h-[88dvh] flex-col gap-0 overflow-hidden rounded-t-[24px] p-0 pb-0 data-[state=closed]:duration-150 data-[state=open]:duration-200 sm:mx-auto sm:max-w-[520px]"
        style={vv?.keyboard ? { top: vv.top + 8, height: vv.height - 8, bottom: "auto", maxHeight: "none" } : undefined}
        // never the keyboard on open: one tap logs it as planned
        onOpenAutoFocus={(e) => e.preventDefault()}
        data-cardio-sheet
      >
        <div aria-hidden className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-muted-foreground/30" />
        <SheetTitle className="sr-only">Cardio</SheetTitle>
        <SheetDescription className="sr-only">Log today's cardio: done as planned, or your numbers.</SheetDescription>
        <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-[max(env(safe-area-inset-bottom),20px)] pt-3">
          <CardioCompletionCard
            layout="sheet"
            target={target}
            clientId={clientId}
            date={date}
            readonly={readonly}
            workoutRow={workoutRow}
            dayLabel={dayLabel}
            onSettled={() => onOpenChange(false)}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
