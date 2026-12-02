import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useViewingAsClient } from "@/lib/client-impersonation";
import { useNavigate } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Plus, Trash2, ChevronLeft, ChevronRight, Loader2, CheckCircle2, AlertTriangle, RefreshCw, MessageCircle, Clock } from "lucide-react";
import { toast } from "sonner";
import { ChipGrid } from "./chip-grid";
import {
  MAIN_GOALS, WEEKDAYS, WEEKDAY_LABELS, WORKOUT_LENGTHS,
  EXPERIENCE_LEVELS, TRAINING_STYLES, TRAINING_LOCATIONS, EQUIPMENT_OPTIONS,
  NUTRITION_GOALS, NUTRITION_PREFS, NUTRITION_CHALLENGES, NUTRITION_CHALLENGES_MAX,
  EDITABLE_GOALS_FIELDS,
  type ClientGoalsSetupRow,
} from "@/lib/client-goals/schema";
import { getAccountSetupPrefillFn, saveGoalsSetupFn } from "@/lib/client-goals/goals.functions";
import {
  availabilityWith, codesToDays, daysToCodes, pickTrainingDays, sameDays, weekOrder,
} from "@/lib/client-goals/schedule-sync";
import { listDays, longestRun } from "@/lib/plan-days-fit";
import { rescheduleFromCommittedDays } from "@/lib/schedule-bulk.functions";
import { refreshScheduleViews, toastScheduleSaved } from "@/components/training-schedule-card";
import { SHORT_DAY, WEEK_DAYS, type WeekDay } from "@/lib/training-schedule";
import { cn } from "@/lib/utils";
import { LifestyleStep } from "@/components/client-context/lifestyle-questions";
import {
  classifyLocation,
  EQUIPMENT_GROUPS,
  REAL_EQUIPMENT_ITEMS,
} from "@/lib/client-goals/equipment-flow";

type Props = {
  clientId: string;
  /** Optional: called after a successful Finish. */
  onComplete?: () => void;
  /** Render compact in a sheet (skip the full progress header). */
  compact?: boolean;
  nutritionOnly?: boolean;
};

const STEPS = [
  "Goals",
  "Training availability",
  "Training experience",
  "Work & lifestyle",
  "Gym & equipment",
  "Nutrition",
  "Injuries",
  "Final notes",
] as const;

