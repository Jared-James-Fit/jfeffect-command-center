/**
 * CardioCompletionCard — one prescribed cardio session, simplified.
 *
 * Client hierarchy: Activity → Mode → Duration → machine settings →
 * one completion rule → action. Historical `cardio_type` strings are
 * normalized for display only (see @/lib/cardio-activity) so analytics,
 * schedule sync and past logs are untouched.
 *
 * `layout="sheet"` is the Workouts tab's quick cardio sheet (CardioQuickSheet):
 * the same session and form with no card around it and its actions as plain
 * buttons. With `workoutRow` (a training day, where the cardio is the
 * workout's own last row) a log writes that row's set, so the workout, its
 * card and Nutrition all agree (cardio-row-log.ts).
 */

import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Activity, Check, ChevronDown, ChevronUp, Loader2, Pencil, RotateCcw } from "lucide-react";
import { CardMenu, CardMenuItem } from "@/components/workout-day/card-menu";
import { toast } from "sonner";
import { format } from "date-fns";
import { cardioStatus, formatCardioLogLine } from "@/lib/cardio-plan";
import {
  CARDIO_EMPTY_METRICS,
  deleteCardioCompletion,
  saveCardioCompletion,
  type CardioCompletionRow,
} from "@/lib/cardio-completion";
import { resolveCardioTargets, resolveCompletionTarget } from "@/lib/cardio-prescription";
import {
  addCardioCompletionExtras,
  cardioRowSetPayload,
  clearCardioRowSets,
  logCardioRowSet,
  type CardioRowRef,
} from "@/lib/workouts/cardio-row-log";
import { withCardioDone } from "@/lib/workouts/workout-cardio";
import { cardioNoteForAthlete, cardioTargetsView } from "@/lib/analytics/analytics-areas";
import {
  completionTargetParts,
  formatSpeedRange,
  resolveCardioActivity,
} from "@/lib/cardio-activity";

type CardioTarget = {
  id: string;
  cardio_type: string;
  custom_type: string | null;
  day_type: string;
  custom_day_type: string | null;
  duration_minutes: number | null;
  intensity: string | null;
  heart_rate_zone: string | null;
  machine_preference: string | null;
  goal: string | null;
  step_target: number | null;
  step_target_mode?: "auto" | "custom" | null;
  calorie_target_min: number | null;
  calorie_target_mode?: "auto" | "custom" | null;
  incline?: number | null;
  speed_min_mph?: number | null;
  speed_max_mph?: number | null;
  calorie_target_max: number | null;
  show_calories_to_client: boolean;
  client_notes: string | null;
};

type Props = {
  target: CardioTarget;
  clientId: string;
  date?: Date;
  readonly?: boolean;
  /** "primary": the day's main thing (a day off's cardio), its Done the red button;
   *  "secondary": beside a workout, whose Start is the day's one red button. */
  emphasis?: "primary" | "secondary";
  /** The day it's for ("Today", "Sat, Nov 21"), said before the minutes. */
  dayLabel?: string;
  /** Anything that belongs under the session (the next workout on a day off). */
  footer?: ReactNode;
  /** "sheet": inside the quick cardio sheet (no card around it, its actions as buttons). */
  layout?: "card" | "sheet";
  /** The workout's own cardio row (a training day): a log writes its set. */
  workoutRow?: CardioRowRef | null;
  /** After a log, a skip or an undo (the sheet closes). */
  onSettled?: () => void;
};

/** The day's log of one cardio session (null when there's none). Shared by the card, the quick sheet and its row. */
export function useCardioCompletion(clientId: string, targetId: string, dateStr: string) {
  return useQuery({
    queryKey: ["cardio-completion", clientId, targetId, dateStr],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("cardio_completions")
        .select("*")
        .eq("client_id", clientId)
        .eq("cardio_target_id", targetId)
        .eq("completed_date", dateStr)
        .limit(1);
      if (error) throw error;
      return ((data ?? []) as any[])[0] ?? null;
    },
    // logging the cardio inside the workout fills this in (the database does), so read it fresh
    staleTime: 5_000,
  });
}

export type { CardioTarget };

