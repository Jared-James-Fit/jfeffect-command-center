/**
 * "Change it with AI" on the coach's Current plan card: the coach types what to
 * change about the client's current plan, the AI writes it in the background
 * (nutrition_plan_edits, nutrition-plan-edits.server.ts), and the coach sees
 * what changes day by day (the numbers before and after, which meals, the new
 * meals) before one tap puts it on the plan, with Undo. Nothing reaches the
 * client until then.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, Loader2, SlidersHorizontal, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { DayMeals } from "@/components/nutrition/nutrition-ui";
import { useFeatures } from "@/lib/features/use-features";
import { adjustMode } from "@/lib/features/gating";
import {
  applyPlanEditFn,
  askPlanEditFn,
  discardPlanEditFn,
  getFoodHistoryFn,
  undoPlanEditFn,
} from "@/lib/nutrition-ai-plans.functions";
import { REVISE_MAX_CHARS } from "@/lib/nutrition-request";
import { PLAN_AI_PREFILL_EVENT } from "@/lib/weight-management/handoff";
import { coachCoverageLine, dayCoverage } from "@/lib/nutrition-targets/plan-coverage";
import {
  editChangesNothing,
  planAsMealPlanText,
  planAsTargetsText,
  planDays,
  planEditChanges,
  readEditedPlan,
  type DayChange,
  type PlanEditPlan,
} from "@/lib/nutrition-targets/plan-edit";
import { invalidateGroceryList } from "@/lib/grocery-query-keys";
import { introducedHardToFind, type HardToFind } from "@/lib/nutrition-targets/plan-foods";
import { allergenConflictLine, allergenConflicts, foodHistoryKey, onFileRules, type AllergenHit, type FoodHistory } from "@/lib/nutrition-targets/food-history";
import { fireAppEvent } from "@/lib/push/app-events.functions";
import { cn } from "@/lib/utils";
import { isReviewAsk } from "@/lib/plan-quality";
import { useCoachVoice, VoiceButton, VoiceStatus } from "@/components/program-ai/coach-voice";

/** Changes coaches ask for most: a tap puts the words in the box to edit or send. */
export const PLAN_CHANGE_EXAMPLES = [
  { label: "Swap a food", text: "Swap the chicken for lean ground beef in one meal" },
  { label: "Fewer carbs", text: "Drop carbs by 20 g on rest days" },
  { label: "Fewer meals", text: "4 meals a day instead of 5" },
  { label: "Quicker breakfast", text: "Make breakfast something quick to make" },
];

type Edit = {
  id: string;
  status: "pending" | "generating" | "ready" | "error" | "applied" | "discarded" | "undone";
  instructions: string;
  before_targets_text: string;
  before_meal_plan_text: string;
  targets_text: string | null;
  meal_plan_text: string | null;
  error: string | null;
  applied_at: string | null;
  created_at: string;
};

const WORKING = new Set(["pending", "generating"]);
/** How long an applied change offers Undo on the card. */
const UNDO_FOR_MS = 7 * 24 * 3600_000;