export function GoalsSetupFlow({ clientId, onComplete, compact, nutritionOnly = false }: Props) {
  const preview = useViewingAsClient();
  const steps = nutritionOnly ? [STEPS[5], STEPS[7]] : STEPS;
  const activeStepIndex = (index: number) => nutritionOnly ? (index === 0 ? 5 : 7) : index;
  const qc = useQueryClient();
  const [step, setStep] = useState(0);
  const saveGoalsSetup = useServerFn(saveGoalsSetupFn);
  const readPrefill = useServerFn(getAccountSetupPrefillFn);
  const prefill = useQuery({ queryKey: ["account-setup-prefill", clientId], queryFn: () => readPrefill({ data: { clientId } }), retry: false });
  const reschedule = useServerFn(rescheduleFromCommittedDays);
  const navigate = useNavigate();
  const [saveFailed, setSaveFailed] = useState<string | null>(null);
  const [stepSaveFailed, setStepSaveFailed] = useState<string | null>(null);
  // Work & lifestyle saves each answer itself (client_lifestyle); a new client answers employment first
  const [lifestyleReady, setLifestyleReady] = useState(true);
  const draftKey = `goals-setup-draft:${clientId}`;

  const { data: row, isLoading } = useQuery({
    queryKey: ["client-goals-setup", clientId],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("client_goals_setup")
        .select("*")
        .eq("client_id", clientId)
        .maybeSingle();
      if (error) throw error;
      return data as ClientGoalsSetupRow | null;
    },
  });

  // The program schedule: "days a week" and "which days" here ARE these days
  // (a save writes them and moves upcoming workouts; the DB mirrors changes
  // made anywhere else back into Goals & Setup).
  const { data: committedDays, isLoading: scheduleLoading } = useQuery({
    queryKey: ["client-committed-days", clientId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("clients")
        .select("committed_training_days")
        .eq("id", clientId)
        .maybeSingle();
      if (error) throw error;
      return weekOrder((data as { committed_training_days: string[] | null } | null)?.committed_training_days);
    },
  });

  // Local working copy hydrated from server.
  const [local, setLocal] = useState<Partial<ClientGoalsSetupRow>>({});
  // The exact training days picked here, and the schedule they were picked
  // from (sent only when they differ, so an untouched step never overwrites a
  // schedule changed elsewhere since).
  const [trainingDays, setTrainingDays] = useState<WeekDay[]>([]);
  const scheduleBaseRef = useRef<WeekDay[]>([]);
  const hydratedClientRef = useRef<string | null>(null);
  useEffect(() => {
    // Re-hydrate whenever the target client changes (coach switching
    // between client profiles in the admin sheet).
    if (hydratedClientRef.current === clientId) return;
    if (isLoading || scheduleLoading || prefill.isPending) return;
    // Merge server row with any local draft from this device — the draft
    // wins so a tab reload doesn't lose unsaved typing.
    let draft: Partial<ClientGoalsSetupRow> | null = null;
    try {
      if (!preview && typeof window !== "undefined") {
        const raw = window.localStorage.getItem(draftKey);
        if (raw) draft = JSON.parse(raw);
      }
    } catch { /* ignore parse / quota errors */ }
    const merged: Partial<ClientGoalsSetupRow> = { ...(row ?? {}), ...(draft ?? {}) };
    if (!nutritionOnly && !merged.main_goal && !(draft && Object.prototype.hasOwnProperty.call(draft, "main_goal")) && prefill.data?.goals.main_goal) merged.main_goal = prefill.data.goals.main_goal;
    const live = committedDays ?? [];
    if (live.length) {
      // The schedule wins over this device's draft: it may have changed since.
      merged.training_days_per_week = live.length;
      merged.available_weekdays = availabilityWith(merged.available_weekdays, live) as any;
    }
    scheduleBaseRef.current = live;
    setTrainingDays(live);
    setLocal(merged);
    hydratedClientRef.current = clientId;
  }, [row, isLoading, committedDays, scheduleLoading, clientId, draftKey, prefill.isPending, prefill.data, nutritionOnly, preview]);

  // Persist working copy as a draft on this device — survives reload, tab
  // close, and network failures. Cleared after a successful save.
  useEffect(() => {
    if (preview || hydratedClientRef.current !== clientId) return;
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(draftKey, JSON.stringify(local));
    } catch { /* quota: ignore */ }
  }, [local, clientId, draftKey, preview]);

  // When the user toggles "No" to a conditional question, drop any stale
  // free-text detail so they're not confused by a hidden value.
  useEffect(() => {
    if (local.food_restrictions_has === false && local.food_restrictions_details) {
      setLocal((p) => ({ ...p, food_restrictions_details: null }));
    }
  }, [local.food_restrictions_has]);
  useEffect(() => {
    if (local.injuries_has === false && local.injuries_details) {
      setLocal((p) => ({ ...p, injuries_details: null }));
    }
  }, [local.injuries_has]);

  const setField = <K extends keyof ClientGoalsSetupRow>(k: K, v: ClientGoalsSetupRow[K]) =>
    setLocal((p) => ({ ...p, [k]: v }));

  // Build a clean, whitelisted patch from the local state. Trims string
  // fields and coerces empty strings to null so Finish never trips zod
  // on rows that contain extra DB-only columns (id, timestamps, audit).
  function buildPatch(extra?: Partial<ClientGoalsSetupRow>): Record<string, unknown> {
    const merged: any = { ...local, ...(extra ?? {}) };
    const out: Record<string, unknown> = {};
    for (const key of EDITABLE_GOALS_FIELDS) {
      if (nutritionOnly && !(key.startsWith("nutrition_") || ["food_restrictions_has", "food_restrictions_details", "cooking_skill", "food_dislikes", "final_notes"].includes(key))) continue;
      if (!(key in merged)) continue;
      let v: any = merged[key];
      if (typeof v === "string") {
        const trimmed = v.trim();
        v = trimmed.length === 0 ? null : trimmed;
      }
      out[key] = v;
    }
    return out;
  }

  const upsert = useMutation({
    mutationFn: async (patch: Partial<ClientGoalsSetupRow> & { completed?: boolean }) => {
      const days = !nutritionOnly && trainingDays.length && !sameDays(trainingDays, scheduleBaseRef.current) ? trainingDays : undefined;
      const res = await saveGoalsSetup({ data: { clientId, patch, trainingDays: days } });
      if (days) scheduleBaseRef.current = days;
      return res;
    },
    onSuccess: (res) => {
      if (res?.schedule) {
        // New training days: the program moved onto them.
        refreshScheduleViews(qc, clientId);
        toastScheduleSaved(res.schedule, res.schedule.days.length, async () => {
          await reschedule({ data: { clientId, includePinned: true } });
          refreshScheduleViews(qc, clientId);
        });
      }
      qc.invalidateQueries({ queryKey: ["client-goals-setup", clientId] });
      // Make sure dependent surfaces (Action Centre, banners) refresh too.
      qc.invalidateQueries({ queryKey: ["my-client"] });
      // Saved successfully — the device draft is no longer needed.
      try {
        if (typeof window !== "undefined") window.localStorage.removeItem(draftKey);
      } catch { /* ignore */ }
    },
  });

  const saveAndAdvance = async (extra?: Partial<ClientGoalsSetupRow>) => {
    if (preview) { setStep(s => Math.min(steps.length - 1, s + 1)); return; }
    try {
      setSaveFailed(null);
      setStepSaveFailed(null);
      await upsert.mutateAsync(buildPatch(extra) as any);
      setStep((s) => Math.min(steps.length - 1, s + 1));
    } catch (e: any) {
      // Don't trap the user — answers persist locally and will retry.
      setStepSaveFailed(
        typeof e?.message === "string" && e.message
          ? e.message
          : "We couldn't save your latest changes — they're saved on this device.",
      );
      toast.error("Couldn't save right now — your answers are kept on this device.");
      setStep((s) => Math.min(steps.length - 1, s + 1));
    }
  };

  const saveAndExit = async () => {
    if (preview) { if (onComplete) onComplete(); else await navigate({ to: "/portal" }); return; }
    try {
      await upsert.mutateAsync(buildPatch() as any);
      toast.success("Saved — you can finish later");
    } catch {
      toast.error("We couldn't save your latest changes. You can still use the app and try again later.");
    } finally {
      // Always let them out — never trap on a network failure.
      onComplete?.();
    }
  };

  const finish = async () => {
    if (preview) { if (onComplete) onComplete(); else await navigate({ to: "/portal" }); return; }
    if (upsert.isPending) return; // dedupe double-taps
    if (nutritionOnly && !local.nutrition_goal) { toast.error("Choose your nutrition goal first"); setStep(0); return; }
    setSaveFailed(null);
    setStepSaveFailed(null);
    try {
      await upsert.mutateAsync({ ...buildPatch(), completed: true } as any);
      toast.success("Setup complete. You're ready to go.");
      onComplete?.();
      // Default redirect — caller can override via onComplete returning early.
      try {
        await navigate({ to: "/portal" });
      } catch { /* navigation may be unavailable in tests */ }
    } catch (e: any) {
      setSaveFailed(
        typeof e?.message === "string" && e.message
          ? e.message
          : "We couldn't complete your setup right now.",
      );
    }
  };

  if (isLoading || scheduleLoading) {
    return (
      <div className="flex h-48 items-center justify-center text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading…
      </div>
    );
  }

  const pct = Math.round(((step + 1) / steps.length) * 100);

  return (
    <div className="space-y-4">
      {preview && <p className="text-xs text-muted-foreground">Client preview · nothing is saved.</p>}
      {!compact && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold uppercase tracking-wide text-muted-foreground">
              Step {step + 1} of {steps.length}
            </span>
            <span className="text-muted-foreground">{steps[step]}</span>
          </div>
          <Progress value={pct} />
        </div>
      )}

      <Card className="p-4 sm:p-5">
        {activeStepIndex(step) === 0 && <GoalsStep value={local} setField={setField} />}
        {activeStepIndex(step) === 1 && (
          <AvailabilityStep
            value={local}
            setField={setField}
            trainingDays={trainingDays}
            onTrainingDays={setTrainingDays}
            scheduled={scheduleBaseRef.current.length > 0}
          />
        )}
        {activeStepIndex(step) === 2 && <ExperienceStep value={local} setField={setField} />}
        {activeStepIndex(step) === 3 && (
          <LifestyleStep preview={preview} clientId={clientId} requireEmployment={!row?.completed_at} onReady={setLifestyleReady} onSkip={() => void saveAndAdvance()} />
        )}
        {activeStepIndex(step) === 4 && <EquipmentStep key={clientId} value={local} setField={setField} />}
        {activeStepIndex(step) === 5 && <NutritionStep value={local} setField={setField} />}
        {activeStepIndex(step) === 6 && <InjuriesStep value={local} setField={setField} />}
        {activeStepIndex(step) === 7 && <FinalStep value={local} setField={setField} />}
      </Card>

      {saveFailed && (
        <Card className="border-destructive/40 bg-destructive/5 p-4 space-y-3">
          <div className="flex items-start gap-2 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
            <div>
              <div className="font-semibold text-destructive">We couldn't complete your setup</div>
              <p className="mt-1 text-muted-foreground">
                Your answers are still saved on this device — your account is fully accessible.
                Retry now, finish later, or message your coach for help.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={finish} disabled={upsert.isPending}>
              <RefreshCw className="mr-1 h-4 w-4" /> Retry
            </Button>
            <Button size="sm" variant="outline" onClick={saveAndExit} disabled={upsert.isPending}>
              <Clock className="mr-1 h-4 w-4" /> Continue later
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                try { await navigate({ to: "/portal/messages" }); } catch { /* no-op */ }
                onComplete?.();
              }}
            >
              <MessageCircle className="mr-1 h-4 w-4" /> Contact coach
            </Button>
          </div>
        </Card>
      )}

      {stepSaveFailed && !saveFailed && (
        <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="flex-1">
            <span className="font-semibold">Last save didn't reach the server.</span>{" "}
            Your answers are kept on this device and will retry on the next step or when you finish.
          </div>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-xs"
            onClick={() => saveAndAdvance()}
            disabled={upsert.isPending}
          >
            <RefreshCw className="mr-1 h-3 w-3" /> Retry now
          </Button>
        </div>
      )}

      {/* Sticky bottom bar — mobile-friendly */}
      <div
        className="sticky bottom-0 z-10 -mx-3 border-t border-border bg-background/95 px-3 py-3 backdrop-blur sm:rounded-lg sm:border sm:bg-card"
        style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            variant="ghost"
            onClick={() => setStep((s) => Math.max(0, s - 1))}
            disabled={step === 0 || upsert.isPending}
          >
            <ChevronLeft className="mr-1 h-4 w-4" /> Back
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={saveAndExit} disabled={upsert.isPending}>
              {preview ? "Close preview" : "Save & continue later"}
            </Button>
            {step < steps.length - 1 ? (
              <Button onClick={() => saveAndAdvance()} disabled={upsert.isPending || (!preview && steps[step] === "Work & lifestyle" && !lifestyleReady)}>
                {upsert.isPending ? <><Loader2 className="mr-1 h-4 w-4 animate-spin" />Saving</> : <>Next <ChevronRight className="ml-1 h-4 w-4" /></>}
              </Button>
            ) : (
              <Button onClick={finish} disabled={upsert.isPending}>
                {upsert.isPending ? <><Loader2 className="mr-1 h-4 w-4 animate-spin" />Saving</> : <>{preview ? "Close preview" : "Finish"} <CheckCircle2 className="ml-1 h-4 w-4" /></>}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- shared helpers ---------- */

function Q({ children, required }: { children: React.ReactNode; required?: boolean }) {
  return (
    <h3 className="flex flex-wrap items-center gap-2 text-base font-semibold sm:text-lg">
      <span>
        {children}
        {required && <span className="ml-1 text-destructive" aria-hidden>*</span>}
      </span>
      {required && (
        <span className="rounded-full border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-destructive">
          Required
        </span>
      )}
    </h3>
  );
}
function Sub({ children }: { children: React.ReactNode }) {
  return <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">{children}</p>;
}

type StepProps = {
  value: Partial<ClientGoalsSetupRow>;
  setField: <K extends keyof ClientGoalsSetupRow>(k: K, v: ClientGoalsSetupRow[K]) => void;
};

/* ---------- Step 1: Goals ---------- */
function GoalsStep({ value, setField }: StepProps) {
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Q required>What is your main goal?</Q>
        <ChipGrid
          options={MAIN_GOALS}
          value={value.main_goal ?? null}
          onChange={(v) => setField("main_goal", v)}
        />
        {value.main_goal === "Other" && (
          <Input
            placeholder="Describe your main goal…"
            value={value.main_goal_other ?? ""}
            onChange={(e) => setField("main_goal_other", e.target.value)}
            maxLength={200}
          />
        )}
      </div>
      <div className="space-y-2">
        <Q>Do you have a specific goal, target, or deadline?</Q>
        <Sub>Optional. Examples: goal body weight, strength target, competition date, event date.</Sub>
        <Textarea
          placeholder="Optional…"
          value={value.goal_target ?? ""}
          onChange={(e) => setField("goal_target", e.target.value)}
          maxLength={400}
          rows={3}
        />
      </div>
    </div>
  );
}

/* ---------- Step 2: Training availability ---------- */
// "Days a week" and the training days are one answer: the program schedule.
// Picking a number fits the days (keeps the ones they train, then the days
// they're available, spread out with rest between); tapping a day changes the
// number to match, so the two can never disagree.
const DAYS_A_WEEK = [1, 2, 3, 4, 5, 6, 7] as const;

function AvailabilityStep({
  value, setField, trainingDays, onTrainingDays, scheduled,
}: StepProps & {
  trainingDays: WeekDay[];
  onTrainingDays: (days: WeekDay[]) => void;
  /** They already have a training schedule (changing it moves their workouts). */
  scheduled: boolean;
}) {
  const training = new Set(trainingDays);
  const available = new Set(codesToDays(value.available_weekdays));

  const apply = (next: WeekDay[]) => {
    const days = weekOrder(next);
    onTrainingDays(days);
    setField("training_days_per_week", days.length || null);
    // Training days are always available days; a day taken off training stays available.
    setField("available_weekdays", availabilityWith(value.available_weekdays, days) as any);
  };

  // A days-a-week answer with no days picked yet (no schedule): pick them now,
  // so what's saved is what's on screen.
  const count = value.training_days_per_week ?? null;
  useEffect(() => {
    if (!trainingDays.length && count) {
      apply(pickTrainingDays({ current: [], perWeek: count, available: value.available_weekdays }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickCount = (n: number) => {
    if (n === trainingDays.length) return;
    apply(pickTrainingDays({ current: trainingDays, perWeek: n, available: value.available_weekdays }));
  };
  const toggleTraining = (d: WeekDay) =>
    apply(training.has(d) ? trainingDays.filter((x) => x !== d) : [...trainingDays, d]);
  const toggleAvailable = (d: WeekDay) => {
    const next = available.has(d) ? [...available].filter((x) => x !== d) : [...available, d];
    setField("available_weekdays", availabilityWith(daysToCodes(next), trainingDays) as any);
  };

  const run = longestRun(trainingDays);
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Q required>How many days a week can you realistically train?</Q>
        <div role="radiogroup" aria-label="Days a week" className="grid grid-cols-7 gap-1.5">
          {DAYS_A_WEEK.map((n) => {
            const on = trainingDays.length === n;
            return (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={`${n} day${n === 1 ? "" : "s"} a week`}
                onClick={() => pickCount(n)}
                className={cn(
                  "h-12 min-w-0 rounded-xl border text-base font-bold transition active:scale-[0.97]",
                  on ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:border-primary/40",
                )}
              >
                {n}
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-3">
        <div>
          <Q required>Your training days</Q>
          <Sub>
            {scheduled
              ? "Your workouts are on these days. Change them and your upcoming workouts move with them."
              : "Your workouts go on these days."}
          </Sub>
        </div>
        <WeekStrip
          label="Training days"
          isOn={(d) => training.has(d)}
          onToggle={toggleTraining}
          tone="solid"
        />
        <p
          className={cn("text-xs", trainingDays.length === 0 || run >= 3 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}
          data-training-days-note
        >
          {trainingDays.length === 0
            ? "Pick the days you'll train."
            : `${trainingDays.length} day${trainingDays.length === 1 ? "" : "s"} a week: ${listDays(trainingDays)}.${
                run >= 3 && trainingDays.length < 7
                  ? ` That's ${run} days in a row. A rest day between them helps you recover.`
                  : " Tap a day to change it."
              }`}
        </p>
      </div>

      <div className="space-y-3">
        <div>
          <Q>Any other days you could train?</Q>
          <Sub>Optional. If a week gets busy, a workout can move to one of these.</Sub>
        </div>
        <WeekStrip
          label="Other days you could train"
          isOn={(d) => available.has(d) && !training.has(d)}
          isLocked={(d) => training.has(d)}
          onToggle={toggleAvailable}
          tone="soft"
        />
      </div>

      <div className="space-y-3">
        <Q required>How long can each workout be?</Q>
        <Sub>Includes warm-ups and rest. Excludes additional cardio.</Sub>
        <ChipGrid
          options={WORKOUT_LENGTHS}
          value={value.workout_length_minutes ?? null}
          onChange={(v) => setField("workout_length_minutes", v)}
          labelFor={(n) => `${n} min`}
        />
      </div>
    </div>
  );
}

/** Seven day buttons in one row (fits a 320px phone). */
function WeekStrip({
  label, isOn, isLocked, onToggle, tone,
}: {
  label: string;
  isOn: (d: WeekDay) => boolean;
  /** Shown as a training day and not tappable here. */
  isLocked?: (d: WeekDay) => boolean;
  onToggle: (d: WeekDay) => void;
  tone: "solid" | "soft";
}) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-7 gap-1.5">
      {WEEK_DAYS.map((d) => {
        const locked = isLocked?.(d) ?? false;
        const on = !locked && isOn(d);
        return (
          <button
            key={d}
            type="button"
            aria-pressed={locked ? undefined : on}
            aria-label={locked ? `${d}: training day` : d}
            disabled={locked}
            onClick={() => onToggle(d)}
            className={cn(
              "flex h-12 min-w-0 flex-col items-center justify-center rounded-xl border text-[13px] font-semibold leading-tight transition active:scale-[0.97]",
              locked
                ? "border-dashed border-border bg-secondary/40 text-muted-foreground"
                : on
                  ? tone === "solid"
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-primary bg-primary/15 text-primary"
                  : "border-border bg-card text-muted-foreground hover:border-primary/40",
            )}
          >
            <span>{SHORT_DAY[d]}</span>
            {locked && <span className="text-[9px] font-medium uppercase tracking-wide">Train</span>}
          </button>
        );
      })}
    </div>
  );
}

/* ---------- Step 3: Experience ---------- */
function ExperienceStep({ value, setField }: StepProps) {
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Q required>What is your training experience?</Q>
        <ChipGrid
          options={EXPERIENCE_LEVELS}
          value={value.training_experience ?? null}
          onChange={(v) => setField("training_experience", v)}
        />
      </div>
      <div className="space-y-3">
        <Q>What style of training do you want?</Q>
        <Sub>Select all that apply.</Sub>
        <ChipGrid
          options={TRAINING_STYLES}
          value={value.training_styles ?? []}
          onChange={(v) => setField("training_styles", v)}
          multi
        />
      </div>
    </div>
  );
}

const ALL_OF_IT = "All of it";
const OTHER = "Other";
const OTHER_PREFIX = "Other: ";
// "Real" equipment excludes the meta chips ("All of it" and "Other"),
// so selecting "All of it" doesn't toggle the custom-text Other chip.
const REAL_EQUIPMENT: string[] = EQUIPMENT_OPTIONS.filter(
  (o) => o !== ALL_OF_IT && o !== OTHER,
);

function getOtherText(equipment: string[] | undefined): string {
  const entry = (equipment ?? []).find((x) => x.startsWith(OTHER_PREFIX));
  return entry ? entry.slice(OTHER_PREFIX.length) : "";
}

function hasOther(equipment: string[] | undefined): boolean {
  return (equipment ?? []).some((x) => x === OTHER || x.startsWith(OTHER_PREFIX));
}

function setOtherText(equipment: string[] | undefined, text: string): string[] {
  const base = (equipment ?? []).filter((x) => x !== OTHER && !x.startsWith(OTHER_PREFIX));
  const trimmed = text.trim();
  base.push(trimmed ? `${OTHER_PREFIX}${trimmed}` : OTHER);
  return base;
}

function equipmentDisplayValue(equipment: string[] | undefined): string[] {
  const eq = equipment ?? [];
  const displayed: string[] = eq.filter(
    (x) => x !== OTHER && !x.startsWith(OTHER_PREFIX),
  );
  if (hasOther(eq)) displayed.push(OTHER);
  const realSelected = displayed.filter((x) => x !== OTHER);
  const hasAllReal =
    REAL_EQUIPMENT.every((o) => realSelected.includes(o)) &&
    realSelected.length === REAL_EQUIPMENT.length;
  if (hasAllReal) {
    return [...displayed, ALL_OF_IT];
  }
  return displayed;
}

function handleEquipmentChange(
  prev: string[] | undefined,
  next: string[],
  onChange: (v: string[]) => void,
) {
  const prevArr = prev ?? [];
  const prevDisplay = equipmentDisplayValue(prevArr);
  const hadAll = prevDisplay.includes(ALL_OF_IT);
  const hasAll = next.includes(ALL_OF_IT);
  const hadOther = hasOther(prevArr);
  const wantsOther = next.includes(OTHER);
  const existingOtherText = getOtherText(prevArr);

  if (hasAll && !hadAll) {
    // Selected "All of it" → select every real option (preserve Other if set)
    const base = [...REAL_EQUIPMENT];
    if (hadOther) {
      base.push(existingOtherText ? `${OTHER_PREFIX}${existingOtherText}` : OTHER);
    }
    onChange(base);
  } else if (!hasAll && hadAll) {
    // Deselected "All of it" → clear everything (preserve Other if set)
    const base: string[] = [];
    if (hadOther) {
      base.push(existingOtherText ? `${OTHER_PREFIX}${existingOtherText}` : OTHER);
    }
    onChange(base);
  } else {
    // Normal toggle — strip meta chips and re-apply Other state
    const cleaned = next.filter((x) => x !== ALL_OF_IT && x !== OTHER);
    if (wantsOther) {
      cleaned.push(existingOtherText ? `${OTHER_PREFIX}${existingOtherText}` : OTHER);
    }
    onChange(cleaned);
  }
}

/* ---------- Step 4: Gym & equipment ---------- */
// Keep transient text (including a blank or duplicate name while editing) in
// the input, without replacing or losing the location's saved equipment.
function LocationNameInput({ name, onRename }: { name: string; onRename: (name: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      value={draft ?? name}
      onChange={(e) => {
        const next = e.target.value;
        setDraft(next);
        onRename(next.trim());
      }}
      onBlur={() => setDraft(null)}
      autoComplete="off"
      placeholder="Location name (e.g. Home, Hotel gym)"
      className="font-medium"
    />
  );
}

function EquipmentStep({ value, setField }: StepProps) {
  const kind = classifyLocation(value.training_location);
  const multiLoc = kind === "multi";
  const byLoc = (value.equipment_by_location as Record<string, string[]>) ?? {};
  const locKeys = Object.keys(byLoc);
  // Location names are storage keys, not React identities. Keep a separate
  // identity for each row throughout edits so the keyboard/caret stay put.
  const [locationIds, setLocationIds] = useState(() => new Map<string, string>());
  const nextLocationId = useRef(0);
  const locationId = (name: string) => locationIds.get(name) ?? `saved:${name}`;
  const [showAll, setShowAll] = useState(false);

  const eq = value.equipment ?? [];
  const toggleItem = (item: string) => {
    const has = eq.includes(item);
    const next = has ? eq.filter((x) => x !== item) : [...eq, item];
    setField("equipment", next);
  };
  const setBodyweightOnly = () => {
    setField("equipment", ["Bodyweight only"]);
  };
  const autofillFullGym = () => {
    const otherText = getOtherText(eq);
    const next = [...REAL_EQUIPMENT_ITEMS];
    if (hasOther(eq)) {
      next.push(otherText ? `${OTHER_PREFIX}${otherText}` : OTHER);
    }
    setField("equipment", next);
  };

  const renameLoc = (oldKey: string, newKey: string) => {
    if (!newKey || newKey === oldKey || Object.prototype.hasOwnProperty.call(byLoc, newKey)) return;
    const id = locationId(oldKey);
    setLocationIds((prev) => {
      const next = new Map(prev);
      next.delete(oldKey);
      next.set(newKey, id);
      return next;
    });
    // Replace the entry in place rather than deleting and appending it.
    setField("equipment_by_location", Object.fromEntries(
      Object.entries(byLoc).map(([key, equipment]) => [key === oldKey ? newKey : key, equipment]),
    ));
  };
  const setLocEquip = (k: string, eq: string[]) => {
    setField("equipment_by_location", { ...byLoc, [k]: eq });
  };
  const addLoc = () => {
    let i = 1;
    let name = "Location 1";
    while (Object.prototype.hasOwnProperty.call(byLoc, name)) { i++; name = `Location ${i}`; }
    const id = `new:${nextLocationId.current++}`;
    setLocationIds((prev) => new Map(prev).set(name, id));
    setField("equipment_by_location", { ...byLoc, [name]: [] });
  };
  const removeLoc = (k: string) => {
    const next = { ...byLoc }; delete next[k];
    setLocationIds((prev) => {
      const ids = new Map(prev);
      ids.delete(k);
      return ids;
    });
    setField("equipment_by_location", next);
  };

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Q required>Where will you train?</Q>
        <ChipGrid
          options={TRAINING_LOCATIONS}
          value={value.training_location ?? null}
          onChange={(v) => setField("training_location", v)}
        />
      </div>

      {multiLoc ? null : kind === "full_gym" && !showAll ? (
        <div className="space-y-3">
          <Q>Equipment</Q>
          <Sub>Most commercial gyms cover everything. You can auto-fill the standard list or customize.</Sub>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={autofillFullGym}>
              Auto-fill: full gym
            </Button>
            <Button type="button" variant="ghost" onClick={() => setShowAll(true)}>
              Customize equipment
            </Button>
          </div>
          {eq.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {eq.filter((x) => x !== OTHER && !x.startsWith(OTHER_PREFIX)).length} item(s) selected.
            </p>
          )}
        </div>
      ) : kind === "home" && !showAll ? (
        <div className="space-y-4">
          <div>
            <Q>What equipment do you have at home?</Q>
            <Sub>Tick anything you have access to. Skip anything you don't.</Sub>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={setBodyweightOnly}>
              Bodyweight only
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setField("equipment", [])}>
              Clear all
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setShowAll(true)}>
              Show all options
            </Button>
          </div>
          {EQUIPMENT_GROUPS.map((group) => (
            <div key={group.label} className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {group.label}
              </div>
              <ChipGrid
                options={group.items}
                value={group.items.filter((i) => eq.includes(i))}
                onChange={(v) => {
                  // Replace this group's items in the equipment array
                  const others = eq.filter((x) => !group.items.includes(x));
                  setField("equipment", [...others, ...v]);
                }}
                multi
              />
            </div>
          ))}
          {hasOther(eq) && (
            <Input
              value={getOtherText(eq)}
              onChange={(e) => setField("equipment", setOtherText(eq, e.target.value))}
              placeholder="Other equipment"
            />
          )}
          <Button type="button" variant="ghost" size="sm" onClick={() => toggleItem(OTHER)}>
            {hasOther(eq) ? "Remove other" : "Add other equipment"}
          </Button>
        </div>
      ) : !multiLoc ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <Q>What equipment do you have access to?</Q>
            {(kind === "full_gym" || kind === "home") && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setShowAll(false)}>
                Back to simple view
              </Button>
            )}
          </div>
          <Sub>Select all that apply.</Sub>
          <ChipGrid
            options={EQUIPMENT_OPTIONS}
            value={equipmentDisplayValue(value.equipment)}
            onChange={(v) =>
              handleEquipmentChange(value.equipment, v, (eq) =>
                setField("equipment", eq),
              )
            }
            multi
          />
          {hasOther(value.equipment) && (
            <Input
              value={getOtherText(value.equipment)}
              onChange={(e) =>
                setField("equipment", setOtherText(value.equipment, e.target.value))
              }
              placeholder="Tell us what other equipment you have"
            />
          )}
        </div>
      ) : null}

      {multiLoc && (
        <div className="space-y-4">
          <div>
            <Q>Equipment per location</Q>
            <Sub>Add each place you train and pick the equipment available there.</Sub>
          </div>
          {locKeys.length === 0 && (
            <p className="text-sm text-muted-foreground">No locations yet — add one to get started.</p>
          )}
          <div className="space-y-4">
            {locKeys.map((k) => (
              <Card key={locationId(k)} className="space-y-3 p-3">
                <div className="flex items-center gap-2">
                  <LocationNameInput name={k} onRename={(name) => renameLoc(k, name)} />
                  <Button size="icon" variant="ghost" onClick={() => removeLoc(k)} aria-label="Remove location">
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                <ChipGrid
                  options={EQUIPMENT_OPTIONS}
                  value={equipmentDisplayValue(byLoc[k])}
                  onChange={(v) =>
                    handleEquipmentChange(byLoc[k], v, (eq) =>
                      setLocEquip(k, eq),
                    )
                  }
                  multi
                />
                {hasOther(byLoc[k]) && (
                  <Input
                    value={getOtherText(byLoc[k])}
                    onChange={(e) =>
                      setLocEquip(k, setOtherText(byLoc[k], e.target.value))
                    }
                    placeholder="Other equipment at this location"
                  />
                )}
              </Card>
            ))}
          </div>
          <Button variant="outline" onClick={addLoc}>
            <Plus className="mr-1 h-4 w-4" /> Add location
          </Button>
        </div>
      )}
    </div>
  );
}

/* ---------- Step 5: Nutrition ---------- */
function NutritionStep({ value, setField }: StepProps) {
  const challenges = value.nutrition_challenges ?? [];
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Q required>What is your nutrition goal?</Q>
        <ChipGrid
          options={NUTRITION_GOALS}
          value={value.nutrition_goal ?? null}
          onChange={(v) => setField("nutrition_goal", v)}
        />
      </div>
      <div className="space-y-3">
        <Q>How do you prefer to manage nutrition?</Q>
        <ChipGrid
          options={NUTRITION_PREFS}
          value={value.nutrition_preference ?? null}
          onChange={(v) => setField("nutrition_preference", v)}
        />
      </div>
      <div className="space-y-3">
        <Q required>Do you have any food allergies, intolerances, or foods you must avoid?</Q>
        <ChipGrid
          options={["No", "Yes"]}
          value={value.food_restrictions_has ? "Yes" : value.food_restrictions_has === false ? "No" : null}
          onChange={(v) => setField("food_restrictions_has", v === "Yes")}
        />
        {value.food_restrictions_has && (
          <Textarea
            required
            placeholder="List any allergies, intolerances, or foods to avoid…"
            value={value.food_restrictions_details ?? ""}
            onChange={(e) => setField("food_restrictions_details", e.target.value)}
            rows={3}
            maxLength={800}
          />
        )}
      </div>
      <div className="space-y-3">
        <Q>Are there any foods you strongly dislike?</Q>
        <Sub>We'll use this to improve your recipe recommendations. Separate with commas.</Sub>
        <Input
          placeholder="e.g. Mushrooms, Olives, Cilantro"
          value={(value.food_dislikes ?? []).join(", ")}
          onChange={(e) => {
            const list = e.target.value.split(",").map(s => s.trim()).filter(Boolean);
            setField("food_dislikes", list);
          }}
        />
      </div>
      <div className="space-y-3">
        <Q>What is your cooking skill level?</Q>
        <ChipGrid
          options={["beginner", "intermediate", "advanced"]}
          value={value.cooking_skill ?? null}
          onChange={(v) => setField("cooking_skill", v as any)}
          labelFor={(v) => v.charAt(0).toUpperCase() + v.slice(1)}
        />
      </div>
      <div className="space-y-3">
        <Q>What is your biggest nutrition challenge?</Q>
        <Sub>Select up to {NUTRITION_CHALLENGES_MAX}.</Sub>
        <ChipGrid
          options={NUTRITION_CHALLENGES}
          value={challenges}
          onChange={(v) => setField("nutrition_challenges", v)}
          multi
          maxSelections={NUTRITION_CHALLENGES_MAX}
        />
        <div className="text-[11px] text-muted-foreground">
          {challenges.length}/{NUTRITION_CHALLENGES_MAX} selected
        </div>
      </div>
    </div>
  );
}

/* ---------- Step 6: Injuries ---------- */
function InjuriesStep({ value, setField }: StepProps) {
  return (
    <div className="space-y-4">
      <Q required>Do you have any injuries, pain, medical restrictions, or movement limitations that could affect training?</Q>
      <ChipGrid
        options={["No", "Yes"]}
        value={value.injuries_has ? "Yes" : value.injuries_has === false ? "No" : null}
        onChange={(v) => setField("injuries_has", v === "Yes")}
      />
      {value.injuries_has && (
        <>
          <div className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            This information will be flagged for your coach.
          </div>
          <Textarea
            required
            placeholder="Describe the injury / pain / restriction, when it started, and what movements aggravate it…"
            value={value.injuries_details ?? ""}
            onChange={(e) => setField("injuries_details", e.target.value)}
            rows={5}
            maxLength={2000}
          />
        </>
      )}
    </div>
  );
}

/* ---------- Step 7: Final notes ---------- */
function FinalStep({ value, setField }: StepProps) {
  return (
    <div className="space-y-4">
      <Q>Is there anything else your coach should know before building your workout or nutrition plan?</Q>
      <Sub>Optional.</Sub>
      <Textarea
        placeholder="Optional notes…"
        value={value.final_notes ?? ""}
        onChange={(e) => setField("final_notes", e.target.value)}
        rows={6}
        maxLength={2000}
      />
      <div className="rounded-md border border-border bg-secondary/30 p-3 text-xs text-muted-foreground">
        Tap <span className="font-semibold text-foreground">Finish</span> to save. You can update any answer later from your account.
      </div>
    </div>
  );
}

// Re-export Badge to keep import surface tidy.
export { Badge };