export function CardioCompletionCard({
  target,
  clientId,
  date,
  readonly = false,
  emphasis = "primary",
  dayLabel,
  footer,
  layout = "card",
  workoutRow = null,
  onSettled,
}: Props) {
  const sheet = layout === "sheet";
  const qc = useQueryClient();
  const dateStr = date ? format(date, "yyyy-MM-dd") : format(new Date(), "yyyy-MM-dd");
  const [expanded, setExpanded] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actualDuration, setActualDuration] = useState("");
  const [rpe, setRpe] = useState("");
  const [notes, setNotes] = useState("");
  const [distance, setDistance] = useState("");
  const [distanceUnit, setDistanceUnit] = useState("km");
  const [avgSpeed, setAvgSpeed] = useState("");
  const [incline, setIncline] = useState("");
  const [calories, setCalories] = useState("");
  const [steps, setSteps] = useState("");
  const [avgHr, setAvgHr] = useState("");

  const { data: completion, isLoading } = useCardioCompletion(clientId, target.id, dateStr);

  const status = cardioStatus(completion as any);
  const isCompleted = status === "logged";
  const isSkipped = status === "skipped";
  const view = resolveCardioActivity(target);
  const smartTargets = resolveCardioTargets(target);

  useEffect(() => {
    if (!expanded) return;
    const c: any = completion;
    setActualDuration(c?.duration_minutes != null ? String(c.duration_minutes) : "");
    setRpe(c?.rpe != null ? String(c.rpe) : "");
    setNotes(c?.notes ?? "");
    setDistance(c?.distance != null ? String(c.distance) : "");
    setDistanceUnit(c?.distance_unit ?? "km");
    setAvgSpeed(c?.avg_speed != null ? String(c.avg_speed) : "");
    setIncline(c?.incline != null ? String(c.incline) : "");
    setCalories(c?.calories != null ? String(c.calories) : "");
    setSteps(c?.steps != null ? String(c.steps) : "");
    setAvgHr(c?.avg_heart_rate != null ? String(c.avg_heart_rate) : "");
  }, [expanded, completion]);

  const speedLabel = view.isTreadmill
    ? formatSpeedRange(target.speed_min_mph, target.speed_max_mph)
    : null;
  const inclineLabel = view.isTreadmill && Number(target.incline) > 0
    ? `${Number(target.incline)}%`
    : null;
  const finishParts = completionTargetParts({
    duration_minutes: target.duration_minutes,
    steps: smartTargets.steps,
    calories: smartTargets.calories,
    showCalories: target.show_calories_to_client,
  });
  // HR zone appears only when the coach intentionally prescribed one.
  const hrZone = target.heart_rate_zone?.trim() || null;
  const effort = target.intensity?.trim() || null;

  const key = { client_id: clientId, cardio_target_id: target.id, completed_date: dateStr };
  const queryKey = ["cardio-completion", clientId, target.id, dateStr];

  // Every cardio surface (workout summary, analytics, recovery) keys off
  // "cardio" somewhere in its first query-key segment.
  function refreshCardioViews(saved?: CardioCompletionRow | null) {
    if (saved !== undefined) qc.setQueryData(queryKey, saved);
    qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0] ?? "").includes("cardio") });
  }

  // The workout's row changed: the Workouts card and Home say so now (the cached
  // list set in place, as the logger does), the logger reads its sets again.
  function refreshWorkoutRow(done: boolean) {
    if (!workoutRow) return;
    const { dayId } = workoutRow;
    qc.setQueriesData({ queryKey: ["my-workouts"] }, (old: unknown) => withCardioDone(old, dayId, done));
    qc.setQueriesData({ queryKey: ["workout-progress", dayId] }, (old: unknown) =>
      old && typeof old === "object" ? { ...(old as object), cardioDone: done } : old,
    );
    void qc.invalidateQueries({ queryKey: ["pl-day-results", dayId] });
    void qc.invalidateQueries({ queryKey: ["my-workouts"], refetchType: "none" });
    void qc.invalidateQueries({ queryKey: ["workout-progress", dayId], refetchType: "none" });
  }

  async function run(action: () => Promise<void>) {
    if (readonly || saving) return;
    setSaving(true);
    try {
      await action();
      onSettled?.();
    } catch (e: any) {
      toast.error(e?.message ? `Couldn't save cardio: ${e.message}` : "Couldn't save cardio. Try again.");
    } finally {
      setSaving(false);
    }
  }

  // One tap: "I did the session as prescribed", so it records the planned
  // minutes (the button says so). Tap again to reset.
  const toggleComplete = () => run(async () => {
    if (isCompleted || isSkipped) {
      if (workoutRow) await clearCardioRowSets(supabase, clientId, workoutRow.rowId);
      await deleteCardioCompletion(supabase, key);
      refreshCardioViews(null);
      refreshWorkoutRow(false);
      toast.success("Cardio reset to not started");
      return;
    }
    if (workoutRow) {
      await logCardioRowSet(supabase, cardioRowSetPayload(clientId, workoutRow.rowId, { planned: target.duration_minutes ?? null }));
      refreshCardioViews();
      refreshWorkoutRow(true);
      toast.success("Cardio logged!");
      return;
    }
    const saved = await saveCardioCompletion(supabase, {
      ...key,
      completed: true,
      skipped: false,
      duration_minutes: target.duration_minutes ?? null,
      cardio_type: target.cardio_type,
      day_type: target.day_type,
      completion_target: "manual",
    });
    refreshCardioViews(saved);
    toast.success("Cardio logged!");
  });

  const markSkipped = () => run(async () => {
    const saved = await saveCardioCompletion(supabase, {
      ...key,
      ...CARDIO_EMPTY_METRICS,
      completed: false,
      skipped: true,
      cardio_type: target.cardio_type,
      day_type: target.day_type,
    });
    refreshCardioViews(saved);
    toast.success("Cardio marked as skipped");
  });

  const saveDetails = () => run(async () => {
    const num = (v: string) => {
      const n = Number(v);
      return v.trim() !== "" && Number.isFinite(n) && n >= 0 ? n : null;
    };
    const minutes = num(actualDuration);
    if (workoutRow) {
      await logCardioRowSet(supabase, cardioRowSetPayload(clientId, workoutRow.rowId, {
        entry: { minutes, calories: num(calories), rpe: num(rpe), distance, distanceUnit },
      }));
      // what the set can't hold, onto the completion the database just made from it
      await addCardioCompletionExtras(supabase, key, {
        distance: num(distance),
        distance_unit: num(distance) != null ? distanceUnit : null,
        avg_speed: num(avgSpeed),
        incline: num(incline),
        steps: num(steps) != null ? Math.round(num(steps)!) : null,
        avg_heart_rate: num(avgHr) != null ? Math.round(num(avgHr)!) : null,
        notes: notes.trim() || null,
      });
      refreshCardioViews();
      refreshWorkoutRow(true);
      toast.success("Cardio logged!");
      setExpanded(false);
      return;
    }
    const completedBy = resolveCompletionTarget({
      duration_minutes: target.duration_minutes,
      step_target: smartTargets.steps,
      calorie_target_min: smartTargets.calories,
      logged_duration_minutes: minutes,
      logged_steps: num(steps),
      logged_calories: num(calories),
    });
    const saved = await saveCardioCompletion(supabase, {
      ...key,
      completed: true,
      skipped: false,
      // what they typed only: a blank time is unknown, never the plan's
      duration_minutes: minutes != null ? Math.round(minutes) : null,
      cardio_type: target.cardio_type,
      rpe: num(rpe),
      distance: num(distance),
      distance_unit: num(distance) != null ? distanceUnit : null,
      avg_speed: num(avgSpeed),
      incline: num(incline),
      calories: num(calories) != null ? Math.round(num(calories)!) : null,
      steps: num(steps) != null ? Math.round(num(steps)!) : null,
      completion_target: completedBy ?? "manual",
      avg_heart_rate: num(avgHr) != null ? Math.round(num(avgHr)!) : null,
      notes: notes.trim() || null,
      day_type: target.day_type,
    });
    refreshCardioViews(saved);
    toast.success("Cardio logged!");
    setExpanded(false);
  });

  const kph = view.isTreadmill ? formatSpeedRange(target.speed_min_mph, target.speed_max_mph, "kph") : null;
  // The session in one line, the way it's done: "5% incline · 2–3 mph · RPE 3–4".
  // The km/h, what else counts and the coach's full note are one tap away (Details).
  const settings = [inclineLabel ? `${inclineLabel} incline` : null, speedLabel || null, effort || null, hrZone || null]
    .filter(Boolean)
    .join(" · ");
  // The main target said big; anything else that also counts as done, under it
  // (calories are a machine's or a watch's estimate and say so).
  void finishParts;
  const targets = cardioTargetsView({
    minutes: target.duration_minutes,
    steps: smartTargets.steps,
    calories: smartTargets.calories,
    showCalories: target.show_calories_to_client,
  });
  const finishLine = !isCompleted ? targets.alternatives : null;
  // A note that only restates the old "ANY ONE target" rule says nothing the targets don't.
  const coachNote = cardioNoteForAthlete(target.client_notes);
  const title = [view.activity, view.modeLabel].filter(Boolean).join(" · ");
  const logLine = isCompleted ? formatCardioLogLine(completion as any) : "";
  // the sheet is the one thing on screen: its Done is the red button, its type big
  const isPrimary = sheet || emphasis === "primary";
  const hasDetails = !!(coachNote || finishLine || kph);
  const settled = isCompleted || isSkipped;
  // done or skipped: one quiet line ("Done · 30 min · RPE 4"); the strip above already says the day
  const settledDetail = isCompleted ? (logLine || (target.duration_minutes ? `${target.duration_minutes} min` : "")) : "";

  const body = (
      <>
        <div className="flex items-start gap-3">
          {/* done: a filled green check where the pulse line was; skipped: a quiet pulse line */}
          {settled && !expanded && (
            <span
              className={cn(
                "mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full",
                isCompleted ? "bg-success/15 text-success" : "bg-muted text-muted-foreground",
              )}
              aria-hidden
            >
              {isCompleted ? <Check className="h-4 w-4" strokeWidth={3} /> : <Activity className="h-4 w-4" />}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <div className={`flex items-center gap-1.5 font-semibold leading-snug ${isPrimary && !settled ? "text-lg" : "text-base"}`}>
              {/* a pulse line, never a heart (a heart reads as a favourite) */}
              {(!settled || expanded) && <Activity className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
              <span className="min-w-0 truncate">{title}</span>
            </div>
            {!settled && dayLabel && (
              <div className="mt-0.5 text-[13px] text-muted-foreground" data-cardio-meta>{dayLabel}</div>
            )}
            {settled && (
              <div className="mt-0.5 truncate text-[13px] text-muted-foreground" data-cardio-meta>
                <span className={cn("font-medium", isCompleted ? "text-success" : "text-foreground/80")} data-cardio-done={isCompleted ? "" : undefined}>
                  {isCompleted ? "Done" : "Skipped"}
                </span>
                {settledDetail ? <span> · {settledDetail}</span> : null}
              </div>
            )}
          </div>
          {/* the rare one sits up here, out of the way of Done: Skip, or Edit / Undo in a ⋯ once it's logged */}
          {!readonly && !settled && !expanded && (
            <Button
              size="sm"
              variant="ghost"
              className="-mr-1.5 -mt-1 h-10 shrink-0 px-2.5 text-muted-foreground"
              onClick={markSkipped}
              disabled={saving || isLoading}
              aria-label="Skip cardio today"
              data-cardio-skip
            >
              Skip
            </Button>
          )}
          {!readonly && settled && !expanded && !sheet && (
            <div className="-mr-2 -mt-1.5 shrink-0">
              <CardMenu name={title} ariaLabel="Cardio options" description="Change or undo this cardio" align="end" buttonClassName="h-10 w-10 p-0 text-muted-foreground">
                {isCompleted && (
                  <CardMenuItem onSelect={() => setExpanded(true)}>
                    <Pencil className="mr-2 h-4 w-4" /> Edit details
                  </CardMenuItem>
                )}
                <CardMenuItem onSelect={toggleComplete} disabled={saving || isLoading} aria-label="Undo: mark cardio not started">
                  <RotateCcw className="mr-2 h-4 w-4" /> {isCompleted ? "Undo: not done yet" : "Undo skip"}
                </CardMenuItem>
              </CardMenu>
            </div>
          )}
        </div>

        {/* What to do, said once: the target big, then one line of how. */}
        {!settled && targets.primary && (
          <div className={cn("mt-2 font-semibold tabular-nums tracking-tight", isPrimary ? "text-2xl" : "text-xl")} data-cardio-target>
            {targets.primary}
          </div>
        )}
        {!settled && settings && (
          <div className="mt-0.5 text-[14px] leading-snug text-foreground/90" data-cardio-prescription>
            {settings}
          </div>
        )}

        {isCompleted && completion?.notes && !expanded && (
          <p className="mt-1.5 pl-11 text-[13px] italic text-muted-foreground">"{completion.notes}"</p>
        )}

        {/* In the sheet, a logged or skipped session's two changes, said out loud (no ⋯ in a sheet) */}
        {sheet && !readonly && settled && !expanded && (
          <div className="mt-4 grid grid-cols-2 gap-2" data-cardio-sheet-settled>
            {isCompleted ? (
              <Button size="lg" variant="outline" onClick={() => setExpanded(true)} disabled={saving} data-cardio-edit>
                <Pencil className="mr-1.5 h-4 w-4" /> Edit details
              </Button>
            ) : (
              <Button size="lg" variant="outline" onClick={() => setExpanded(true)} disabled={saving} data-cardio-log-details>
                Log it instead
              </Button>
            )}
            <Button size="lg" variant="ghost" className="text-muted-foreground" onClick={toggleComplete} disabled={saving || isLoading} data-cardio-undo>
              {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <RotateCcw className="mr-1.5 h-4 w-4" />}
              {isCompleted ? "Undo" : "Undo skip"}
            </Button>
          </div>
        )}

        {/* The coach's note (one line), and behind the same tap: km/h and what else counts. */}
        {!settled && hasDetails && (
          <button
            type="button"
            onClick={() => setNoteOpen((v) => !v)}
            className="mt-2 flex w-full items-start gap-1 text-left text-[13px] leading-snug text-muted-foreground"
            aria-expanded={noteOpen}
            data-cardio-note
          >
            <span className="min-w-0 flex-1">
              {coachNote ? (
                <span className={noteOpen ? "whitespace-pre-wrap" : "line-clamp-1"}>
                  <span className="font-medium text-foreground/80">Coach: </span>
                  {coachNote}
                </span>
              ) : (
                !noteOpen && <span>Details</span>
              )}
              {noteOpen && (
                <span className="mt-1 block space-y-0.5">
                  {kph && <span className="block">Speed in km/h: {kph}</span>}
                  {finishLine && <span className="block">{finishLine}</span>}
                </span>
              )}
            </span>
            {noteOpen ? <ChevronUp className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> : <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />}
          </button>
        )}

        {!readonly && !expanded && !isCompleted && !isSkipped && (
          <div className="mt-3 flex items-center gap-2">
            {/* One tap: done as written. Beside a workout the workout's Start is the day's
                one red button, so there this is the secondary choice. */}
            <Button
              size={isPrimary ? "lg" : "default"}
              variant={isPrimary ? "default" : "secondary"}
              className="min-w-0 flex-1"
              onClick={toggleComplete}
              disabled={saving || isLoading}
              data-cardio-done-planned
            >
              {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Check className="mr-1.5 h-4 w-4 max-[359px]:hidden" />}
              <span className="max-[359px]:hidden">Done as planned</span>
              <span className="hidden max-[359px]:inline">Done</span>
            </Button>
            <Button
              size={isPrimary ? "lg" : "default"}
              variant="outline"
              className="shrink-0 px-4 max-[359px]:px-3"
              onClick={() => setExpanded(true)}
              disabled={saving}
              data-cardio-log-details
            >
              Log details
            </Button>
          </div>
        )}

        {expanded && !readonly && (
          <div className="mt-3 space-y-3 border-t border-border pt-3" data-cardio-form>
            <p className="text-[13px] text-muted-foreground">
              Copy it off your watch or machine. One number is enough.
            </p>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <Label className="text-xs">Minutes</Label>
                <Input
                  type="text"
                  inputMode="decimal"
                  placeholder={target.duration_minutes ? String(target.duration_minutes) : "—"}
                  value={actualDuration}
                  onChange={(e) => setActualDuration(e.target.value)}
                  className="h-10 text-base md:text-sm"
                />
              </div>
              <div>
                <Label className="text-xs">Calories</Label>
                <Input
                  type="text"
                  inputMode="numeric"
                  placeholder={smartTargets.calories ? String(smartTargets.calories) : "—"}
                  value={calories}
                  onChange={(e) => setCalories(e.target.value)}
                  className="h-10 text-base md:text-sm"
                />
              </div>
              <div>
                <Label className="text-xs">Avg HR</Label>
                <Input type="text" inputMode="numeric" placeholder="—" value={avgHr} onChange={(e) => setAvgHr(e.target.value)} className="h-10 text-base md:text-sm" />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <Label className="text-xs">Distance</Label>
                <Input type="text" inputMode="decimal" placeholder="—" value={distance} onChange={(e) => setDistance(e.target.value)} className="h-10 text-base md:text-sm" />
              </div>
              <div>
                <Label className="text-xs">Unit</Label>
                <select
                  value={distanceUnit}
                  onChange={(e) => setDistanceUnit(e.target.value)}
                  className="h-10 w-full rounded-lg border border-input bg-background px-2 text-base md:text-sm"
                >
                  <option value="km">km</option>
                  <option value="mi">mi</option>
                  {/* the workout's set keeps km or mi */}
                  {!workoutRow && <option value="m">m</option>}
                </select>
              </div>
              <div>
                <Label className="text-xs">Steps</Label>
                <Input
                  type="text"
                  inputMode="numeric"
                  placeholder={smartTargets.steps ? String(smartTargets.steps) : "—"}
                  value={steps}
                  onChange={(e) => setSteps(e.target.value)}
                  className="h-10 text-base md:text-sm"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowMore((v) => !v)}
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              {showMore ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              More details (optional)
            </button>

            {showMore && (
              <div className="space-y-2">
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <Label className="text-xs">RPE</Label>
                    <Input type="text" inputMode="decimal" placeholder="—" value={rpe} onChange={(e) => setRpe(e.target.value)} className="h-10 text-base md:text-sm" />
                  </div>
                  {view.isTreadmill && (
                    <>
                      <div>
                        <Label className="text-xs">Speed</Label>
                        <Input type="text" inputMode="decimal" placeholder={target.speed_min_mph ? String(target.speed_min_mph) : "—"} value={avgSpeed} onChange={(e) => setAvgSpeed(e.target.value)} className="h-10 text-base md:text-sm" />
                      </div>
                      <div>
                        <Label className="text-xs">Incline %</Label>
                        <Input type="text" inputMode="decimal" placeholder={target.incline ? String(target.incline) : "—"} value={incline} onChange={(e) => setIncline(e.target.value)} className="h-10 text-base md:text-sm" />
                      </div>
                    </>
                  )}
                </div>
                <div>
                  <Label className="text-xs">Notes</Label>
                  <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="How did it feel?" rows={2} className="text-sm" />
                </div>
              </div>
            )}

            <div className="flex gap-2">
              <Button size={sheet ? "lg" : "sm"} className="flex-1" onClick={saveDetails} disabled={saving} data-cardio-save>
                {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1.5 h-3.5 w-3.5" />}
                {isCompleted ? "Save changes" : "Log cardio"}
              </Button>
              <Button size={sheet ? "lg" : "sm"} variant="ghost" onClick={() => setExpanded(false)}>Cancel</Button>
            </div>
          </div>
        )}
        {footer}
      </>
  );

  if (sheet) {
    return (
      <div data-cardio-card={status} data-cardio-layout="sheet">
        {body}
      </div>
    );
  }
  return (
    <Card className="overflow-hidden" data-section data-cardio-card={status} data-cardio-emphasis={emphasis}>
      <div className={isPrimary ? "p-4 md:p-5" : "px-4 py-3.5"}>{body}</div>
    </Card>
  );
}