export function PlanAiChange({
  clientId,
  plan,
  firstName,
  seed,
  onSeedConsumed,
  onFlowActive,
}: {
  clientId: string;
  plan: PlanEditPlan & { id: string; status?: string | null; visible_to_client?: boolean | null };
  firstName: string | null;
  /** Words to start the box with (Cleo's dock opened from a recommendation or Optimize); `send` writes the change at once (Optimize's Draft). */
  seed?: { text: string; nonce: number; send?: boolean; scoring?: { ids: string[]; notes: Record<string, string> } } | null;
  onSeedConsumed?: (nonce: number) => void;
  onFlowActive?: (active: boolean) => void;
}) {
  const qc = useQueryClient();
  const ask = useServerFn(askPlanEditFn);
  // a coach with only the scoring feature picks from the plan's score (Optimize); the server writes the ask (gating.ts)
  const { has, loading: featuresLoading } = useFeatures();
  const scoringOnly = !featuresLoading && adjustMode(has, "nutrition") !== "free";
  const lastScoring = useRef<{ ids: string[]; notes: Record<string, string> } | null>(null);
  const apply = useServerFn(applyPlanEditFn);
  const undo = useServerFn(undoPlanEditFn);
  const discard = useServerFn(discardPlanEditFn);
  const [text, setText] = useState(() => (seed?.send ? "" : (seed?.text ?? "")).slice(0, REVISE_MAX_CHARS));
  // speak it instead of typing (the coach's mic, OpenAI only): the words land in the box to read first
  const voice = useCoachVoice((said) => setText((cur) => (cur.trim() ? `${cur.trim()} ${said}` : said).slice(0, REVISE_MAX_CHARS)));
  useEffect(() => {
    if (seed?.text && !seed.send) {
      setText(seed.text.slice(0, REVISE_MAX_CHARS));
      onSeedConsumed?.(seed.nonce);
    }
  }, [seed?.nonce, seed?.text, seed?.send]);
  const key = ["nutrition-plan-edit", plan.id];
  const boxRef = useRef<HTMLDivElement | null>(null);

  // A change the weight-management card recommends lands here, in the box, for the
  // coach to read, send and review like any other (never applied on its own).
  useEffect(() => {
    const onPrefill = (e: Event) => {
      const d = (e as CustomEvent<{ clientId: string; text: string }>).detail;
      if (!d || d.clientId !== clientId || !d.text) return;
      setText(d.text.slice(0, REVISE_MAX_CHARS));
      boxRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      window.setTimeout(() => boxRef.current?.querySelector("textarea")?.focus(), 350);
    };
    window.addEventListener(PLAN_AI_PREFILL_EVENT, onPrefill);
    return () => window.removeEventListener(PLAN_AI_PREFILL_EVENT, onPrefill);
  }, [clientId]);

  // the client's food on file (the Food & diet card's read): an allergen on the changed plan is flagged
  const readFood = useServerFn(getFoodHistoryFn);
  const foodQ = useQuery({
    queryKey: foodHistoryKey(clientId),
    queryFn: () => readFood({ data: { clientId } }) as Promise<{ history: FoodHistory }>,
    staleTime: 30_000,
  });
  const onFile = useMemo(() => (foodQ.data ? onFileRules(foodQ.data.history) : {}), [foodQ.data]);
  const allergens = useMemo(() => Object.keys(onFile), [onFile]);

  const editQ = useQuery({
    queryKey: key,
    queryFn: async (): Promise<Edit | null> => {
      const { data, error } = await (supabase as any)
        .from("nutrition_plan_edits")
        .select(
          "id, status, instructions, before_targets_text, before_meal_plan_text, targets_text, meal_plan_text, error, applied_at, created_at",
        )
        .eq("target_id", plan.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return (data as Edit | null) ?? null;
    },
    // while the AI writes, look again every few seconds
    refetchInterval: (q) => (q.state.data && WORKING.has(q.state.data.status) ? 4000 : false),
  });
  const edit = editQ.data ?? null;

  const refreshPlan = () => {
    qc.invalidateQueries({ queryKey: ["nutrition-quality", clientId] });
    qc.invalidateQueries({ queryKey: ["nutrition-targets", clientId] });
    qc.invalidateQueries({ queryKey: ["nutrition-plan-revisions", clientId] });
    qc.invalidateQueries({ queryKey: ["food-history", clientId] });
    qc.invalidateQueries({ queryKey: ["nutrition-targets"] });
    qc.invalidateQueries({ queryKey: key });
    void invalidateGroceryList(qc, clientId);
  };
  const tellClient = () => {
    if (plan.visible_to_client !== false && plan.status !== "Archived")
      fireAppEvent("nutrition_targets_updated", clientId);
  };

  const askM = useMutation({
    mutationFn: (input: string | { scoring: { ids: string[]; notes: Record<string, string> } }) => {
      if (typeof input !== "string") {
        lastScoring.current = input.scoring;
        return ask({ data: { clientId, targetId: plan.id, scoring: input.scoring } });
      }
      return ask({ data: { clientId, targetId: plan.id, instructions: input } });
    },
    onSuccess: () => {
      setText("");
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ["nutrition-quality", clientId] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't send that change"),
  });
  // Optimize's Draft: written at once, unless a change is already being written or waiting
  const sentSeed = useRef<number | null>(null);
  useEffect(() => {
    if (!seed?.send || !seed.text || sentSeed.current === seed.nonce || editQ.isLoading) return;
    sentSeed.current = seed.nonce;
    onSeedConsumed?.(seed.nonce);
    const busy = askM.isPending || (!!editQ.data && (WORKING.has(editQ.data.status) || editQ.data.status === "ready"));
    if (busy) {
      toast("A change is already waiting. Review it here first.");
      return;
    }
    if (scoringOnly) {
      if (seed.scoring?.ids.length) askM.mutate({ scoring: seed.scoring });
      return;
    }
    setText(seed.text.slice(0, REVISE_MAX_CHARS));
    askM.mutate(seed.text.slice(0, REVISE_MAX_CHARS));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed?.nonce, editQ.isLoading]);

  const undoM = useMutation({
    mutationFn: (editId: string) => undo({ data: { editId } }),
    onSuccess: () => {
      toast.success("Put back the plan from before the change");
      tellClient();
      refreshPlan();
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't undo"),
  });
  const applyM = useMutation({
    mutationFn: (x: { editId: string; days?: number[] }) => apply({ data: x }),
    onSuccess: (_r, { editId }) => {
      toast.success(`${firstName ? `${firstName}'s` : "The"} plan is updated`, {
        action: { label: "Undo", onClick: () => undoM.mutate(editId) },
      });
      tellClient();
      refreshPlan();
    },
    onError: (e: any) => {
      toast.error(e?.message ?? "Couldn't update the plan");
      qc.invalidateQueries({ queryKey: key });
    },
  });
  const discardM = useMutation({
    mutationFn: (editId: string) => discard({ data: { editId } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: key });
      await qc.invalidateQueries({ queryKey: ["nutrition-quality", clientId] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't put it away"),
  });

  const flowActive = askM.isPending || applyM.isPending || discardM.isPending ||
    (!!edit && (WORKING.has(edit.status) || edit.status === "ready"));
  useEffect(() => {
    onFlowActive?.(flowActive);
  }, [flowActive, onFlowActive]);

  // The AI's answer read against the plan it was asked about; refused answers say why.
  const review = useMemo(() => {
    if (!edit || edit.status !== "ready" || !edit.meal_plan_text) return null;
    const stale =
      planAsMealPlanText(plan) !== edit.before_meal_plan_text ||
      planAsTargetsText(plan) !== edit.before_targets_text;
    try {
      const edited = readEditedPlan(plan, edit.meal_plan_text, edit.targets_text);
      const changes = planEditChanges(plan, edited);
      return {
        stale,
        changes,
        nothing: editChangesNothing(plan, edited, changes),
        rulesChanged:
          (edited.foodWeighingRules ?? "").trim() !== (plan.food_weighing_rules ?? "").trim(),
        // a specialty food the AI brought in that the coach didn't ask for (the server already sent it back once)
        hardToFind: introducedHardToFind(
          planDays(plan).map((d) => ({ label: d.day_label, notes: d.notes })),
          edited.days.map((d) => ({ label: d.day_label, notes: d.notes })),
          [{ value: edit.instructions }],
        ),
        // any food on the changed plan that carries an allergen on file, whoever asked for it
        allergy: allergenConflicts(
          edited.days.map((d) => ({ label: d.day_label, notes: d.notes })),
          allergens,
        ),
        // a day whose changed meals still don't cover its targets (read from the meals, plan-coverage.ts)
        short: edited.days.flatMap((d) => {
          const line = coachCoverageLine(
            dayCoverage(d.notes, { calories: d.calories, protein: d.protein, carbs: d.carbs, fats: d.fats }),
          );
          return line ? [`${d.day_label}: ${line}`] : [];
        }),
        error: null as string | null,
      };
    } catch (e: any) {
      return {
        stale,
        changes: [] as DayChange[],
        nothing: false,
        rulesChanged: false,
        hardToFind: [] as HardToFind[],
        allergy: [] as AllergenHit[],
        short: [] as string[],
        error: String(e?.message ?? e),
      };
    }
  }, [edit, plan, allergens]);

  // which days take the change: every changed day to start; the coach unticks what they'd keep
  const changedIdx = useMemo(() => (review?.changes ?? []).map((c, i) => (isSameDay(c) ? -1 : i)).filter((i) => i >= 0), [review]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  useEffect(() => {
    setPicked(new Set(changedIdx));
  }, [edit?.id, changedIdx]);
  const partial = changedIdx.length > 1 && picked.size < changedIdx.length;

  const working = !!edit && WORKING.has(edit.status);
  const canUndo =
    edit?.status === "applied" &&
    !!edit.applied_at &&
    Date.now() - new Date(edit.applied_at).getTime() < UNDO_FOR_MS;

  return (
    <div ref={boxRef} className="space-y-3 rounded-xl border border-border p-3" data-plan-ai-change>
      <div className="flex items-center gap-2">
        <SlidersHorizontal className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="text-[15px] font-medium">Adjust plan</span>
      </div>

      {working && edit ? (
        <div className="space-y-2" data-plan-ai-state="working">
          <p className="rounded-lg bg-muted/50 px-3 py-2 text-[13px]">“{edit.instructions}”</p>
          <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            Writing the change. About a minute; you can leave this screen.
          </p>
          <Button
            variant="ghost"
            className="h-10"
            disabled={discardM.isPending}
            onClick={() => discardM.mutate(edit.id)}
          >
            Cancel
          </Button>
        </div>
      ) : edit?.status === "ready" && review ? (
        <div className="space-y-3" data-plan-ai-state="ready">
          <p className="rounded-lg bg-muted/50 px-3 py-2 text-[13px]">“{edit.instructions}”</p>
          {review.error ? (
            <p className="text-[13px] text-destructive">{review.error}</p>
          ) : review.nothing ? (
            <p className="text-[13px] text-muted-foreground" data-plan-ai-kept>
              {isReviewAsk(edit.instructions) ? "No changes: Cleo would keep the plan as it is." : "Nothing changed. Try saying it a different way."}
            </p>
          ) : (
            <>
              {review.stale && (
                <p className="text-[13px] text-warning">
                  The plan changed since you asked. Ask again so the change works from the plan as it is
                  now.
                </p>
              )}
              <ChangeRows
                changes={review.changes}
                picked={changedIdx.length > 1 ? picked : null}
                onToggle={(i, on) =>
                  setPicked((p) => {
                    const n = new Set(p);
                    if (on) n.add(i);
                    else n.delete(i);
                    return n;
                  })
                }
              />
              {partial && review.rulesChanged && <p className="text-[12px] text-muted-foreground">The food-weighing rules change only when every day is picked.</p>}
              {review.short.length > 0 && (
                <div className="space-y-1" data-plan-ai-short>
                  {review.short.map((line) => (
                    <p key={line} className="flex items-start gap-1.5 text-[13px] text-warning">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                      <span>{line}.</span>
                    </p>
                  ))}
                </div>
              )}
              {review.allergy.length > 0 && (
                <p className="flex items-start gap-1.5 text-[13px] font-medium text-warning" data-plan-ai-allergen>
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <span>
                    Against what's on file: {allergenConflictLine(review.allergy, onFile)}. Discard and ask again, or check with them first.
                  </span>
                </p>
              )}
              {review.hardToFind.length > 0 && (
                <p className="text-[13px] text-warning" data-plan-ai-hard-to-find>
                  Hard to find in stores: {review.hardToFind.map((h) => h.food).join(", ")}. Discard
                  and ask for a common food instead, unless that's what you want.
                </p>
              )}
              {review.rulesChanged && (
                <p className="text-[13px] text-muted-foreground">
                  The food-weighing rules change too.
                </p>
              )}
            </>
          )}
          <div className="flex flex-col gap-2 sm:flex-row">
            {!review.error && !review.nothing && !review.stale && (
              <Button
                variant="default"
                className="h-11 flex-1 sm:flex-none"
                disabled={applyM.isPending || (changedIdx.length > 1 && picked.size === 0)}
                onClick={() => applyM.mutate({ editId: edit.id, days: partial ? [...picked] : undefined })}
                data-plan-ai-apply
              >
                {applyM.isPending
                  ? "Updating…"
                  : partial
                    ? `Update ${picked.size} of ${changedIdx.length} days`
                    : `Update ${firstName ? `${firstName}'s` : "the"} plan`}
              </Button>
            )}
            <Button
              variant="outline"
              className="h-11 flex-1 sm:flex-none"
              disabled={discardM.isPending}
              onClick={() => discardM.mutate(edit.id)}
            >
              {review.error || review.nothing || review.stale ? "Clear" : "Discard"}
            </Button>
          </div>
          {!review.error && !review.nothing && !review.stale && (
            <p className="text-[12px] text-muted-foreground" data-plan-ai-next>
              Updating the plan puts it live and tells {firstName ?? "them"} in their chat. Not ready? Leave it here: it stays a draft, and Nutrition quality reminds you until you update or discard it.
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-2" data-plan-ai-state="ask">
          {edit?.status === "error" && (
            <div className="space-y-2 rounded-lg border border-destructive/40 px-3 py-2">
              <p className="text-[13px] text-destructive">
                {edit.error ?? "Couldn't write that change."}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  className="h-9"
                  disabled={askM.isPending}
                  onClick={() => {
                    if (!scoringOnly) return askM.mutate(edit.instructions);
                    if (lastScoring.current) askM.mutate({ scoring: lastScoring.current });
                    else toast("Pick what to work on from the plan's score again.");
                  }}
                >
                  Try again
                </Button>
                <Button
                  variant="ghost"
                  className="h-9"
                  disabled={discardM.isPending}
                  onClick={() => discardM.mutate(edit.id)}
                >
                  Clear
                </Button>
              </div>
            </div>
          )}
          {scoringOnly ? (
            <p className="text-[13px] text-muted-foreground" data-scoring-composer>
              Open the plan's score and tap Optimize to pick what to work on. You'll see what changes before it reaches the client.
            </p>
          ) : (
          <>
          <div className="flex items-end gap-2">
            <Textarea
              rows={3}
              value={text}
              maxLength={REVISE_MAX_CHARS}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                // Enter sends, Shift+Enter is a new line (every Cleo box, Nov 24 2026)
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (e.nativeEvent as any).keyCode !== 229) {
                  e.preventDefault();
                  if (text.trim().length >= 3 && !askM.isPending) askM.mutate(text.trim());
                }
              }}
              enterKeyHint="send"
              placeholder="Say what to change, e.g. salmon instead of chicken on rest days"
              className="flex-1 text-base sm:text-sm"
            />
            <VoiceButton voice={voice} disabled={askM.isPending} />
          </div>
          <VoiceStatus voice={voice} />
          {!text.trim() && (
            <div className="flex flex-wrap gap-1.5" aria-label="Examples">
              {PLAN_CHANGE_EXAMPLES.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  onClick={() => setText(ex.text)}
                  className="h-9 rounded-full border border-border px-3 text-[13px] text-muted-foreground transition-colors hover:bg-muted"
                >
                  {ex.label}
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              className="h-11 gap-1.5"
              disabled={text.trim().length < 3 || askM.isPending}
              onClick={() => askM.mutate(text.trim())}
            >
              {askM.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              ) : null}
              Write the change
            </Button>
            <span className="text-[13px] text-muted-foreground">
              You'll see what changes before it reaches the client.
            </span>
          </div>
          </>
          )}
          {canUndo && edit && (
            <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-muted-foreground">
              <span className="min-w-0">Last change: “{edit.instructions}”</span>
              <button
                type="button"
                className="inline-flex min-h-9 items-center gap-1 font-medium text-foreground underline-offset-2 hover:underline"
                disabled={undoM.isPending}
                onClick={() => undoM.mutate(edit.id)}
              >
                <Undo2 className="h-3.5 w-3.5" aria-hidden /> Undo
              </button>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

const fmt = (v: number | null) => (v == null ? "—" : String(v));

/** A day the change leaves exactly as it was. */
function isSameDay(c: DayChange): boolean {
  return !c.meals.length && c.before.kcal === c.after.kcal && c.before.protein === c.after.protein && c.before.carbs === c.after.carbs && c.before.fat === c.after.fat;
}

/** Each day: calories before → after, the macros after (what moved in bold), which meals changed, and the new meals on a tap; a tick per changed day when there's more than one. */
function ChangeRows({ changes, picked, onToggle }: { changes: DayChange[]; picked?: Set<number> | null; onToggle?: (i: number, on: boolean) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <div className="divide-y divide-border rounded-xl border border-border" data-plan-ai-changes>
      {changes.map((c, i) => {
        const moved = c.before.kcal !== c.after.kcal;
        const same = isSameDay(c);
        const macro = (label: string, k: "protein" | "carbs" | "fat") => (
          <span className={cn(c.before[k] !== c.after[k] && "font-medium text-foreground")}>
            {label} {fmt(c.after[k])}
          </span>
        );
        return (
          <div key={i} className={cn("flex items-stretch", picked && !same && !picked.has(i) && "opacity-60")}>
            {picked && !same && onToggle && (
              <label className="flex shrink-0 cursor-pointer items-start pl-3 pt-3" aria-label={`Change ${c.label}`}>
                <Checkbox checked={picked.has(i)} onCheckedChange={(v) => onToggle(i, !!v)} data-plan-ai-day-pick />
              </label>
            )}
            <div className="min-w-0 flex-1">
            <button
              type="button"
              className="flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/40 disabled:hover:bg-transparent"
              disabled={same || !c.notes}
              aria-expanded={open === i}
              onClick={() => setOpen(open === i ? null : i)}
            >
              <div className="min-w-0">
                <div className="text-[15px] font-medium">{c.label}</div>
                <div className="mt-0.5 text-[13px] tabular-nums text-muted-foreground">
                  {macro("P", "protein")} · {macro("C", "carbs")} · {macro("F", "fat")}
                </div>
                <div className="mt-0.5 text-[13px] text-muted-foreground">
                  {same
                    ? "No change"
                    : c.meals.length
                      ? `Changed: ${c.meals.join(", ")}`
                      : "Numbers only"}
                </div>
              </div>
              <div className="shrink-0 text-right text-[15px] tabular-nums">
                {moved ? (
                  <>
                    <span className="text-[13px] text-muted-foreground line-through">
                      {fmt(c.before.kcal)}
                    </span>{" "}
                    <span className="font-semibold">{fmt(c.after.kcal)}</span>
                  </>
                ) : (
                  <span className="font-semibold">{fmt(c.after.kcal)}</span>
                )}{" "}
                <span className="text-[13px] font-normal text-muted-foreground">kcal</span>
              </div>
            </button>
            {open === i && c.notes ? (
              <div className="px-3 pb-3">
                <DayMeals text={c.notes} />
              </div>
            ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
